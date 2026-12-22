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
  startRightProblem,
  type DeviceRight,
  type HostInfo,
  type OfferAnswer,
  type SessionOffer,
  type WireSession,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import type { MainSessionSettings } from './settings.ts';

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
    .map((peer) => ({ id: peer.id, name: peer.name, problem: problemOf(peer) }));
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
  /** Whether a session from that device is on its way already: one card at a time. */
  busy(device: string): boolean;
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
  const busy = (): OfferAnswer =>
    no(fmt(_('{device} is still taking another session from here.'), { device: ports.here }));
  if (ports.busy(offer.device)) return busy();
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
  if (ports.busy(offer.device)) return busy();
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
 * session is started. Settings that cannot be read ask.
 */
export function offerNeedsYes(settings: () => MainSessionSettings | undefined): boolean {
  try {
    return settings()?.askBeforeStart === true;
  } catch {
    return true;
  }
}
