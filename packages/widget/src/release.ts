/**
 * Lets go of widgets that will not be shown again.
 *
 * **In GJS, taking a widget out of the window does not free it.** GTK holds every child natively, and as long as it
 * does, GJS keeps the child's JS object and the handlers connected to it. A handler is a closure, and nearly all of
 * them reach what they belong to: `button.connect('clicked', () => this.#send())` keeps the chat the button is in,
 * and the chat keeps the button. The collector sees only its own half of that circle. Until this file every chat a
 * person had opened stayed in memory with its transcript, 5 to 13 MB each, until Lotsman was closed.
 *
 * `run_dispose` breaks it from GTK's side: a widget lets go of its children and forgets its handlers. Then nothing
 * but JS holds the objects, and the next collection takes them.
 *
 * **It also frees the memory now and not then.** The collector counts its own heap and knows nothing of the GTK
 * memory behind a widget, so it comes late: rows of the session list that were built again piled up to more than a
 * gigabyte in between, and malloc keeps for the process what it once had.
 */

import GLib from '@girs/glib-2.0';
import type GObject from '@girs/gobject-2.0';
import type Gtk from '@girs/gtk-4.0';

/**
 * Priel's scroll view (0.0.2) reads its scrolled window's adjustments again when it is disposed a second time, as it
 * is when it is freed, and they are gone by then: the process crashes. It is emptied instead.
 */
const DISPOSED_ONCE = 'PrielScrollView';

const typeNameOf = (widget: Gtk.Widget): string | null =>
  (widget.constructor as unknown as { readonly $gtype?: GObject.GType }).$gtype?.name ?? null;

function collect(widget: Gtk.Widget, into: Gtk.Widget[]): Gtk.Widget[] {
  into.push(widget);
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) collect(child, into);
  return into;
}

/**
 * Take `root` and everything in it apart, for good. It must be out of the window already, and nothing may use one of
 * these widgets afterwards: GJS says so on stderr (`has been already disposed`) and does nothing.
 *
 * What a widget holds that is no widget and has handlers of its own (an `Adw.Breakpoint`, an action) is let go by whoever
 * connected them, on the widget's `destroy`, which is emitted here.
 */
export function releaseWidgets(root: Gtk.Widget): void {
  // All of them first: a widget that was disposed no longer knows its children.
  const widgets = collect(root, []);
  for (const widget of widgets) {
    const controllers = widget.observe_controllers();
    for (let index = controllers.get_n_items() - 1; index >= 0; index--)
      controllers.get_item(index)?.run_dispose();
  }
  // Parents before children, and a child only once its parent let go of it. The inner parts of some of GTK's own
  // widgets stay with theirs to the end: they have no handlers of ours, and disposing of them crashes the process.
  for (const widget of widgets) {
    if (widget.get_parent() !== null) continue;
    const type = typeNameOf(widget);
    // A scrolled window asks its scrollbars once more when it is freed; there is nothing of ours in one.
    if (type === 'GtkScrollbar') continue;
    // A popover does not let go of its child when it is disposed, only when it is told to.
    if (type === DISPOSED_ONCE || type === 'GtkPopover')
      (widget as Gtk.Widget & { child: Gtk.Widget | null }).child = null;
    if (type !== DISPOSED_ONCE) widget.run_dispose();
  }
}

/** How long one go of `releaseSoon` may keep the main loop: a third of a frame. */
const RELEASE_MS = 5;
const dropped: Gtk.Widget[] = [];
let releasing = false;

/**
 * `releaseWidgets`, but after what runs now, and a few at a time: for a widget that leaves one that stays. What takes
 * it out is often its own handler, a click on the row or a swipe over it, and that has to come back to it first.
 */
export function releaseSoon(widget: Gtk.Widget): void {
  dropped.push(widget);
  if (releasing) return;
  releasing = true;
  // Default priority: an idle one waits for as long as something is drawn, and a stream always draws.
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
    const until = GLib.get_monotonic_time() + RELEASE_MS * 1000;
    while (dropped.length > 0 && GLib.get_monotonic_time() < until) {
      const next = dropped.shift()!;
      // Back in a window after all: whoever put it there keeps it.
      if (next.get_parent() === null) releaseWidgets(next);
    }
    releasing = dropped.length > 0;
    return releasing;
  });
}
