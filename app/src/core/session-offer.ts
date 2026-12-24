/**
 * "Move to <device>…" (ADR 0040, amendment 2026-12-22), the rules a window needs on either side: which
 * devices the source lists (`moveTargets`), and what the target checks before it says yes to an offer
 * (`answerOffer`). The move itself is the pull of `take-over-target.ts`; the wire is `offer-link.ts`.
 *
 * Pure, no `gi://`.
 */

import {
  agentLabel,
  moveRightsProblem,
  offerTooOld,
  parseDeviceLook,
  startRightProblem,
  type DeviceLook,
  type DeviceRight,
  type HostInfo,
  type OfferAnswer,
  type SessionOffer,
  type WireSession,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { DEFAULT_MAIN_SESSION_KEY, type SettingsRead } from './settings.ts';

/** A paired device as the source knows it. */
export interface MovePeer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  /** What it may do here. */
  readonly rights: readonly DeviceRight[];
  /** What its host said about itself; `null` when it has not. */
  readonly info: HostInfo | null;
}

export interface MoveTarget {
  readonly id: string;
  readonly name: string;
  /** What kind of machine it is; absent until it said so. */
  readonly look?: DeviceLook;
  /** Why it cannot be chosen, and what to change; `null` when it can. */
  readonly problem: string | null;
}

/**
 * The devices a session of `agent` can move to. A device that is away or runs another agent is not
 * listed: nothing a person sets there changes that now. One that lacks a right is, with what to allow.
 * What is known here may be old, so the target checks all of it again.
 */
export function moveTargets(agent: string, peers: readonly MovePeer[]): MoveTarget[] {
  return peers
    .filter((peer) => peer.online)
    .filter(({ info }) => info === null || info.agents.some((entry) => entry.id.split(':')[0] === agent))
    .map((peer) => ({
      id: peer.id,
      name: peer.name,
      ...lookOf(peer.info),
      problem: problemOf(peer),
    }));
}

function lookOf(info: HostInfo | null): { readonly look?: DeviceLook } {
  const look = parseDeviceLook(info);
  return look ? { look } : {};
}

function problemOf({ name, rights, info }: MovePeer): string | null {
  const here = moveRightsProblem(name, rights);
  if (here !== null) return here;
  if (info === null)
    return fmt(
      _('{device} has not said which agents it runs. There, allow this device to view it, under Devices.'),
      { device: name },
    );
  if (info.mayStart === undefined) return offerTooOld(name);
  return info.mayStart ? null : startRightProblem(name);
}

export interface OfferPorts {
  /** This device's name, for the sentence the other device shows. */
  readonly here: string;
  /** The sessions the offering device lists, asked now. */
  list(device: string): Promise<readonly WireSession[]>;
  /** The launcher ids this device can start. */
  agents(): readonly string[];
  /** Whether that device may offer now (`OfferGate`): one card at a time, and a pause after a no. */
  state(device: string): 'free' | 'busy' | 'paused';
  /** Begin the pull; not waited for. */
  start(offer: SessionOffer, session: WireSession): void;
  /** How long the list may take. */
  readonly waitMs?: number;
}

/**
 * Answer an offer at once. The agent and the title are read from the device's own list, the same one a
 * pull goes by, and not from the offer.
 */
export async function answerOffer(offer: SessionOffer, ports: OfferPorts): Promise<OfferAnswer> {
  const no = (message: string): OfferAnswer => ({ accepted: false, message });
  const held = (): OfferAnswer | null => {
    const state = ports.state(offer.device);
    if (state === 'busy')
      return no(fmt(_('{device} is still taking another session from here.'), { device: ports.here }));
    if (state === 'paused')
      return no(
        fmt(_('The last move to {device} came to nothing. Wait a while, then try again.'), {
          device: ports.here,
        }),
      );
    return null;
  };
  const before = held();
  if (before) return before;
  let sessions: readonly WireSession[];
  try {
    sessions = await within(ports.list(offer.device), ports.waitMs ?? 10_000, offer.name);
  } catch (error) {
    return no(
      fmt(_('{device} could not read the session: {reason}'), {
        device: ports.here,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  const session = sessions.find((candidate) => candidate.id === offer.id);
  if (!session) return no(fmt(_('{device} does not list that session.'), { device: offer.name }));
  if (!ports.agents().includes(session.agent))
    return no(
      fmt(_('{device} does not run {agent}. A session moves only to a device with the same agent.'), {
        device: ports.here,
        agent: agentLabel(session.agent),
      }),
    );
  // Asked again: another offer may have come in while the list was read.
  const meanwhile = held();
  if (meanwhile) return meanwhile;
  ports.start(offer, session);
  return { accepted: true, message: '' };
}

function within<T>(work: Promise<T>, ms: number, name: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(fmt(_('{device} did not answer.'), { device: name }))),
      ms,
    );
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Whether the person here is asked before an offered session is taken: the setting that asks before a
 * session is started. `readSettings` answers a broken or unreadable file with the defaults and a problem;
 * the default is not to ask, so a problem asks.
 */
export function offerNeedsYes(read: SettingsRead): boolean {
  if (read.problem !== null) return true;
  return read.settings.mainSession?.[DEFAULT_MAIN_SESSION_KEY]?.askBeforeStart === true;
}

/** The first pause after an offer that came to nothing; it doubles with each further one. */
const PAUSE_MS = 30_000;
const PAUSE_MAX_MS = 30 * 60_000;

/** How a pull ended, for the gate. `kept-by-person`: one the person here started, or that began nothing. */
export type PullEnd = 'moved' | 'failed' | 'kept-by-person';

/**
 * How often another device may offer a session here. One pull per device at a time, whoever started it,
 * and a growing pause after an offer that was declined or failed: a device with `start` must not be able
 * to put a card or an error on screen in a loop. A session that moves ends the pauses.
 */
export class OfferGate {
  readonly #now: () => number;
  readonly #running = new Map<string, number>();
  readonly #pauses = new Map<string, { readonly until: number; readonly failures: number }>();

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  state(device: string): 'free' | 'busy' | 'paused' {
    if ((this.#running.get(device) ?? 0) > 0) return 'busy';
    return this.#now() < (this.#pauses.get(device)?.until ?? 0) ? 'paused' : 'free';
  }

  begin(device: string): void {
    this.#running.set(device, (this.#running.get(device) ?? 0) + 1);
  }

  end(device: string, how: PullEnd): void {
    this.#running.set(device, Math.max(0, (this.#running.get(device) ?? 0) - 1));
    if (how === 'moved') this.#pauses.delete(device);
    if (how !== 'failed') return;
    const failures = (this.#pauses.get(device)?.failures ?? 0) + 1;
    const pause = Math.min(PAUSE_MS * 2 ** (failures - 1), PAUSE_MAX_MS);
    this.#pauses.set(device, { until: this.#now() + pause, failures });
  }
}
