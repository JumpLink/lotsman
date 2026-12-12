/**
 * A scroller for a bounded area: a list in a menu sheet, the open task strip, a dialog's provider list.
 *
 * The transcript has its own seam (`ScrollerFactory` in `transcript-view.ts`) because it follows the
 * end and needs the adjustment. These areas need something else of their scroller: never sideways, and
 * a height between a floor and a cap, so a short list does not stand in an empty box and a long one does
 * not push the composer off a phone screen. A touch host hands over a factory that builds a phone-style
 * scroll view with those bounds; without one, or when the host cannot honour them, it is the
 * `Gtk.ScrolledWindow` it always was.
 */

import Gtk from '@girs/gtk-4.0';

/** What a bounded area asks of its scroller. Horizontal scrolling is always off. */
export interface ScrollAreaOptions {
  /** Grow with the content up to `maxContentHeight`, instead of asking for the floor only. */
  readonly propagateNaturalHeight?: boolean;
  readonly minContentHeight?: number;
  readonly maxContentHeight?: number;
  readonly vexpand?: boolean;
  readonly cssClasses?: readonly string[];
}

/**
 * Builds the scroller around `child`. `null` when the host cannot meet `options`; the area then gets a
 * `Gtk.ScrolledWindow`, so a cap is never silently dropped.
 */
export type ScrollAreaFactory = (child: Gtk.Widget, options: ScrollAreaOptions) => Gtk.Widget | null;

/** The host's scroller when it has one that fits, otherwise a plain scrolled window. */
export function scrollArea(
  factory: ScrollAreaFactory | undefined,
  child: Gtk.Widget,
  options: ScrollAreaOptions,
): Gtk.Widget {
  const hosted = factory?.(child, options);
  if (hosted) return hosted;
  const scroller = new Gtk.ScrolledWindow({
    child,
    hscrollbarPolicy: Gtk.PolicyType.NEVER,
    propagateNaturalHeight: options.propagateNaturalHeight ?? false,
    vexpand: options.vexpand ?? false,
    cssClasses: Array.from(options.cssClasses ?? []),
  });
  // An unset bound stays GTK's default, -1 ("none"); 0 would be a real bound.
  if (options.maxContentHeight !== undefined) scroller.maxContentHeight = options.maxContentHeight;
  if (options.minContentHeight !== undefined) scroller.minContentHeight = options.minContentHeight;
  return scroller;
}
