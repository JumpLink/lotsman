/**
 * Which part of a long transcript has widgets: the window the view builds rows for.
 *
 * **Every built row costs every frame, on screen or not.** Measured on the phone with
 * `app/tests/probes/long-transcript.ts`: with all 5,000 entries of a synthetic transcript built (12,000
 * widgets), one streamed chunk cost a 63 ms frame, a new tool row 58 ms and a keystroke in the composer
 * 25 ms, against 11, 7 and 3 ms at 500 entries — the column's layout and the renderer's walk both grow
 * with the row count, and opening took 0.9 s of JS plus a 4 s first frame. So the view builds the newest
 * `TRANSCRIPT_WINDOW_SIZE` items and adds older ones a page at a time when the reader goes looking.
 *
 * **Nothing is filtered.** Every item stays in the projection and is reachable by scrolling up or with
 * "Show earlier messages"; the window only decides when its widget is built. The transcript is a record.
 *
 * Pure numbers, no `gi://`, so the rules are tested on Node and GJS alike; `transcript-view.ts` applies them.
 */

/** Items built when a conversation opens: several screens on a phone, a few hundred widgets. */
export const TRANSCRIPT_WINDOW_SIZE = 150;
/**
 * Items added per step back into the history. A page of 100 measured about 150 ms of JS plus an 80 ms
 * frame on the phone, a hitch a reader scrolling up feels; half that is still several screens.
 */
export const TRANSCRIPT_PAGE_SIZE = 50;
/**
 * How far the built rows may outgrow the window before a following view drops its oldest ones. A batch
 * rather than one row per append, so a trim is rare during a stream.
 */
export const TRANSCRIPT_TRIM_SLACK = 50;

/** The first item to build when `total` items are opened. */
export function openWindowStart(total: number, size: number = TRANSCRIPT_WINDOW_SIZE): number {
  return Math.max(0, total - size);
}

/** The first item to build after one step back from `first`; `first` itself when nothing is older. */
export function earlierWindowStart(first: number, page: number = TRANSCRIPT_PAGE_SIZE): number {
  return Math.max(0, first - page);
}

/**
 * The first item to keep built after an append, given whether the reader follows the end.
 *
 * **Only a following view is trimmed.** At the end, the scroll position is clamped to the new end when
 * rows above it go away, so nothing on screen moves; a reader who scrolled up would see the text slide
 * under them, so their rows stay until they come back down. The trim goes back to exactly `size`, not to
 * `size + slack`, so the next one is `slack` appends away.
 */
export function trimmedWindowStart(
  first: number,
  total: number,
  following: boolean,
  size: number = TRANSCRIPT_WINDOW_SIZE,
  slack: number = TRANSCRIPT_TRIM_SLACK,
): number {
  if (!following || total - first <= size + slack) return first;
  return Math.max(first, total - size);
}

/**
 * Whether the reader is close enough to the top that the older page should be built now.
 *
 * Within one page height of the top, so the next page is there before the reader reaches the edge. A
 * pane that is not measured yet (`pageSize <= 0`) never asks: a fresh open is at `value = 0` before its
 * scroll to the end lands, and building the history then would defeat the window.
 */
export function wantsEarlier(first: number, value: number, pageSize: number): boolean {
  return first > 0 && pageSize > 0 && value < pageSize;
}

/**
 * The scroll position that keeps the same text on screen after `addedHeight` pixels were put above it.
 * Clamped to what the adjustment can hold, since GTK clamps it anyway and a test should see the same.
 */
export function anchoredValue(value: number, addedHeight: number, upper: number, pageSize: number): number {
  return Math.min(Math.max(0, value + addedHeight), Math.max(0, upper - pageSize));
}
