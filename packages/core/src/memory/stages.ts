/**
 * How short of memory the device is, in stages (ADR 0050). Pure: the caller reads `/proc`, a test names the
 * numbers and the clock.
 *
 * **Available memory decides, pressure only adds to it.** Pressure is time lost waiting for memory, and one
 * session that is slowed at its own limit (ADR 0047) raises it for the whole device while plenty is free.
 * Free swap is never counted as free memory: with zram it is the same memory, only packed.
 */

import { memTotalFrom } from '../agents/session-limits.ts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Worse is greater, so stages compare as numbers. */
export const STAGE = { fine: 0, tight: 1, veryTight: 2, emergency: 3 } as const;
export type Stage = (typeof STAGE)[keyof typeof STAGE];

export interface MemoryMarks {
  /** Below this much available memory, in bytes, the stage begins. */
  readonly tight: number;
  readonly veryTight: number;
  readonly emergency: number;
  /** The share of the used memory that Lotsman's agents must hold before one is ended for it. */
  readonly share: number;
}

/** The marks for a device with `totalBytes`: a share of it, and never less than a small device needs. */
export function memoryMarks(totalBytes: number): MemoryMarks {
  return {
    tight: Math.max(totalBytes * 0.1, GIB),
    veryTight: Math.max(totalBytes * 0.06, 640 * MIB),
    emergency: Math.max(totalBytes * 0.03, 384 * MIB),
    share: 0.2,
  };
}

export interface MemoryReading {
  readonly total: number;
  readonly available: number;
  /** Percent of the last 10 s in which some, or all, work waited for memory; 0 where the kernel has no PSI. */
  readonly some: number;
  readonly full: number;
}

/** A reading from the texts of `/proc/meminfo` and `/proc/pressure/memory` (`''` without one). */
export function memoryReadingFrom(meminfo: string, pressure: string): MemoryReading | null {
  const total = memTotalFrom(meminfo);
  const available = /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo)?.[1];
  if (total === null || available === undefined) return null;
  const avg10 = (line: string): number =>
    Number(new RegExp(`^${line} avg10=([\\d.]+)`, 'm').exec(pressure)?.[1] ?? 0);
  return { total, available: Number(available) * 1024, some: avg10('some'), full: avg10('full') };
}

/** Work waits noticeably; and nearly everything waits, which a person sees as a desktop that hangs. */
const SOME_HIGH = 10;
const FULL_HIGH = 20;

/** The stage of one reading, without memory of the ones before. */
export function stageOf(reading: MemoryReading, marks: MemoryMarks): Stage {
  const { available, some, full } = reading;
  const waits = some >= SOME_HIGH;
  if (
    available < marks.emergency / 2 ||
    (available < marks.emergency && waits) ||
    (available < marks.veryTight && full >= FULL_HIGH)
  )
    return STAGE.emergency;
  if (available < marks.veryTight || (available < marks.tight && waits)) return STAGE.veryTight;
  if (available < marks.tight || (available < marks.tight * 2 && waits)) return STAGE.tight;
  return STAGE.fine;
}

/** A stage is left only when there is this much more than its mark, for `LEAVE_MS`. */
const LEAVE_FACTOR = 1.5;
const LEAVE_MS = 10_000;

/** How long a stage has to last before it counts: a peak in a build is over by then. */
const ENTER_MS: Readonly<Record<Stage, number>> = { 0: 0, 1: 5000, 2: 10_000, 3: 5000 };
/** With almost nothing left there is no time for that. */
const ENTER_CRITICAL_MS = 2000;

/** The stage that is left behind: like `stageOf`, with the marks raised so it does not flicker. */
function leavingStage(reading: MemoryReading, marks: MemoryMarks): Stage {
  const raised = {
    ...marks,
    tight: marks.tight * LEAVE_FACTOR,
    veryTight: marks.veryTight * LEAVE_FACTOR,
    emergency: marks.emergency * LEAVE_FACTOR,
  };
  const byAmount = ([STAGE.emergency, STAGE.veryTight, STAGE.tight] as const).find((stage) =>
    stage === STAGE.emergency
      ? reading.available < raised.emergency
      : reading.available < (stage === STAGE.veryTight ? raised.veryTight : raised.tight),
  );
  return Math.max(stageOf(reading, marks), byAmount ?? STAGE.fine) as Stage;
}

/** The stage over time: entered after a while, left with a distance. */
export class MemoryStages {
  readonly #marks: MemoryMarks;
  #held: Stage = STAGE.fine;
  /** Since when a reading was at least this stage, without a break. */
  readonly #since = new Map<Stage, number>();
  #criticalSince: number | null = null;
  #easedSince: number | null = null;

  constructor(marks: MemoryMarks) {
    this.#marks = marks;
  }

  get held(): Stage {
    return this.#held;
  }

  look(reading: MemoryReading, now: number): Stage {
    const seen = stageOf(reading, this.#marks);
    for (const stage of [STAGE.tight, STAGE.veryTight, STAGE.emergency]) {
      if (seen < stage) this.#since.delete(stage);
      else if (!this.#since.has(stage)) this.#since.set(stage, now);
      const since = this.#since.get(stage);
      if (since !== undefined && now - since >= ENTER_MS[stage] && stage > this.#held) this.#held = stage;
    }
    const critical = reading.available < this.#marks.emergency / 2;
    this.#criticalSince = critical ? (this.#criticalSince ?? now) : null;
    if (this.#criticalSince !== null && now - this.#criticalSince >= ENTER_CRITICAL_MS)
      this.#held = STAGE.emergency;

    const left = leavingStage(reading, this.#marks);
    if (left >= this.#held) this.#easedSince = null;
    else {
      this.#easedSince ??= now;
      if (now - this.#easedSince >= LEAVE_MS) {
        this.#held = left;
        this.#easedSince = null;
      }
    }
    return this.#held;
  }

  /** Count from zero again: what was measured before a stop says nothing about the time after it. */
  startOver(): void {
    this.#since.clear();
    this.#criticalSince = null;
    this.#held = Math.min(this.#held, STAGE.veryTight) as Stage;
  }
}

/** What one agent's processes hold, in bytes. File cache is left out: the kernel takes that back by itself. */
export interface GroupMemory {
  readonly resident: number;
  readonly swap: number;
}

/** How big a session is, for "which one is the largest" and for what the chat says. */
export const groupBytes = (memory: GroupMemory): number => memory.resident + memory.swap;

/** What ending it gives back. Swapped pages are packed in zram, about 2.5 : 1 (measured), or on a disk. */
const ZRAM_GAIN = 1 / 3;

/**
 * Whether Lotsman's agents are a cause at all. When something else holds the memory, ending a session loses
 * its work and helps nobody.
 */
export function agentsAreTheCause(
  groups: readonly GroupMemory[],
  reading: MemoryReading,
  marks: MemoryMarks,
): boolean {
  const gain = groups.reduce((sum, group) => sum + group.resident + group.swap * ZRAM_GAIN, 0);
  return gain > 0 && gain >= (reading.total - reading.available) * marks.share;
}
