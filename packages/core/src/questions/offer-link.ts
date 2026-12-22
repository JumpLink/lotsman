/**
 * A move the source starts (ADR 0040, amendment 2026-12-22): "Move to <device>…" on the device the
 * session runs on. **An offer, then the existing pull**: the source sends one request, `s.offer {id,
 * report?}`, and the target runs the same take-over it runs when its own person asks (`s.take` …
 * `s.confirm`), without a second hand-over round. Every check, the filing and the rollback stay there.
 *
 * - `OfferSender` is the source's half: the round here, the request, and what became of it. No message
 *   reports back. The outcome is read off the requests of the pull (`TakeOverServer`'s `onTicket`): a
 *   commit is a move; a refused take, a release, a lapsed reservation or silence is not.
 * - `serveOffer` is the target's half: the sender needs `start` there, because an agent ends up running
 *   there. The offer is answered at once; what the person says on a card later is a release.
 * - `OfferRelay` carries an offer from `lotsman listen`, which holds the node, to the window that can
 *   take it. Without a window the offer is refused.
 */

import { RpcError, type Device } from '@gjsify/peer';

import { knownRights, rightLabel, type DeviceRight } from '../devices.ts';
import { _, fmt } from '../i18n.ts';
import { HANDOFF_REPORT_MAX } from '../take-over.ts';
import type { TakeOverHost, TicketEvent } from './take-over-link.ts';

export const METHOD_OFFER = 's.offer';

/** How long after an accepted offer the target's `s.take` may take. It asks nobody before it. */
export const OFFER_TAKE_MS = 60_000;
/** How long `listen` waits for its window to answer an offer; below the sender's own timeout. */
export const OFFER_ANSWER_MS = 20_000;

/** An offer as the target gets it: who sends it, by the target's own list, and what was sent. */
export interface SessionOffer {
  readonly device: string;
  readonly name: string;
  readonly id: string;
  /** What the session's agent wrote in the round on the source; `null` without one. */
  readonly report: string | null;
}

/** `accepted`: yes, or no answer came and it may still be one. The outcome tells which. */
export interface OfferAnswer {
  readonly accepted: boolean;
  readonly message: string;
}

export type OfferOutcome =
  | { readonly state: 'moved' }
  /** The session is still here; `message` says why, as far as this device can tell. */
  | { readonly state: 'kept'; readonly message: string };

/** What the window of the source drives: its own node's sender, or `listen`'s over the link. */
export interface OfferSource {
  /** Check that the session can go, and run the hand-over round if asked. Throws the sentence of a no. */
  prepare(device: string, id: string, round: boolean): Promise<string | null>;
  offer(device: string, id: string, report: string | null): Promise<OfferAnswer>;
  /** What became of the offer of session `id`; resolves when the target finished or gave up. */
  outcome(id: string): Promise<OfferOutcome>;
}

/** What `device` lacks here to take a session from this device, as a sentence; `null` when nothing. */
export function moveRightsProblem(name: string, rights: readonly DeviceRight[]): string | null {
  const missing = (['view', 'move'] as const).filter((right) => !rights.includes(right));
  if (missing.length === 0) return null;
  return fmt(
    _('{device} may not take sessions from here. Allow {rights} for it under Devices on this device.'),
    {
      device: name,
      rights: missing.map((right) => `“${rightLabel(right)}”`).join(', '),
    },
  );
}

/** What this device lacks on `name` to move a session there; the same words on both sides. */
export function startRightProblem(name: string): string {
  return fmt(
    _('This device may not start sessions on {device}. There, allow {right} for it under Devices.'),
    {
      device: name,
      right: `“${rightLabel('start')}”`,
    },
  );
}

/** What a device says that knows no offers. */
export function offerTooOld(name: string): string {
  return fmt(_('Lotsman on {device} is too old to be offered a session. Update it there.'), { device: name });
}

interface OpenOffer {
  readonly device: string;
  readonly name: string;
  readonly at: number;
  /** The target said yes; without it, its answer was lost. */
  answered: boolean;
  taken: boolean;
  committing: boolean;
  settled: boolean;
  readonly done: Promise<OfferOutcome>;
  readonly settle: (outcome: OfferOutcome) => void;
}

export interface OfferSenderOptions {
  readonly devices: { get(id: string): Device | undefined };
  /** This device as the source of a take-over; absent: it hands no session over. */
  readonly host: TakeOverHost | undefined;
  /** One request to a connected device; rejects with the channel's `RpcError`. */
  readonly request: (device: string, method: string, params: unknown) => Promise<unknown>;
  readonly now: () => number;
}

export class OfferSender implements OfferSource {
  readonly #options: OfferSenderOptions;
  /** By session. A finished one stays until the session is offered again, so its outcome can be read. */
  readonly #offers = new Map<string, OpenOffer>();

  constructor(options: OfferSenderOptions) {
    this.#options = options;
  }

  async prepare(deviceId: string, id: string, round: boolean): Promise<string | null> {
    const host = this.#options.host;
    if (!host) throw new Error(_('This device does not hand sessions over.'));
    // Before the round: it costs a turn, and a move that cannot happen must not.
    const device = this.#device(deviceId);
    if (typeof device === 'string') throw new Error(device);
    const blocker = host.blocker(id);
    if (blocker !== null) throw new Error(blocker);
    if (!round) return null;
    const report = (await host.runHandoffRound(id, device.name)).trim();
    return report === '' ? null : report;
  }

  async offer(deviceId: string, id: string, report: string | null): Promise<OfferAnswer> {
    const no = (message: string): OfferAnswer => ({ accepted: false, message });
    const device = this.#device(deviceId);
    if (typeof device === 'string') return no(device);
    this.sweep();
    const earlier = this.#offers.get(id);
    if (earlier && !earlier.settled)
      return no(fmt(_('This session is already moving to {device}.'), { device: earlier.name }));
    // Open before it is sent: the target may take the session before its answer is read here.
    const open = this.#open(device);
    this.#offers.set(id, open);
    try {
      const answer = await this.#options.request(deviceId, METHOD_OFFER, {
        id,
        ...(report === null ? {} : { report: cut(report) }),
      });
      open.answered = true;
      const message = (answer as { message?: unknown } | null)?.message;
      return { accepted: true, message: typeof message === 'string' ? message : '' };
    } catch (error) {
      // Only the answer was lost: the target may be taking the session. The offer stays open, and the pull
      // or its absence (`sweep`) says what happened.
      const lost = error instanceof RpcError && (error.code === 'timeout' || error.code === 'closed');
      if (lost || open.taken) return { accepted: true, message: '' };
      if (this.#offers.get(id) === open) this.#offers.delete(id);
      if (error instanceof RpcError)
        return no(error.code === 'unknown-method' ? offerTooOld(device.name) : error.message);
      return no(fmt(_('{device} did not answer. Is it still connected?'), { device: device.name }));
    }
  }

  async outcome(id: string): Promise<OfferOutcome> {
    const open = this.#offers.get(id);
    if (!open) throw new Error('that session was not offered');
    return open.done;
  }

  /** What the pull did with a reservation here (`TakeOverServer`'s `onTicket`). */
  note(event: TicketEvent): void {
    const open = this.#offers.get(event.session);
    if (!open || open.settled || open.device !== event.device) return;
    switch (event.state) {
      case 'taken':
        open.taken = true;
        return;
      case 'committing':
        open.committing = true;
        return;
      case 'moved':
        return open.settle({ state: 'moved' });
      case 'refused':
        // With a reservation running this is another try, not the end of the one that runs.
        if (!open.taken) open.settle({ state: 'kept', message: event.reason ?? '' });
        return;
      case 'expired':
        return open.settle({
          state: 'kept',
          message: fmt(_('{device} took too long. The session stays here.'), { device: open.name }),
        });
      default:
        return open.settle({
          state: 'kept',
          message:
            event.reason ??
            fmt(_('{device} did not take the session: it was declined there, or it failed. It stays here.'), {
              device: open.name,
            }),
        });
    }
  }

  /**
   * The node stops (it goes to `listen`, or the window closes): its reservations go with it, so no pull can
   * finish. A commit that already runs does, and says so itself.
   */
  close(): void {
    for (const open of this.#offers.values())
      if (!open.settled && !open.committing)
        open.settle({
          state: 'kept',
          message: fmt(
            _('The link to the devices was closed here before {device} had the session. It stays here.'),
            { device: open.name },
          ),
        });
  }

  /** Ends offers nothing came of: no `s.take` within `OFFER_TAKE_MS`. Called every few seconds. */
  sweep(): void {
    for (const open of this.#offers.values())
      if (!open.settled && !open.taken && this.#options.now() - open.at > OFFER_TAKE_MS)
        open.settle({
          state: 'kept',
          message: fmt(
            open.answered
              ? _('{device} accepted, but never fetched the session. It stays here.')
              : _('{device} neither answered nor fetched the session. It stays here.'),
            { device: open.name },
          ),
        });
  }

  #open(device: Device): OpenOffer {
    let settle: (outcome: OfferOutcome) => void = () => undefined;
    const done = new Promise<OfferOutcome>((resolve) => (settle = resolve));
    const open: OpenOffer = {
      device: device.id,
      name: device.name,
      at: this.#options.now(),
      answered: false,
      taken: false,
      committing: false,
      settled: false,
      done,
      settle: (outcome) => {
        open.settled = true;
        settle(outcome);
      },
    };
    return open;
  }

  /** The device as the list says it is now, or the sentence why no session can go there. */
  #device(id: string): Device | string {
    const device = this.#options.devices.get(id);
    if (!device || device.revokedAt !== undefined) return _('That device is not paired any more.');
    return moveRightsProblem(device.name, knownRights(device)) ?? device;
  }
}

/** The report as it travels: what the take-over note keeps of it, and no more. */
function cut(report: string): string {
  return report.length > HANDOFF_REPORT_MAX ? `${report.slice(0, HANDOFF_REPORT_MAX)}…` : report;
}

/**
 * Serve `s.offer`. `device` is the sender as this device's list has it now, `here` this device's name.
 * `receive` decides and answers at once; absent: no window can take a session here.
 */
export async function serveOffer(
  params: unknown,
  device: Device | undefined,
  here: string,
  receive: ((offer: SessionOffer) => Promise<OfferAnswer>) | undefined,
): Promise<{ readonly message: string }> {
  if (!device || device.revokedAt !== undefined || !knownRights(device).includes('start'))
    throw new RpcError('forbidden', startRightProblem(here));
  const offer = parseOffer(params);
  if (!offer) throw new RpcError('malformed', 'id is required, and a report is a short text');
  const answer = receive ? await receive({ device: device.id, name: device.name, ...offer }) : noWindow(here);
  if (!answer.accepted) throw new RpcError('refused', answer.message);
  return { message: answer.message };
}

function parseOffer(params: unknown): { id: string; report: string | null } | null {
  if (typeof params !== 'object' || params === null) return null;
  const { id, report } = params as { id?: unknown; report?: unknown };
  if (typeof id !== 'string' || id === '' || id.length > 200) return null;
  if (report === undefined || report === null) return { id, report: null };
  // One more than the note keeps: the mark of a cut report.
  if (typeof report !== 'string' || report.length > HANDOFF_REPORT_MAX + 1) return null;
  return { id, report };
}

/** The answer of a device where nothing can take a session: no window is open. */
export function noWindow(here: string): OfferAnswer {
  return {
    accepted: false,
    message: fmt(_('No Lotsman window is open on {device}. Open it there, then try again.'), {
      device: here,
    }),
  };
}

/** An offer as it crosses the local link, checked; `null` when it is none. */
export function parseSessionOffer(value: unknown): SessionOffer | null {
  const offer = parseOffer(value);
  const { device, name } = (value ?? {}) as { device?: unknown; name?: unknown };
  if (!offer || typeof device !== 'string' || device === '' || typeof name !== 'string') return null;
  return { device, name, ...offer };
}

/** `listen`'s side of an offer: hand it to the window that watches, and wait for that window's answer. */
export class OfferRelay {
  readonly #here: string;
  readonly #waitMs: number;
  readonly #watchers = new Set<(key: string, offer: SessionOffer) => void>();
  readonly #open = new Map<
    string,
    { readonly watcher: unknown; readonly settle: (a: OfferAnswer) => void }
  >();
  #next = 1;

  constructor(here: string, waitMs = OFFER_ANSWER_MS) {
    this.#here = here;
    this.#waitMs = waitMs;
  }

  /** A window that takes offers; returns the way out, called when its link closes. */
  watch(send: (key: string, offer: SessionOffer) => void): () => void {
    this.#watchers.add(send);
    return () => {
      this.#watchers.delete(send);
      for (const open of [...this.#open.values()])
        if (open.watcher === send) open.settle(noWindow(this.#here));
    };
  }

  receive(offer: SessionOffer): Promise<OfferAnswer> {
    // The window opened last is the one on screen.
    const watcher = [...this.#watchers].at(-1);
    if (!watcher) return Promise.resolve(noWindow(this.#here));
    const key = `o${this.#next++}`;
    return new Promise((resolve) => {
      const settle = (answer: OfferAnswer): void => {
        clearTimeout(timer);
        this.#open.delete(key);
        resolve(answer);
      };
      const timer = setTimeout(
        () =>
          settle({
            accepted: false,
            message: fmt(_('The Lotsman window on {device} did not answer.'), { device: this.#here }),
          }),
        this.#waitMs,
      );
      this.#open.set(key, { watcher, settle });
      watcher(key, offer);
    });
  }

  /** The window's answer; `false` when that offer is not open (any more). */
  answer(key: string, answer: OfferAnswer): boolean {
    const open = this.#open.get(key);
    open?.settle(answer);
    return open !== undefined;
  }
}
