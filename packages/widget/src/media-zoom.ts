/**
 * The arithmetic of the media viewer's zoom (`media-preview.ts`), apart from the widgets so Node and
 * GJS both test it. Sizes are in the same unit throughout (the scroller's logical pixels).
 */

/** The largest zoom, as a multiple of "the whole picture fits the view". */
export const ZOOM_MAX = 8;
/** One step of a button, a key or a Ctrl+scroll notch. */
export const ZOOM_STEP = 1.25;
/** Where a double tap goes from fit, and comes back from. */
export const ZOOM_DOUBLE_TAP = 2.5;
/** Closer to 1 than this is 1: a pinch that ends at 1.03 should not leave a scrollbar a pixel wide. */
const ZOOM_SNAP = 1.05;

/** `zoom` inside 1…`ZOOM_MAX`, snapped to 1 near it; anything not a number is 1. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom < ZOOM_SNAP) return 1;
  return Math.min(zoom, ZOOM_MAX);
}

/** The scale at which a `width`×`height` picture fits a `boxWidth`×`boxHeight` box, ratio kept. */
export function fitScale(width: number, height: number, boxWidth: number, boxHeight: number): number {
  if (width <= 0 || height <= 0 || boxWidth <= 0 || boxHeight <= 0) return 1;
  return Math.min(boxWidth / width, boxHeight / height);
}

/**
 * The scroll offset that keeps the picture's point under `focus` (a position in the view) under it
 * when the picture grows from `before` to `after` along one axis. A picture smaller than the view is
 * centred in it, so its offset in the view is part of the sum. `before` of 0 (nothing drawn yet) keeps
 * the centre.
 */
export function focusedScroll(
  scroll: number,
  focus: number,
  view: number,
  before: number,
  after: number,
): number {
  const limit = Math.max(0, after - view);
  if (limit === 0) return 0;
  const fraction =
    before > 0 ? Math.min(1, Math.max(0, (scroll + focus - Math.max(0, (view - before) / 2)) / before)) : 0.5;
  const at = before > 0 ? fraction * after - focus : (after - view) / 2;
  return Math.min(limit, Math.max(0, at));
}
