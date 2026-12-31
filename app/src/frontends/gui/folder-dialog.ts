/**
 * *Change Folder…* (ADR 0068): the folders of chats before, and any other one. Where the chat cannot move, the same
 * dialog says why instead: a menu entry that is only grey does not.
 */

import { _ } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import Gtk from '@girs/gtk-4.0';

import { displayCwd, folderName } from '@lotsman/core';

const FOLDER_ICON = 'folder-open-symbolic';

/** Ask for a folder (a portal inside a Flatpak). `chosen` is not called when the person closes the dialog. */
export function pickFolder(
  parent: Gtk.Widget,
  title: string,
  start: string | null,
  chosen: (path: string) => void,
): void {
  const dialog = new Gtk.FileDialog({
    title,
    ...(start === null ? {} : { initialFolder: Gio.File.new_for_path(start) }),
  });
  const root = parent.get_root();
  dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
    let path: string | null = null;
    try {
      path = dialog.select_folder_finish(result)?.get_path() ?? null;
    } catch {
      return;
    }
    if (path !== null) chosen(path);
  });
}

export interface FolderDialogOptions {
  /** Where the chat runs. */
  readonly now: string;
  readonly home: string | null;
  readonly folders: readonly string[];
  /** Why it cannot move, `null` when it can. */
  readonly fixed: string | null;
  readonly onFolder: (path: string) => void;
}

const icon = (iconName: string): Gtk.Image =>
  new Gtk.Image({ iconName, accessibleRole: Gtk.AccessibleRole.PRESENTATION });

export function showFolderDialog(parent: Gtk.Widget, options: FolderDialogOptions): Adw.Dialog {
  const { now, home, folders, fixed, onFolder } = options;
  const dialog = new Adw.Dialog({ title: _('Change Folder'), contentWidth: 440 });
  const page = new Adw.PreferencesPage();
  const rowOf = (path: string): Adw.ActionRow => {
    const shown = displayCwd(path, home);
    const row = new Adw.ActionRow({
      title: folderName(shown),
      subtitle: shown,
      useMarkup: false,
      titleLines: 1,
      subtitleLines: 2,
    });
    row.add_prefix(icon(FOLDER_ICON));
    return row;
  };

  const here = new Adw.PreferencesGroup({
    title: _('Now'),
    description:
      fixed ??
      _(
        'The conversation stays. In the new folder the agent reads the rules there, and it is told of the change.',
      ),
  });
  here.add(rowOf(now));
  page.add(here);
  if (fixed === null) {
    const others = new Adw.PreferencesGroup({ title: _('Go On In') });
    const go = (path: string): void => {
      dialog.close();
      onFolder(path);
    };
    for (const path of folders) {
      const row = rowOf(path);
      row.activatable = true;
      row.add_suffix(icon('go-next-symbolic'));
      row.connect('activated', () => go(path));
      others.add(row);
    }
    const other = new Adw.ButtonRow({ title: _('Other Folder…') });
    other.connect('activated', () => pickFolder(dialog, _('Choose the folder for this chat'), now, go));
    others.add(other);
    page.add(others);
  }
  const view = new Adw.ToolbarView({ content: page });
  view.add_top_bar(new Adw.HeaderBar());
  dialog.child = view;
  dialog.present(parent);
  return dialog;
}
