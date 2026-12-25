/**
 * The processor watcher (ADR 0063): looks seldom, and says when the device is overloaded and who uses it. **It ends
 * nothing.** Its ports read; no `gi://` and no wording here.
 */

import {
  busyShare,
  ProcessorLoad,
  waitsForMinutes,
  type ProcessorPressure,
  type ProcessorTime,
} from './load.ts';
import type { ProcessorUser } from './use.ts';

export interface ProcessorState {
  readonly overloaded: boolean;
  /** When that was noticed (ms), `null` while it is fine. */
  readonly since: number | null;
  /** What uses the most; empty until it was measured, or where nothing can tell. */
  readonly users: readonly ProcessorUser[];
}

export const PROCESSOR_FINE: ProcessorState = { overloaded: false, since: null, users: [] };

export interface ProcessorWatchPorts {
  pressure(): ProcessorPressure | null;
  /** A larger read than the pressure, so only asked for while that is high. */
  time(): ProcessorTime | null;
  users(): Promise<readonly ProcessorUser[]>;
  /** Whether an agent runs. Without one nothing is read. */
  active(): boolean;
  onState?(state: ProcessorState): void;
  log?(line: string): void;
  now?(): number;
}

const SLOW_MS = 60_000;
const FAST_MS = 30_000;
const USERS_EVERY_MS = 2 * 60_000;

export class ProcessorWatch {
  readonly #ports: ProcessorWatchPorts;
  readonly #load = new ProcessorLoad();
  #state = PROCESSOR_FINE;
  #before: ProcessorTime | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #measuring = false;
  #measuredAt = -Infinity;
  #closed = false;

  constructor(ports: ProcessorWatchPorts) {
    this.#ports = ports;
  }

  get state(): ProcessorState {
    return this.#state;
  }

  start(): this {
    this.#next();
    return this;
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
  }

  #next(): void {
    if (this.#closed) return;
    const fast = this.#state.overloaded || this.#before !== null;
    this.#timer = setTimeout(
      () => {
        try {
          this.look();
        } catch (error) {
          this.#ports.log?.(`processor: ${error instanceof Error ? error.message : String(error)}`);
        }
        this.#next();
      },
      fast ? FAST_MS : SLOW_MS,
    );
    (this.#timer as { unref?: () => void }).unref?.();
  }

  /** One look, and what follows from it. A test calls it directly. */
  look(): void {
    // Once overloaded it goes on without an agent too: the notice has to go away again.
    if (!this.#state.overloaded && !this.#ports.active()) {
      this.#before = null;
      return;
    }
    const pressure = this.#ports.pressure();
    if (!pressure) return;
    let busy: number | null = null;
    if (this.#state.overloaded || waitsForMinutes(pressure)) {
      const time = this.#ports.time();
      if (time && this.#before) busy = busyShare(this.#before, time);
      this.#before = time;
    } else this.#before = null;
    if (!this.#load.look(pressure, busy)) {
      if (!this.#state.overloaded) return;
      this.#before = null;
      this.#measuredAt = -Infinity;
      return this.#show(PROCESSOR_FINE);
    }
    if (!this.#state.overloaded) this.#show({ overloaded: true, since: this.#now(), users: [] });
    if (this.#now() - this.#measuredAt >= USERS_EVERY_MS) void this.#measure();
  }

  async #measure(): Promise<void> {
    if (this.#measuring) return;
    this.#measuring = true;
    this.#measuredAt = this.#now();
    const { since } = this.#state;
    try {
      const users = await this.#ports.users();
      // It may be over by now, or be another one.
      if (!this.#closed && this.#state.since === since && since !== null)
        this.#show({ ...this.#state, users });
    } catch (error) {
      this.#ports.log?.(`processor: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.#measuring = false;
    }
  }

  #show(next: ProcessorState): void {
    this.#state = next;
    this.#ports.onState?.(next);
  }

  #now(): number {
    return this.#ports.now?.() ?? Date.now();
  }
}
