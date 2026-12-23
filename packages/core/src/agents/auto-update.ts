/**
 * Which program Lotsman may update by itself, and to which version (ADR 0054, part 2). Pure.
 *
 * **Only with the person's standing yes** (`AgentUpdateMode` `auto`), only for the known programs from the
 * source that belongs to their installation, only to an exact version, and only where there is a way back.
 */

import { isNewerVersion, type Release } from './adapter-update.ts';
import { chatUpdates, unattendedPlan, type ProgramState, type UpdatePlan } from './program-update.ts';

/** `off`: only what a button starts. `tell`: say that something is newer. `auto`: update by itself. */
export type AgentUpdateMode = 'off' | 'tell' | 'auto';

export const AGENT_UPDATE_MODES: readonly AgentUpdateMode[] = ['off', 'tell', 'auto'];

/** Telling costs nothing and changes nothing; replacing the person's programs is theirs to turn on. */
export const DEFAULT_AGENT_UPDATES: AgentUpdateMode = 'tell';

/**
 * How old a release has to be. A broken or hijacked one is usually noticed and withdrawn within hours, and
 * a day later it is gone from the list. Longer would hold back the fixes that follow a release.
 */
export const MIN_RELEASE_AGE_MS = 24 * 60 * 60 * 1000;

/** One program is changed at most once in this time. */
export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The last version that was tried for a program, whoever pressed the button and however it ended. */
export interface TriedVersion {
  readonly version: string;
  /** Epoch ms. */
  readonly at: number;
}

/** The newest release that is old enough and not newer than what the source offers now. */
export function agedRelease(releases: readonly Release[], latest: string, now: number): Release | null {
  const old = releases.filter(
    ({ version, at }) => now - at >= MIN_RELEASE_AGE_MS && !isNewerVersion(version, latest),
  );
  return old.reduce<Release | null>(
    (best, release) => (best === null || isNewerVersion(release.version, best.version) ? release : best),
    null,
  );
}

/**
 * The update to run by itself now, or `null`.
 *
 * **A version is tried once.** One that did not work is not tried again, and one the person went back from
 * is not put there a second time; only a later release changes that.
 */
export function duePlan(state: ProgramState, tried: TriedVersion | null, now: number): UpdatePlan | null {
  if (state.latest === null) return null;
  const release = agedRelease(state.releases ?? [], state.latest, now);
  if (release === null) return null;
  if (tried !== null) {
    if (!isNewerVersion(release.version, tried.version)) return null;
    // A time in the future is a clock that was set back, not a reason to wait.
    if (tried.at <= now && now - tried.at < UPDATE_INTERVAL_MS) return null;
  }
  return unattendedPlan(state, release.version);
}

/** Whether the newest version will come by itself, so nobody has to be asked to press the button. */
export function comesByItself(state: ProgramState, tried: TriedVersion | null): boolean {
  if (state.latest === null || unattendedPlan(state, state.latest) === null) return false;
  return tried === null || isNewerVersion(state.latest, tried.version);
}

/** What a new chat card offers: updates a chat would notice, and that do not come by themselves. */
export function offeredUpdates(
  states: readonly ProgramState[],
  mode: AgentUpdateMode,
  tries: () => Readonly<Record<string, TriedVersion>>,
): readonly ProgramState[] {
  if (mode === 'off') return [];
  const offers = chatUpdates(states);
  if (mode === 'tell' || offers.length === 0) return offers;
  const tried = tries();
  return offers.filter((state) => !comesByItself(state, tried[state.known.key] ?? null));
}
