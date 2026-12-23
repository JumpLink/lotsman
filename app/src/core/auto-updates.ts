/**
 * Updates "by itself" (ADR 0054, part 2): the loop the window and `lotsman listen` both run. Whichever of
 * them finds a quiet moment first does the work; the shared lock and the shared list of tried versions keep
 * the other from doing it again.
 *
 * Nothing here decides *what* may be updated: `duePlan` does. This decides *when*, and keeps the books.
 */

import {
  aloneRecord,
  KNOWN_PROGRAMS,
  duePlan,
  knownProgramName,
  wayBack,
  type AgentUpdateMode,
  type ProgramState,
  type ProgramUpdater,
  type UpdateRecord,
} from '@lotsman/core';

import { readTries, writeTry, type Try, type UpdateLock } from './update-lock.ts';

/** How often it looks whether the moment is good; the first time this long after a start. */
export const TICK_MS = 5 * 60_000;

/** With nothing to do, how long until the programs are looked at again. The sources are asked once a day. */
const LOOK_AGAIN_MS = 60 * 60_000;

/** An agent that does not work already is looked at again after this. */
const UNWELL_MS = 24 * 60 * 60_000;

/** An installer that takes longer hangs. */
const RUN_LIMIT_MS = 10 * 60_000;

export interface AutoUpdatesOptions {
  readonly mode: () => AgentUpdateMode;
  /** The programs with the age of their releases; `force` asks the sources again. */
  readonly gather: (force: boolean) => Promise<readonly ProgramState[]>;
  readonly updater: ProgramUpdater;
  readonly lock: UpdateLock;
  /** The shared directory (`sharedUpdatesDir`). */
  readonly dir: string;
  /** Why nothing may start now (memory, battery, connection), or `null`. */
  readonly hold: () => string | null;
  /** The agent works, starts or did a moment ago, in any Lotsman. */
  readonly inUse: (agentId: string) => boolean;
  /** An update has ended, or one that was cut off was looked at. */
  readonly done: (state: Pick<ProgramState, 'known'>, record: UpdateRecord) => void | Promise<void>;
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

export class AutoUpdates {
  readonly #options: AutoUpdatesOptions;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #ticking: Promise<void> | null = null;
  #lookAt = 0;
  #held: string | null = null;
  /** Agents an update waits for. While all of them are in use there is nothing to look at. */
  #waitsFor: readonly string[] = [];
  /** Programs that did not work before anything was changed, and until when they are left alone. */
  readonly #unwell = new Map<string, number>();

  constructor(options: AutoUpdatesOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), TICK_MS);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /** No new update begins. One that runs goes on: cut off half-way it could leave no agent at all. */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#lookAt = Infinity;
  }

  /** One look; one that is under way is shared. Never rejects. */
  tick(): Promise<void> {
    this.#ticking ??= this.#look()
      .catch((error: unknown) =>
        this.#options.log(`stopped — ${error instanceof Error ? error.message : String(error)}`),
      )
      .then(() => {
        this.#ticking = null;
      });
    return this.#ticking;
  }

  /** Why not now, said once and not every five minutes. */
  #mayStart(): boolean {
    if (this.#options.mode() !== 'auto') return false;
    const why = this.#options.hold();
    if (why !== null && why !== this.#held) this.#options.log(`waits: ${why}`);
    this.#held = why;
    return why === null;
  }

  async #look(): Promise<void> {
    const { dir, lock, log } = this.#options;
    if (this.#now() < this.#lookAt || !this.#mayStart() || lock.holder() !== null) return;
    const { inUse } = this.#options;
    if (this.#waitsFor.length > 0 && this.#waitsFor.every(inUse)) return;
    this.#waitsFor = [];
    let states = await this.#options.gather(false);
    await this.#settle(states);
    const due = (state: ProgramState) =>
      this.#now() < (this.#unwell.get(state.known.key) ?? 0)
        ? null
        : duePlan(state, readTries(dir)[state.known.key] ?? null, this.#now());
    const waitsFor = new Set<string>();
    if (states.some((state) => due(state) !== null && !inUse(state.known.agentId))) {
      // The last question before anything changes: a release that was withdrawn since is not installed.
      states = await this.#options.gather(true);
    }
    for (const state of states) {
      const plan = due(state);
      if (plan === null) continue;
      const { known } = state;
      const free = (): boolean => this.#lookAt !== Infinity && this.#mayStart() && !inUse(known.agentId);
      if (!free()) {
        waitsFor.add(known.agentId);
        continue;
      }
      const name = knownProgramName(known);
      let limit: ReturnType<typeof setTimeout> | undefined;
      const run = this.#options.updater.alone(state, plan, () => {
        if (!free() || due(state) === null) return false;
        // From here on: waiting for another Lotsman's update is not this installer's time.
        limit = setTimeout(() => run.cancel(), RUN_LIMIT_MS);
        return true;
      });
      const result = await run.done;
      clearTimeout(limit);
      if (result === 'not-now') {
        waitsFor.add(known.agentId);
        continue;
      }
      if (result === 'unwell') {
        this.#unwell.set(known.key, this.#now() + UNWELL_MS);
        log(`${name} ${plan.from} does not work already, so it is not updated to ${plan.to}`);
        continue;
      }
      const record = aloneRecord(result, plan, new Date(this.#now()).toISOString());
      const why = result.result.kind === 'broken' ? ` (${result.result.reason})` : '';
      log(`${name} ${plan.from} → ${plan.to}: ${record.outcome}${why}`);
      await this.#options.done(state, record);
    }
    this.#waitsFor = [...waitsFor];
    if (waitsFor.size === 0 && this.#lookAt !== Infinity) this.#lookAt = this.#now() + LOOK_AGAIN_MS;
  }

  /**
   * An update whose Lotsman ended in the middle. Its installer may have gone on alone, so it gets time
   * first; then what is there is checked, and taken back when it does not work.
   */
  async #settle(states: readonly ProgramState[]): Promise<void> {
    const { dir, lock, updater } = this.#options;
    const open = Object.entries(readTries(dir)).filter(
      (entry): entry is [string, Try & { from: string }] =>
        entry[1].from !== undefined && Math.abs(this.#now() - entry[1].at) > RUN_LIMIT_MS,
    );
    for (const [key, tried] of open) {
      const { from, version, at } = tried;
      const state = states.find(({ known }) => known.key === key);
      const release = lock.take(state?.known.agentId ?? key);
      if (release === null) return;
      let works = false;
      try {
        works = state !== undefined && (await updater.works(state));
        writeTry(dir, key, { version, at });
      } finally {
        release();
      }
      const when = new Date(this.#now()).toISOString();
      const own = { at: when, byItself: true, untold: true, tried: version } as const;
      if (state && works) {
        const now = state.version ?? version;
        await this.#options.done(state, {
          ...own,
          outcome: now === from ? 'failed' : 'updated',
          from,
          to: now,
        });
        continue;
      }
      const plan = state ? wayBack(state, from, version, this.#now()) : null;
      const back = state && plan ? await updater.back(state, plan).done : null;
      const known = KNOWN_PROGRAMS.find((program) => program.key === key);
      if (known)
        await this.#options.done(
          { known },
          back?.ok
            ? { ...own, outcome: 'reverted', from: version, to: from }
            : { ...own, outcome: 'broken', from, to: back?.version ?? null },
        );
      this.#options.log(
        `${key}: the update to ${version} was cut off, ${back?.ok ? 'back at' : 'was'} ${from}`,
      );
    }
  }
}
