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
import type { TakeOverSource, TakeOverTransfer } from '../take-over.ts';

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

export interface TakeOverServerOptions {
  readonly devices: { get(id: string): Device | undefined };
  /** Absent: this device hands no session over. */
  readonly host: TakeOverHost | undefined;
  readonly now: () => number;
  /** Tell every connected device (`s.moved`). */
  readonly announce: (topic: string, data: unknown) => void;
  readonly log: (line: string) => void;
}

interface Ticket {
  readonly session: string;
  readonly device: string;
  readonly at: number;
  text?: string;
  version?: string;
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
    if (ticket.device !== device.id) throw new RpcError('forbidden', 'that ticket is not yours');
    switch (method) {
      case METHOD_ROUND:
        return { report: await host.runHandoffRound(ticket.session, device.name) };
      case METHOD_FETCH:
        return this.#fetch(host, ticket, p['offset']);
      case METHOD_CONFIRM:
        return this.#confirm(host, ticketId, ticket, device);
      default:
        this.#tickets.delete(ticketId);
        return {};
    }
  }

  /** The asking device as the list says it is now: not revoked, with `view` and `move`. */
  #device(who: Device): Device {
    const device = this.#options.devices.get(who.id);
    if (!device || device.revokedAt !== undefined) throw new RpcError('forbidden', 'device is revoked');
    const rights = knownRights(device);
    if (!rights.includes('view') || !rights.includes('move'))
      throw new RpcError('forbidden', _('This device may not take sessions from here.'));
    return device;
  }

  #take(host: TakeOverHost, device: Device, p: Record<string, unknown>): unknown {
    const id = p['id'];
    if (!isId(id)) throw new RpcError('malformed', 'id is required');
    const about = host.describe(id);
    if (!about) throw new RpcError('unknown-session', _('There is no such session here.'));
    if ([...this.#tickets.values()].some((ticket) => ticket.session === id))
      throw new RpcError('refused', _('That session is already being taken over.'));
    const blocker = host.blocker(id);
    if (blocker !== null) throw new RpcError('refused', blocker);
    const ticket = `tk_${randomBytes(12).toString('hex')}`;
    this.#tickets.set(ticket, { session: id, device: device.id, at: this.#options.now() });
    this.#options.log(`${device.name}: is taking over ${id}`);
    return { ticket, agent: about.agent, cwd: about.cwd };
  }

  async #fetch(host: TakeOverHost, ticket: Ticket, offset: unknown): Promise<unknown> {
    if (!Number.isInteger(offset) || (offset as number) < 0)
      throw new RpcError('malformed', 'offset is an index');
    const at = offset as number;
    if (ticket.text === undefined) {
      if (at !== 0) throw new RpcError('malformed', 'the transfer starts at 0');
      const blocker = host.blocker(ticket.session);
      // The reservation is ours: a blocker now is a turn that started since `take`.
      if (blocker !== null) throw new RpcError('refused', blocker);
      ticket.version = host.version(ticket.session);
      ticket.text = JSON.stringify(await host.exportTransfer(ticket.session));
    }
    if (at > ticket.text.length) throw new RpcError('malformed', 'offset is past the end');
    return { data: ticket.text.slice(at, at + CHUNK_CHARS), total: ticket.text.length };
  }

  async #confirm(host: TakeOverHost, id: string, ticket: Ticket, device: Device): Promise<unknown> {
    if (ticket.text === undefined) throw new RpcError('refused', 'nothing was transferred yet');
    if (host.version(ticket.session) !== ticket.version) {
      this.#tickets.delete(id);
      throw new RpcError('stale', _('The session changed while it was handed over. Try again.'));
    }
    this.#tickets.delete(id);
    const done = await host.finish(ticket.session, { device: device.id, name: device.name });
    this.#options.announce(TOPIC_MOVED, { id: ticket.session, to: device.id });
    this.#options.log(`${device.name}: took over ${ticket.session}`);
    return done.cleanup === undefined ? {} : { cleanup: done.cleanup };
  }

  #expire(): void {
    const now = this.#options.now();
    for (const [id, ticket] of this.#tickets) if (now - ticket.at > TICKET_MS) this.#tickets.delete(id);
  }
}

/** `TakeOverTransfer` from the text a source handed out, or `null` when it is not what a source sends. */
export function parseTakeOverPayload(text: string): TakeOverPayload | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { record, state } = value as { record?: unknown; state?: unknown };
    if (typeof record !== 'object' || record === null) return null;
    const r = record as Record<string, unknown>;
    if (!isId(r['id']) || !Array.isArray(r['turns']) || typeof r['agent'] !== 'string') return null;
    if (state === null) return { record: record as SessionRecord, state: null };
    if (typeof state !== 'object' || state === undefined) return null;
    const s = state as Record<string, unknown>;
    if ((s['agent'] !== 'pi' && s['agent'] !== 'claude') || typeof s['text'] !== 'string') return null;
    return { record: record as SessionRecord, state: { agent: s['agent'], text: s['text'] } };
  } catch {
    return null;
  }
}

type Call = (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;

const ASKED_REASONS = new Set(['refused', 'forbidden', 'unknown-session']);

/**
 * The source device as the taking device drives it. `call` is the channel's `request`; a refusal from the
 * source comes back as the sentence `blocker` is meant to give, anything else throws.
 */
export function remoteTakeOverSource(call: Call): TakeOverSource {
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
      const answer = (await call(METHOD_ROUND, { ticket: ticketOf(id) }, ROUND_WAIT_MS)) as {
        report?: unknown;
      };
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
        text += answer.data;
        if (text.length >= (answer.total as number)) break;
        if (answer.data === '') throw new Error('the transfer stopped short');
      }
      const payload = parseTakeOverPayload(text);
      if (!payload) throw new Error('the transfer is not a session');
      return payload;
    },
    finish: async (id) => {
      const answer = (await call(METHOD_CONFIRM, { ticket: ticketOf(id) })) as { cleanup?: unknown };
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
