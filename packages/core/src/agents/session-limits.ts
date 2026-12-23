/**
 * How much of the device one session, and all sessions together, may use (ADR 0047). Pure: the caller reads
 * the device's memory, a test names it.
 *
 * The numbers are chosen so that a runaway is stopped before the desktop suffers and a normal build is not:
 * a quarter of the memory per session, and a share left over that no number of sessions can take.
 */

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Left for the desktop: this share of the memory, at least `MIN_RESERVE`, never more than half of it. */
const RESERVE_SHARE = 0.2;
const MIN_RESERVE = 2 * GIB;

/** One session: this share, at least `MIN_SESSION` (a phone's build), never more than most of the total. */
const SESSION_SHARE = 0.25;
const MIN_SESSION = 3 * GIB;
const SESSION_OF_ALL = 0.75;

/**
 * Where the kernel starts to slow a session down. Close under the maximum on purpose: the brake grows with
 * the square of the distance over the mark. Measured with one process growing under a 400 MB limit: 1.6 s
 * from the start to the end at 97 %, 11.6 s at 95 %; at 90 % of 200 MB it never got there in 45 s, and a
 * session that hangs for minutes is worse than one that ends with a reason.
 */
const HIGH_SHARE = 0.97;

/** Swap on top. Small, because zram swap is memory too; not zero, so an idle agent can be paged out. */
const SWAP_SHARE = 0.125;

/** Threads count as well. A browser, a test run and a build fit; a fork loop does not. */
const SESSION_TASKS = 2048;
const ALL_TASKS = 8192;

export interface GroupLimit {
  readonly memoryMax: number;
  readonly swapMax: number;
  readonly tasksMax: number;
}

export interface SessionLimits {
  readonly session: GroupLimit & { readonly memoryHigh: number };
  /** No high mark here: it would slow every session for what one of them does (measured). */
  readonly all: GroupLimit;
}

const wholeMib = (bytes: number): number => Math.floor(bytes / MIB) * MIB;

/** The limits for a device with `totalBytes` of memory. */
export function sessionLimits(totalBytes: number): SessionLimits {
  const reserve = Math.min(Math.max(totalBytes * RESERVE_SHARE, MIN_RESERVE), totalBytes / 2);
  const all = wholeMib(totalBytes - reserve);
  const session = wholeMib(Math.min(Math.max(totalBytes * SESSION_SHARE, MIN_SESSION), all * SESSION_OF_ALL));
  return {
    session: {
      memoryHigh: wholeMib(session * HIGH_SHARE),
      memoryMax: session,
      swapMax: wholeMib(session * SWAP_SHARE),
      tasksMax: SESSION_TASKS,
    },
    all: { memoryMax: all, swapMax: wholeMib(all * SWAP_SHARE), tasksMax: ALL_TASKS },
  };
}

/** `MemTotal` from `/proc/meminfo`, in bytes, or `null` when the text has none. */
export function memTotalFrom(meminfo: string): number | null {
  const match = /^MemTotal:\s+(\d+)\s*kB/m.exec(meminfo);
  return match ? Number(match[1]) * 1024 : null;
}

/** "15.7 GB", "14 GB" or "300 MB", the way a device's memory is usually named. */
export function memoryText(bytes: number): string {
  if (bytes < GIB) return `${Math.max(1, Math.round(bytes / MIB))} MB`;
  return `${(bytes / GIB).toFixed(1).replace(/\.0$/, '')} GB`;
}
