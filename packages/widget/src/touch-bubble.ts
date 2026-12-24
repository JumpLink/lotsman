/**
 * What a finger opens on the message entry, above the line instead of below it.
 *
 * GTK opens a text view's touch bubble (Paste, Select All) and its menu downwards. The entry sits at the bottom
 * of the window, so on a phone "downwards" is under the on-screen keyboard: only the arrow was to be seen. The
 * compositor does not turn them round, because below the window there is room as far as it knows.
 */
import Gio from '@girs/gio-2.0';
import Gtk from '@girs/gtk-4.0';

/** The class GTK gives the bubble (`gtk_text_view_selection_bubble_popup_show`). */
export const BUBBLE_CLASS = 'touch-selection';

const above = (popover: Gtk.Popover): void => popover.set_position(Gtk.PositionType.TOP);

/**
 * Keep the touch bubble of `entry` above the text. GTK makes a new one each time and has no setting for the
 * side, so it is met when it becomes a child of the entry, before it is shown. Hold what this returns as long
 * as the entry: a list nobody holds says nothing any more.
 */
export function bubbleAbove(entry: Gtk.TextView): Gio.ListModel {
  const children = entry.observe_children();
  const met = new WeakSet<Gtk.Popover>();
  const look = (): void => {
    for (let at = 0; at < children.get_n_items(); at++) {
      const child = children.get_item(at);
      if (!(child instanceof Gtk.Popover) || met.has(child)) continue;
      met.add(child);
      const turn = (): void => {
        if (child.has_css_class(BUBBLE_CLASS)) above(child);
      };
      // The class comes after the parent, and GTK's own side after the class.
      child.connect('notify::css-classes', turn);
      child.connect('notify::position', turn);
      turn();
    }
  };
  // The interface has the signal; its type has not.
  (children as Gio.ListStore).connect('items-changed', look);
  return children;
}

/** Open the entry's menu at its cursor, above it. For a finger; the right button keeps GTK's side. */
export function openMenuAbove(entry: Gtk.TextView): void {
  entry.activate_action('menu.popup', null);
  for (let child = entry.get_first_child(); child; child = child.get_next_sibling())
    if (child instanceof Gtk.PopoverMenu) above(child);
}
