/**
 * A message as text to select from with a finger: "Select text" in the menu of a transcript row.
 *
 * **Why not in the transcript.** Each paragraph there is a `Gtk.Label` of its own, and a label has no
 * handles for a finger: a selection could be started but neither end moved, and none reached past its
 * paragraph. `Gtk.TextView` has both handles, so the whole message goes into one. Copy is a button below it, not
 * GTK's bubble, which hides the handles (`touch-select.ts`).
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { _ } from '@lotsman/core';

import { releaseSoon } from './release.ts';
import { selectWordsByTouch } from './touch-select.ts';

/** Tall enough for a phone's sheet to use its whole height; a wide window gives what it has. */
const SHEET_HEIGHT_PX = 720;
const SHEET_WIDTH_PX = 560;

/** Show `text`; `near` is the paragraph the person pressed, brought into view when it is in there. */
export function openSelectText(parent: Gtk.Widget, text: string, near: string): Adw.Dialog {
  const view = new Gtk.TextView({
    editable: false,
    cursorVisible: false,
    wrapMode: Gtk.WrapMode.WORD_CHAR,
    topMargin: 12,
    bottomMargin: 24,
    leftMargin: 18,
    rightMargin: 18,
  });
  const { buffer } = view;
  buffer.set_text(text, -1);
  view.update_property([Gtk.AccessibleProperty.LABEL], [_('Message text')]);

  const bubbles = selectWordsByTouch(view);

  const everything = new Gtk.Button({ label: _('Select All'), cssClasses: ['flat'] });
  everything.connect('clicked', () => buffer.select_range(buffer.get_start_iter(), buffer.get_end_iter()));
  const copy = new Gtk.Button({ label: _('Copy'), sensitive: false, cssClasses: ['suggested-action'] });
  copy.connect('clicked', () => {
    const [selected, from, to] = buffer.get_selection_bounds();
    if (!selected) return;
    view.get_clipboard().set(buffer.get_text(from, to, false));
    copy.label = _('Copied');
    copy.announce(_('Copied'), Gtk.AccessibleAnnouncementPriority.MEDIUM);
  });
  const follow = (): void => {
    copy.sensitive = buffer.hasSelection;
    copy.label = _('Copy');
  };
  buffer.connect('notify::has-selection', follow);
  buffer.connect('mark-set', follow);
  // Neither takes the focus: GTK hides the handles of a text that lost it.
  for (const button of [everything, copy]) button.focusOnClick = false;
  const bar = new Gtk.CenterBox({
    startWidget: everything,
    endWidget: copy,
    marginTop: 6,
    marginBottom: 6,
    marginStart: 12,
    marginEnd: 12,
  });

  const header = new Adw.HeaderBar({
    titleWidget: new Adw.WindowTitle({
      title: _('Select text'),
      subtitle: _('Hold a word, then drag the handles'),
    }),
  });
  const page = new Adw.ToolbarView({
    content: new Gtk.ScrolledWindow({
      child: view,
      hscrollbarPolicy: Gtk.PolicyType.NEVER,
      vexpand: true,
    }),
  });
  page.add_top_bar(header);
  page.add_bottom_bar(bar);
  const dialog = new Adw.Dialog({
    title: _('Select text'),
    contentWidth: SHEET_WIDTH_PX,
    contentHeight: SHEET_HEIGHT_PX,
    child: page,
  });
  // Holds the list of the view's children, which nobody else does.
  dialog.connect('closed', () => {
    void bubbles;
    releaseSoon(dialog);
  });
  dialog.present(parent);

  const at = near === '' ? -1 : text.indexOf(near);
  if (at > 0) {
    // Offsets count characters, not UTF-16 units.
    buffer.place_cursor(buffer.get_iter_at_offset(Array.from(text.slice(0, at)).length));
    // Not before the sheet has its size: until then the lines are not broken, and a scroll goes nowhere.
    view.add_tick_callback(() => {
      if (view.get_height() === 0) return GLib.SOURCE_CONTINUE;
      view.scroll_to_mark(buffer.get_insert(), 0, true, 0, 0.3);
      return GLib.SOURCE_REMOVE;
    });
  }
  return dialog;
}
