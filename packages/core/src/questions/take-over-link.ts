/**
 * Taking a session over, on the wire (ADR 0040): what the source device serves (`TakeOverServer`) and
 * how the taking device drives it (`remoteTakeOverSource`). Both are plain request/response over the
 * device channel's `req` frames, so no frame type of the peer package is added.
 *
 * `s.take {id}` reserves the session and answers a ticket. `s.round {ticket}` runs the hand-over round
 * and answers its report. `s.fetch {ticket, offset}` hands out the transfer in pieces (a frame is at most
 * 1 MiB; the first piece builds it). `s.confirm {ticket}` commits, and `s.release {ticket}` gives the
 * reservation back. All of them are checked against the asking device's rights *now*: `view` and `move`.
 *
 * **The transfer is one JSON text** (the record and the agent's filtered file, `TakeOverPayload`), cut at
 * `CHUNK_CHARS`. It stays on the source until the ticket ends. `confirm` refuses when the session moved on
 * since the transfer was built, so a message typed meanwhile is not lost to a move.
 */

import { RpcError, type Device } from '@gjsify/peer';
import { randomBytes } from 'node:crypto';
import type { SessionRecord } from '@lotsman/session';

import { _ } from '../i18n.ts';
import { knownRights } from '../devices.ts';
import type { StateAgent } from '../agent-state.ts';
import { TakeOverUnconfirmed, type TakeOverSource, type TakeOverTransfer } from '../take-over.ts';
import { assertScopeIsNotAuthority } from '@lotsman/acp/gate';

export const METHOD_TAKE = 's.take';
export const METHOD_ROUND = 's.round';
export const METHOD_FETCH = 's.fetch';
export const METHOD_CONFIRM = 's.confirm';
export const METHOD_RELEASE = 's.release';
/** The event every connected device gets once a session moved. */
export const TOPIC_MOVED = 's.moved';

/** Characters of the transfer text per `s.fetch` answer: far below a frame even when every one is escaped. */
export const CHUNK_CHARS = 100_000;
/** How long a reservation lasts without being finished. */
export const TICKET_MS = 30 * 60_000;
/** The hand-over round is a turn of an agent: it may take a while. */
export const ROUND_WAIT_MS = 15 * 60_000;
/** Open reservations one device may hold at once. */
export const TICKETS_PER_DEVICE = 4;
/** Longest transfer text the taking side accepts, in characters. */
export const TRANSFER_MAX = 128 * 1024 * 1024;
/** A lost `s.confirm` answer is asked again this many times before the result is "unconfirmed". */
const CONFIRM_TRIES = 3;

/** What moves: the record and the agent's own file (`null` for an agent whose state is not moved). */
export interface TakeOverPayload {
  readonly record: SessionRecord;
  readonly state: { readonly agent: StateAgent; readonly text: string } | null;
}

/** What the source device does, as the serving side asks for it. */
export interface TakeOverHost {
  /** The session's agent and its working folder here; `null` for a session that is not here. */
  describe(sessionId: string): { readonly agent: string; readonly cwd: string } | null;
  blocker(sessionId: string): string | null;
  runHandoffRound(sessionId: string, toName: string): Promise<string>;
  exportTransfer(sessionId: string): Promise<TakeOverPayload>;
  /** Changes whenever the conversation does; compared at the commit. */
  version(sessionId: string): string;
  finish(
    sessionId: string,
    to: { readonly device: string; readonly name: string },
  ): Promise<{ readonly cleanup?: string }>;
}

/** What became of a reservation; a source that offered the session learns the outcome from it. */
export interface TicketEvent {
  readonly session: string;
  readonly device: string;
  /** `committing`: the taker confirmed; `moved` or `released` follows, whatever happens to the node. */
  readonly state: 'taken' | 'refused' | 'committing' | 'released' | 'expired' | 'moved';
  /** This device's own sentence, when it is the one that said no. */
  readonly reason?: string;
}

export interface TakeOverServerOptions {
  readonly devices: { get(id: string): Device | undefined };
  /** Absent: this device hands no session over. */
  readonly host: TakeOverHost | undefined;
  readonly now: () => number;
  /** Tell every connected device (`s.moved`). */
  readonly announce: (topic: string, data: unknown) => void;
  readonly log: (line: string) => void;
  readonly onTicket?: (event: TicketEvent) => void;
}

interface Ticket {
  readonly session: string;
  readonly device: string;
  readonly at: number;
  text?: string;
  version?: string;
  /** The transfer is being built; a second `s.fetch` waits for it instead of building another. */
  building?: Promise<string>;
  /** The hand-over round's report, kept so a repeated `s.round` runs no second turn. */
  round?: Promise<string>;
  /** The commit, running or done: `s.confirm` is idempotent per ticket. */
  commit?: Promise<{ readonly cleanup?: string }>;
  committed?: boolean;
}

const isId = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value !== '' && value.length <= max;

export class TakeOverServer {
  readonly #options: TakeOverServerOptions;
  readonly #tickets = new Map<string, Ticket>();

  constructor(options: TakeOverServerOptions) {
    this.#options = options;
  }

  /** Whether `method` is one of ours. */
  static serves(method: string): boolean {
    return (
      method === METHOD_TAKE ||
      method === METHOD_ROUND ||
      method === METHOD_FETCH ||
      method === METHOD_CONFIRM ||
      method === METHOD_RELEASE
    );
  }

  async handle(method: string, params: unknown, who: Device): Promise<unknown> {
    try {
      return await this.#serve(method, params, who);
    } catch (error) {
      const id = (params as { id?: unknown } | null)?.id;
      if (method === METHOD_TAKE && isId(id) && error instanceof RpcError)
        this.#tell({ session: id, device: who.id, state: 'refused', reason: error.message });
      throw error;
    }
  }

  /** Drops what ran out. `handle` does it too; a source that waits for an outcome cannot wait for a call. */
  sweep(): void {
    this.#expire();
  }

  #tell(event: TicketEvent): void {
    this.#options.onTicket?.(event);
  }

  async #serve(method: string, params: unknown, who: Device): Promise<unknown> {
    const device = this.#device(who);
    const host = this.#options.host;
    if (!host) throw new RpcError('refused', _('This device does not hand sessions over.'));
    const p = typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    this.#expire();
    if (method === METHOD_TAKE) return this.#take(host, device, p);
    const ticketId = p['ticket'];
    if (!isId(ticketId, 100)) throw new RpcError('malformed', 'ticket is required');
    const ticket = this.#tickets.get(ticketId);
    if (!ticket) throw new RpcError('expired', _('The hand-over has expired. Start it again.'));
    if (ticket.device !== device.id)
      throw new RpcError('forbidden', _('That hand-over belongs to another device.'));
    switch (method) {
      case METHOD_ROUND:
        if (ticket.commit) throw new RpcError('refused', _('The hand-over has expired. Start it again.'));
        ticket.round ??= host.runHandoffRound(ticket.session, device.name);
        return { report: await ticket.round };
      case METHOD_FETCH:
        return this.#fetch(host, ticket, p['offset']);
      case METHOD_CONFIRM:
        return this.#confirm(host, ticketId, ticket, device);
      default:
        // A committed ticket stays until it expires: its `confirm` may still be asked again.
        if (!ticket.commit) {
          this.#tickets.delete(ticketId);
          this.#tell({ session: ticket.session, device: ticket.device, state: 'released' });
        }
        return {};
    }
  }

  /** The asking device as the list says it is now: not revoked, with `view` and `move`. */
  #device(who: Device): Device {
    const device = this.#options.devices.get(who.id);
    if (!device || device.revokedAt !== undefined || !this.#mayMove(device))
      throw new RpcError('forbidden', _('This device may not take sessions from here.'));
    return device;
  }

  #mayMove(device: Device): boolean {
    if (device.revokedAt !== undefined) return false;
    const rights = knownRights(device);
    return rights.includes('view') && rights.includes('move');
  }

  #take(host: TakeOverHost, device: Device, p: Record<string, unknown>): unknown {
    const id = p['id'];
    if (!isId(id)) throw new RpcError('malformed', 'id is required');
    const about = host.describe(id);
    if (!about) throw new RpcError('unknown-session', _('There is no such session here.'));
    const open = [...this.#tickets.values()].filter((ticket) => !ticket.committed);
    if (open.some((ticket) => ticket.session === id))
      throw new RpcError('refused', _('That session is already being taken over.'));
    if (open.filter((ticket) => ticket.device === device.id).length >= TICKETS_PER_DEVICE)
      throw new RpcError('refused', _('This device has too many hand-overs open.'));
    const blocker = host.blocker(id);
    if (blocker !== null) throw new RpcError('refused', blocker);
    const ticket = `tk_${randomBytes(12).toString('hex')}`;
    this.#tickets.set(ticket, { session: id, device: device.id, at: this.#options.now() });
    this.#options.log(`${device.name}: is taking over ${id}`);
    this.#tell({ session: id, device: device.id, state: 'taken' });
    return { ticket, agent: about.agent, cwd: about.cwd };
  }

  async #fetch(host: TakeOverHost, ticket: Ticket, offset: unknown): Promise<unknown> {
    if (!Number.isInteger(offset) || (offset as number) < 0)
      throw new RpcError('malformed', 'offset is an index');
    const at = offset as number;
    if (ticket.commit) throw new RpcError('refused', _('The hand-over has expired. Start it again.'));
    if (ticket.text === undefined) {
      if (at !== 0 && !ticket.building) throw new RpcError('malformed', 'the transfer starts at 0');
      ticket.building ??= this.#build(host, ticket);
      try {
        await ticket.building;
      } catch (error) {
        ticket.building = undefined;
        throw error;
      }
    }
    if (ticket.text === undefined) throw new RpcError('refused', 'the transfer is not ready');
    if (at > ticket.text.length) throw new RpcError('malformed', 'offset is past the end');
    return { data: ticket.text.slice(at, at + CHUNK_CHARS), total: ticket.text.length };
  }

  async #build(host: TakeOverHost, ticket: Ticket): Promise<string> {
    const blocker = host.blocker(ticket.session);
    // The reservation is ours: a blocker now is a turn that started since `take`.
    if (blocker !== null) throw new RpcError('refused', blocker);
    ticket.version = host.version(ticket.session);
    ticket.text = JSON.stringify(await host.exportTransfer(ticket.session));
    return ticket.text;
  }

  /**
   * Commit once per ticket. The ticket stays (marked) until it expires, and a repeated `confirm` gets the
   * same answer: the taker asks again when an answer was lost, and must learn what really happened.
   */
  async #confirm(host: TakeOverHost, id: string, ticket: Ticket, device: Device): Promise<unknown> {
    if (!ticket.commit) {
      if (ticket.text === undefined) throw new RpcError('refused', 'nothing was transferred yet');
      if (host.version(ticket.session) !== ticket.version) {
        this.#tickets.delete(id);
        const reason = _('The session changed while it was handed over. Try again.');
        this.#tell({ session: ticket.session, device: ticket.device, state: 'released', reason });
        throw new RpcError('stale', reason);
      }
      this.#tell({ session: ticket.session, device: ticket.device, state: 'committing' });
      ticket.commit = host.finish(ticket.session, { device: device.id, name: device.name });
      ticket.commit.then(
        () => {
          ticket.committed = true;
          this.#tell({ session: ticket.session, device: ticket.device, state: 'moved' });
          this.#afterCommit(ticket, device);
        },
        (error: unknown) => {
          // Not committed: free the session for another try.
          if (this.#tickets.get(id) === ticket) this.#tickets.delete(id);
          this.#tell({
            session: ticket.session,
            device: ticket.device,
            state: 'released',
            reason: error instanceof Error ? error.message : String(error),
          });
        },
      );
    }
    const done = await ticket.commit;
    return done.cleanup === undefined ? {} : { cleanup: done.cleanup };
  }

  /** News and log are nice to have: the move stands whether or not they get out. */
  #afterCommit(ticket: Ticket, device: Device): void {
    try {
      this.#options.announce(TOPIC_MOVED, { id: ticket.session, to: device.id });
      this.#options.log(`${device.name}: took over ${ticket.session}`);
    } catch {
      // a closed channel must not undo or hide a commit
    }
  }

  /** Drops tickets that ran out, and those of a device that was revoked or lost the right since. */
  #expire(): void {
    const now = this.#options.now();
    for (const [id, ticket] of this.#tickets) {
      if (now - ticket.at <= TICKET_MS) {
        const device = this.#options.devices.get(ticket.device);
        if (ticket.committed || (device && this.#mayMove(device))) continue;
      }
      this.#tickets.delete(id);
      // A commit that is still running says itself how it ended.
      if (!ticket.commit) this.#tell({ session: ticket.session, device: ticket.device, state: 'expired' });
    }
  }
}

/** `TakeOverTransfer` from the text a source handed out, or `null` when it is not what a source sends. */
export function parseTakeOverPayload(text: string, expectedId: string): TakeOverPayload | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { record, state } = value as { record?: unknown; state?: unknown };
    if (typeof record !== 'object' || record === null) return null;
    const r = record as Record<string, unknown>;
    if (r['id'] !== expectedId || !Array.isArray(r['turns']) || typeof r['agent'] !== 'string') return null;
    if (!(r['turns'] as unknown[]).every((turn) => typeof turn === 'object' && turn !== null)) return null;
    // A record from a peer carries no authority (grants, trust, mcp servers): same guard as the store.
    assertScopeIsNotAuthority(r);
    if (state === null) return { record: record as SessionRecord, state: null };
    if (typeof state !== 'object' || state === undefined) return null;
    const s = state as Record<string, unknown>;
    if ((s['agent'] !== 'pi' && s['agent'] !== 'claude') || typeof s['text'] !== 'string') return null;
    return { record: record as SessionRecord, state: { agent: s['agent'], text: s['text'] } };
  } catch {
    return null;
  }
}

/** One request to the source; whoever carries it gives `s.round` the time of a turn (`ROUND_WAIT_MS`). */
export type TakeOverCall = (method: string, params: unknown) => Promise<unknown>;

const ASKED_REASONS = new Set(['refused', 'forbidden', 'unknown-session']);
/** The channel's own `RpcError`s: no answer came. They are thrown here, never sent by the source. */
const NO_ANSWER = new Set(['timeout', 'closed']);

/**
 * The source device as the taking device drives it. `call` is the channel's `request`; a refusal from the
 * source comes back as the sentence `blocker` is meant to give, anything else throws.
 */
export function remoteTakeOverSource(call: TakeOverCall): TakeOverSource {
  const tickets = new Map<string, string>();
  const ticketOf = (id: string): string => {
    const ticket = tickets.get(id);
    if (ticket === undefined) throw new Error('the hand-over was not started');
    return ticket;
  };
  return {
    blocker: async (id) => {
      try {
        const answer = (await call(METHOD_TAKE, { id })) as { ticket?: unknown };
        if (!isId(answer?.ticket, 100)) throw new Error('a malformed answer to a take-over');
        tickets.set(id, answer.ticket);
        return null;
      } catch (error) {
        if (error instanceof RpcError && ASKED_REASONS.has(error.code)) return error.message;
        throw error;
      }
    },
    runHandoffRound: async (id) => {
      const answer = (await call(METHOD_ROUND, { ticket: ticketOf(id) })) as { report?: unknown };
      if (typeof answer?.report !== 'string') throw new Error('a malformed hand-over report');
      return answer.report;
    },
    exportTransfer: async (id): Promise<TakeOverTransfer> => {
      const ticket = ticketOf(id);
      let text = '';
      for (;;) {
        const answer = (await call(METHOD_FETCH, { ticket, offset: text.length })) as {
          data?: unknown;
          total?: unknown;
        };
        if (typeof answer?.data !== 'string' || !Number.isInteger(answer.total))
          throw new Error('a malformed piece of the transfer');
        const total = answer.total as number;
        if (total < 0 || total > TRANSFER_MAX)
          throw new Error('the transfer is larger than this device takes');
        text += answer.data;
        if (text.length > total) throw new Error('the transfer is longer than it said');
        if (text.length === total) break;
        if (answer.data === '') throw new Error('the transfer stopped short');
      }
      const payload = parseTakeOverPayload(text, id);
      if (!payload) throw new Error('the transfer is not a session');
      return payload;
    },
    finish: async (id) => {
      const ticket = ticketOf(id);
      let answer: { cleanup?: unknown } | undefined;
      for (let attempt = 1; ; attempt++) {
        try {
          answer = (await call(METHOD_CONFIRM, { ticket })) as { cleanup?: unknown };
          break;
        } catch (error) {
          // An answer from the source is final: it said no (stale, expired, forbidden).
          if (error instanceof RpcError && !NO_ANSWER.has(error.code)) throw error;
          // Anything else (timeout, closed channel): the commit may stand. `confirm` is idempotent, so ask again.
          if (attempt >= CONFIRM_TRIES)
            throw new TakeOverUnconfirmed(
              `no answer to the take-over: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
      }
      tickets.delete(id);
      return typeof answer?.cleanup === 'string' ? { cleanup: answer.cleanup } : {};
    },
    release: async (id) => {
      const ticket = tickets.get(id);
      if (ticket === undefined) return;
      tickets.delete(id);
      await call(METHOD_RELEASE, { ticket });
    },
  };
}
