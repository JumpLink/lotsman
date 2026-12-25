/**
 * Whether the processor is overloaded (ADR 0063). Pure: the caller reads `/proc`, a test names the numbers.
 *
 * **Pressure decides, and the processors must be busy as well.** Pressure is the time in which a task was ready
 * and had no processor. A scope held to a quota waits for its own limit, and the kernel counts that for the whole
 * device: 16 loops held to 2 of 20 threads gave 63 % while half of the device was idle (measured).
 */

/** Percent of the last minute, and of the last five, in which some work waited for a processor. */
export interface ProcessorPressure {
  readonly avg60: number;
  readonly avg300: number;
}

/** `null` where the text is none of `/proc/pressure/cpu`: a kernel without PSI, or another system. */
export function processorPressureFrom(text: string): ProcessorPressure | null {
  const some = /^some avg10=[\d.]+ avg60=([\d.]+) avg300=([\d.]+)/m.exec(text);
  return some ? { avg60: Number(some[1]), avg300: Number(some[2]) } : null;
}

/** The time all processors together were at work, and all the time there was, since the device started. */
export interface ProcessorTime {
  readonly busy: number;
  readonly total: number;
}

/** From the first line of `/proc/stat`. Waiting for a disk is not work. Guest time is in user time already. */
export function processorTimeFrom(stat: string): ProcessorTime | null {
  const fields = /^cpu\s+([\d ]+)$/m.exec(stat)?.[1]?.trim().split(/\s+/).map(Number);
  if (!fields || fields.length < 5) return null;
  const total = fields.slice(0, 8).reduce((sum, value) => sum + value, 0);
  return { busy: total - fields[3]! - fields[4]!, total };
}

/** Percent of the time between two readings, or `null` when none has passed. */
export function busyShare(before: ProcessorTime, after: ProcessorTime): number | null {
  const total = after.total - before.total;
  return total > 0 ? (100 * (after.busy - before.busy)) / total : null;
}

const ENTER = { avg60: 40, avg300: 30, busy: 90 } as const;
const LEAVE = { avg60: 20, busy: 75 } as const;
/** Eased in this many looks in a row before it is over. */
const LEAVE_LOOKS = 3;

/** Work has waited for minutes. Whether the device is really full takes a look at the processors too. */
export const waitsForMinutes = ({ avg60, avg300 }: ProcessorPressure): boolean =>
  avg60 >= ENTER.avg60 && avg300 >= ENTER.avg300;

/** One look, without memory of the ones before: for a process that looks only once. */
export const overloadedNow = (pressure: ProcessorPressure, busy: number | null): boolean =>
  waitsForMinutes(pressure) && busy !== null && busy >= ENTER.busy;

/** The same over time: entered at one mark, left at a lower one. */
export class ProcessorLoad {
  #overloaded = false;
  #eased = 0;

  get overloaded(): boolean {
    return this.#overloaded;
  }

  /** `busy` is `null` while it is not known yet; then nothing begins and nothing ends for it. */
  look(pressure: ProcessorPressure, busy: number | null): boolean {
    if (!this.#overloaded) {
      this.#overloaded = overloadedNow(pressure, busy);
      this.#eased = 0;
      return this.#overloaded;
    }
    const eased = pressure.avg60 < LEAVE.avg60 || (busy !== null && busy < LEAVE.busy);
    this.#eased = eased ? this.#eased + 1 : 0;
    if (this.#eased >= LEAVE_LOOKS) this.#overloaded = false;
    return this.#overloaded;
  }
}
