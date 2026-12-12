/**
 * "Rename…": one `Adw.AlertDialog` with an entry, prefilled with the name the session has now.
 *
 * What the name *means* is `@lotsman/session`'s (`withUserTitle`, `labelOf`, ADR 0019): this file
 * only asks for the text and hands it on. An empty entry is not an error but a request — "give it
 * back the agent's name" — so the body says what that name is before anybody has to find out.
 *
 * Enter confirms (`activatesDefault` on the entry, Rename as the default response); Escape and the
 * Cancel button leave the name as it was.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { defaultLabelOf, labelOf, type SessionRecord } from '@lotsman/session';

const CANCEL = 'cancel';
const RENAME = 'rename';

/** Ask for a new name over `parent`; `onRename` gets the entry's text as typed, empty included. */
export function showRenameDialog(
  parent: Gtk.Widget,
  record: SessionRecord,
  onRename: (title: string) => void,
): Adw.AlertDialog {
  const entry = new Gtk.Entry({
    text: labelOf(record),
    activatesDefault: true,
    hexpand: true,
  });
  entry.update_property([Gtk.AccessibleProperty.LABEL], [_('Session name')]);
  const dialog = new Adw.AlertDialog({
    heading: _('Rename Session'),
    // Plain text: the fallback is the agent's or the person's own words, never markup.
    body: fmt(_('Leave it empty to use “{title}” again.'), { title: defaultLabelOf(record) }),
    extraChild: entry,
  });
  dialog.add_response(CANCEL, _('Cancel'));
  dialog.add_response(RENAME, _('Rename'));
  dialog.set_response_appearance(RENAME, Adw.ResponseAppearance.SUGGESTED);
  // Named, not left to the add order: libadwaita would otherwise default to the first added, Cancel,
  // and Enter in the entry would throw the typed name away.
  dialog.set_default_response(RENAME);
  dialog.set_close_response(CANCEL);
  dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
    if (response === RENAME) onRename(entry.text);
  });
  dialog.present(parent);
  // The whole name selected, so typing replaces it and an arrow key keeps it.
  entry.grab_focus();
  entry.select_region(0, -1);
  return dialog;
}
