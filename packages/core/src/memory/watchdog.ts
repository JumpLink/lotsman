/**
 * The memory watchdog (ADR 0050): looks at the device's memory, and reacts to it in stages. **It decides, its
 * ports act**; no `gi://`, no path and no wording here, so every stage is a test with invented numbers.
 *
 * A slow timer, not a PSI trigger. A trigger needs `poll()` for `POLLPRI` on the open file, which neither Node
 * nor GJS offers, and it stays silent while memory runs low without anybody waiting yet. Looking costs two small
 * reads: every 5 s while there is enough, every second when it gets close, and not at all while no agent runs.
 */

import { parseMemoryCause, type MemoryCause } from './cause.ts';
import {
  agentsAreTheCause,
  groupBytes,
  MemoryStages,
  STAGE,
  stageOf,
  type GroupMemory,
  type MemoryMarks,
  type MemoryReading,
  type Stage,
} from './stages.ts';

/** One agent with everything it started. */
export interface WatchedGroup {
  /** What to call it in the log. */
  readonly name: string;
  /** End all of it now. `bytes` is what the session is told it used. */
  stopForMemory(bytes: number): Promise<void>;
}

export interface MemoryWatchPorts {
  read(): MemoryReading | null;
  /** The live agents of this process. */
  groups(): readonly WatchedGroup[];
  measure(groups: readonly WatchedGroup[]): Promise<ReadonlyMap<WatchedGroup, GroupMemory>>;
  /** End the agents that do nothing right now, keeping their sessions. How many. */
  endIdle(): Promise<number>;
  /** Whether this process may stop its largest agent now: one device, one stop at a time. */
  mayStop?(): boolean;
  onState?(state: MemoryWatchState): void;
  log?(line: string): void;
  now?(): number;
}

/** What a surface tells the person. */
export interface MemoryWatchState {
  readonly stage: Stage;
  /** Agents ended while idle since memory was last fine. */
  readonly idleEnded: number;
  /** Something other than Lotsman holds the memory, so nothing is ended. */
  readonly elsewhere: boolean;
  /** What uses the most, once it was measured (ADR 0053). */
  readonly cause?: MemoryCause;
}

export const MEMORY_FINE: MemoryWatchState = { stage: STAGE.fine, idleEnded: 0, elsewhere: false };

/** The state as it came over the host's link. Anything unknown is "fine": an older host says nothing. */
export function parseMemoryState(value: unknown): MemoryWatchState {
  const { stage, idleEnded, elsewhere, cause } = (value ?? {}) as Record<string, unknown>;
  const known = Object.values(STAGE).find((one) => one === stage);
  if (known === undefined) return MEMORY_FINE;
  const parsed = parseMemoryCause(cause);
  return {
    stage: known,
    idleEnded: typeof idleEnded === 'number' ? idleEnded : 0,
    elsewhere: elsewhere === true,
    ...(parsed ? { cause: parsed } : {}),
  };
}

const SLOW_MS = 5000;
const FAST_MS = 1000;
/** Look fast from this many times the tight mark on. */
const CLOSE_FACTOR = 1.5;
/** After idle agents ended, the memory needs a moment to come back before a session is stopped for it. */
const IDLE_SETTLE_MS = 3000;
/** After a stop: no other one until the memory is really back, or this long has passed without that. */
const RECOVER_MS = 30_000;
/** Outside a Flatpak measuring is a few reads, inside one it is a process that looks at all others. */
const MEASURE_EVERY_MS = 5000;

export class MemoryWatchdog {
  readonly #ports: MemoryWatchPorts;
  readonly #marks: MemoryMarks;
  readonly #stages: MemoryStages;
  #state = MEMORY_FINE;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #looking = false;
  #closed = false;
  #close = false;
  /** Idle agents ended: no session is stopped before this time. */
  #settledAt = 0;
  /** A session was stopped: until when to wait for the memory. */
  #recoverUntil: number | null = null;
  #measuredAt = -Infinity;

  constructor(ports: MemoryWatchPorts, marks: MemoryMarks) {
    this.#ports = ports;
    this.#marks = marks;
    this.#stages = new MemoryStages(marks);
  }

  get state(): MemoryWatchState {
    return this.#state;
  }

  /** Start looking, when it does not already. Called whenever an agent starts. */
  wake(): void {
    if (this.#closed || this.#timer !== undefined || this.#looking) return;
    this.#timer = setTimeout(() => void this.#run(), this.#close ? FAST_MS : SLOW_MS);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async #run(): Promise<void> {
    this.#timer = undefined;
    this.#looking = true;
    try {
      await this.look();
    } catch (error) {
      this.#ports.log?.(error instanceof Error ? error.message : String(error));
    }
    this.#looking = false;
    // While memory is short the notice has to go away again, whether an agent is left or not.
    if (this.#ports.groups().length > 0 || this.#state.stage > STAGE.fine) this.wake();
  }

  /** One look, and what follows from it. A test calls it directly. */
  async look(): Promise<void> {
    const reading = this.#ports.read();
    if (!reading) return;
    const now = this.#now();
    const stage = this.#stages.look(reading, now);
    this.#close = stage > STAGE.fine || reading.available < this.#marks.tight * CLOSE_FACTOR;
    if (this.#recoverUntil !== null) {
      if (reading.available < this.#marks.veryTight && now < this.#recoverUntil) return;
      this.#recoverUntil = null;
      this.#stages.startOver();
      return;
    }
    if (stage === STAGE.fine) return this.#show(MEMORY_FINE);
    if (stage === STAGE.tight) return this.#show({ ...this.#state, stage, elsewhere: false });
    await this.#makeRoom(reading, stage);
  }

  async #makeRoom(reading: MemoryReading, stage: Stage): Promise<void> {
    // Held, but not so right now: on its way out of the stage, so nothing more is ended.
    if (stageOf(reading, this.#marks) < STAGE.veryTight) return this.#show({ ...this.#state, stage });
    if (stage < STAGE.emergency && this.#now() - this.#measuredAt < MEASURE_EVERY_MS)
      return this.#show({ ...this.#state, stage });
    this.#measuredAt = this.#now();
    const measured = [...(await this.#ports.measure(this.#ports.groups()))].sort(
      ([, a], [, b]) => groupBytes(b) - groupBytes(a),
    );
    const sizes = measured.map(([, memory]) => memory);
    if (!agentsAreTheCause(sizes, reading, this.#marks))
      return this.#show({ ...this.#state, stage, elsewhere: true });
    const ended = await this.#ports.endIdle();
    this.#show({ stage, idleEnded: this.#state.idleEnded + ended, elsewhere: false });
    if (ended > 0) {
      this.#ports.log?.(`memory is very low: ended ${ended} idle agent(s)`);
      this.#settledAt = this.#now() + IDLE_SETTLE_MS;
      return;
    }
    if (stage < STAGE.emergency || this.#now() < this.#settledAt) return;
    // The stage is held for a while after it ends; a session is stopped only while it is one.
    if (stageOf(reading, this.#marks) < STAGE.emergency) return;
    const [largest] = measured;
    if (!largest) return;
    const [group, memory] = largest;
    const bytes = groupBytes(memory);
    if (this.#ports.mayStop && !this.#ports.mayStop()) return;
    this.#recoverUntil = this.#now() + RECOVER_MS;
    this.#ports.log?.(`memory ran out: stopping ${group.name}, the largest`);
    await group.stopForMemory(bytes);
  }

  #show(next: MemoryWatchState): void {
    const { stage, idleEnded, elsewhere } = this.#state;
    if (stage === next.stage && idleEnded === next.idleEnded && elsewhere === next.elsewhere) return;
    this.#state = next;
    this.#ports.onState?.(next);
  }

  #now(): number {
    return this.#ports.now?.() ?? Date.now();
  }
}
