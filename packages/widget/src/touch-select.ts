/**
 * Selecting words with a finger in a text nobody can type in.
 *
 * GTK does not finish this on its own. A finger that is held or tapped twice selects at most until it is let go:
 * `gtk_text_view_drag_gesture_end` takes a finger that did not move for a tap and drops the selection, and
 * without a selection a text that is not editable has no handles. (An entry seems to work because its cursor has
 * a handle, and a second tap lands on that.) The bubble with Copy is no help either: GTK hides both handles as
 * long as it is open. So the word is selected here, the finger is kept from GTK, and the bubble stays shut.
 */
import type Gio from '@girs/gio-2.0';
import Gtk from '@girs/gtk-4.0';

import { BUBBLE_CLASS } from './touch-bubble.ts';

/** The word at `at`, or the one before it when `at` is between two; null in a text without words. */
export function wordAt(at: Gtk.TextIter): [start: Gtk.TextIter, end: Gtk.TextIter] | null {
  const start = at.copy();
  if (!start.starts_word() && !start.backward_word_start()) {
    // Nothing before it: the first word of the text.
    if (!start.forward_word_end() || !start.backward_word_start()) return null;
  }
  const end = start.copy();
  end.forward_word_end();
  return start.equal(end) ? null : [start, end];
}

/** Hold a word, or tap it twice, to select it in `view`. Hold what this returns as long as the view. */
export function selectWordsByTouch(view: Gtk.TextView): Gio.ListModel {
  const { buffer } = view;
  const take = (gesture: Gtk.Gesture, x: number, y: number): void => {
    const [, at] = view.get_iter_at_location(
      ...view.window_to_buffer_coords(Gtk.TextWindowType.WIDGET, Math.round(x), Math.round(y)),
    );
    const word = wordAt(at);
    if (!word) return;
    // GTK's own gestures end here, before they would clear what is selected now.
    gesture.set_state(Gtk.EventSequenceState.CLAIMED);
    // The cursor is GTK's handle for the start, so it goes first.
    buffer.select_range(...word);
  };
  const { CAPTURE } = Gtk.PropagationPhase;
  const hold = new Gtk.GestureLongPress({ touchOnly: true, propagationPhase: CAPTURE });
  hold.connect('pressed', (_gesture, x, y) => take(hold, x, y));
  view.add_controller(hold);
  const twice = new Gtk.GestureClick({ touchOnly: true, propagationPhase: CAPTURE });
  twice.connect('pressed', (_gesture, presses, x, y) => {
    if (presses === 2) take(twice, x, y);
  });
  view.add_controller(twice);

  const children = view.observe_children();
  const met = new WeakSet<Gtk.Popover>();
  // The interface has the signal; its type has not.
  (children as Gio.ListStore).connect('items-changed', () => {
    for (let at = 0; at < children.get_n_items(); at++) {
      const child = children.get_item(at);
      if (!(child instanceof Gtk.Popover) || met.has(child)) continue;
      met.add(child);
      // GTK brings the handles back when the bubble goes.
      child.connect('notify::visible', () => {
        if (child.visible && child.has_css_class(BUBBLE_CLASS)) child.visible = false;
      });
    }
  });
  return children;
}
