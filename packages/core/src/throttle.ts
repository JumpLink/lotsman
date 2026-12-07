/**
 * Run a redraw at most once per interval, however often it is asked for.
 *
 * **Why — the streaming bubble.** An answer arrives as many small chunks, and each one used to rebuild
 * the bubble it extends: a new `Gtk.Label` with the whole answer re-parsed and re-laid-out by Pango. At
 * several chunks a second, and two chats streaming, that is the main loop's time spent on frames
 * nobody can tell apart, while the person scrolls. Coalescing to one rebuild per interval keeps the
 * text live (20 updates a second at the default) and leaves the frames in between to scrolling.
 *
 * Trailing, not leading: the first request arms the timer and the run sees every request made until it
 * fires, so the last chunk of a burst is never left undrawn. `flush()` runs a pending request now, for a
 * caller that is about to read or replace what the run would draw.
 */

/** Arms `run` once after `delayMs`; returns what cancels it. */
export type ThrottleSchedule = (run: () => void, delayMs: number) => () => void;

/** How long a streamed bubble may lag its newest chunk. 50 ms is below what reads as a stutter in text. */
export const REDRAW_INTERVAL_MS = 50;

export interface Throttle {
  /** Ask for a run; it happens within the interval, once for any number of requests. */
  request(): void;
  /** Run now if a run is pending; nothing otherwise. */
  flush(): void;
  /** Drop a pending run without running it. */
  cancel(): void;
  readonly pending: boolean;
}

export function createThrottle(
  run: () => void,
  schedule: ThrottleSchedule,
  delayMs: number = REDRAW_INTERVAL_MS,
): Throttle {
  let disarm: (() => void) | null = null;
  const fire = (): void => {
    disarm = null;
    run();
  };
  return {
    request() {
      if (disarm === null) disarm = schedule(fire, delayMs);
    },
    flush() {
      if (disarm === null) return;
      disarm();
      fire();
    },
    cancel() {
      disarm?.();
      disarm = null;
    },
    get pending() {
      return disarm !== null;
    },
  };
}
