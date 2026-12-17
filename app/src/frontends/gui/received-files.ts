/**
 * "Received Files" (ADR 0036 §3): what paired devices sent to this one, newest first. Each file is
 * listed with sender, size and age, and nothing happens to it until the person clicks: *Open* goes
 * through `Gtk.FileLauncher` (the portal inside a Flatpak), *Save as…* moves it out of the inbox,
 * *Attach* hands it to the open session's entry (never sends), *Delete* removes it after a question.
 *
 * The inbox itself (`FileInbox`) is the authority; this dialog only reads its list and calls it.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { FileInbox, ReceivedFile } from '../../core/file-inbox.ts';

export interface ReceivedFilesOptions {
  readonly inbox: FileInbox;
  /** Hand a file to the open session's entry; `null` when no session is open to take it. */
  readonly attach: ((file: ReceivedFile) => void) | null;
}

/** When a file arrived, as the row says it: "today 14:02" style, from the locale. */
function arrived(at: string): string {
  const date = GLib.DateTime.new_from_iso8601(at, null);
  return date ? (date.to_local()?.format('%x %X') ?? at) : at;
}

function iconButton(icon: string, label: string, onClick: () => void): Gtk.Button {
  const button = new Gtk.Button({
    iconName: icon,
    tooltipText: label,
    valign: Gtk.Align.CENTER,
    cssClasses: ['flat'],
  });
  button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  button.connect('clicked', onClick);
  return button;
}

/** Show the received files over `parent`. */
export function showReceivedFiles(parent: Gtk.Widget, options: ReceivedFilesOptions): Adw.Dialog {
  const dialog = new Adw.Dialog({ title: _('Received Files'), contentWidth: 520, contentHeight: 480 });
  const toasts = new Adw.ToastOverlay();
  const view = new Adw.ToolbarView();
  view.add_top_bar(new Adw.HeaderBar());
  toasts.set_child(view);
  dialog.set_child(toasts);

  const say = (text: string): void => toasts.add_toast(new Adw.Toast({ title: text }));
  const fail = (what: string, error: unknown): void =>
    say(
      fmt(_('{what} failed: {reason}'), {
        what,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );

  const draw = (): void => {
    let files: ReceivedFile[] = [];
    try {
      files = options.inbox.list();
    } catch (error) {
      fail(_('Reading the inbox'), error);
    }
    if (files.length === 0) {
      view.set_content(
        new Adw.StatusPage({
          iconName: 'folder-download-symbolic',
          title: _('No Received Files'),
          description: _(
            'Files a paired device sends to this one show up here. They are deleted after 7 days.',
          ),
        }),
      );
      return;
    }
    const group = new Adw.PreferencesGroup({
      description: _('Nothing here opens by itself. Files are deleted after 7 days.'),
    });
    for (const file of files) group.add(row(file));
    const page = new Adw.PreferencesPage();
    page.add(group);
    view.set_content(page);
  };

  const row = (file: ReceivedFile): Adw.ActionRow => {
    const row = new Adw.ActionRow({
      title: file.name,
      titleSelectable: true,
      useMarkup: false,
      subtitle: fmt(_('From {device} · {size} · {when}'), {
        device: file.from,
        size: GLib.format_size(file.size),
        when: arrived(file.at),
      }),
    });
    row.add_suffix(
      iconButton('document-open-symbolic', _('Open'), () => {
        const launcher = new Gtk.FileLauncher({ file: Gio.File.new_for_path(file.path) });
        launcher.launch(dialog.get_root() as Gtk.Window | null, null, (_l, result) => {
          try {
            launcher.launch_finish(result);
          } catch (error) {
            // Dismissing the app chooser is not a failure worth a toast.
            if (!(error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED)))
              fail(_('Opening'), error);
          }
        });
      }),
    );
    row.add_suffix(
      iconButton('document-save-as-symbolic', _('Save As…'), () => {
        const chooser = new Gtk.FileDialog({ title: _('Save As…'), initialName: file.name });
        chooser.save(dialog.get_root() as Gtk.Window | null, null, (_c, result) => {
          let target: Gio.File | null = null;
          try {
            target = chooser.save_finish(result);
          } catch {
            return;
          }
          const path = target?.get_path();
          if (!path) return;
          try {
            options.inbox.saveAs(file.device, file.id, path);
            say(fmt(_('Saved as {name}'), { name: GLib.path_get_basename(path) }));
          } catch (error) {
            fail(_('Saving'), error);
          }
          draw();
        });
      }),
    );
    const attach = options.attach;
    const attachButton = iconButton('mail-attachment-symbolic', _('Attach to Open Session'), () => {
      if (!attach) return;
      attach(file);
      dialog.close();
    });
    attachButton.sensitive = attach !== null;
    if (!attach) attachButton.tooltipText = _('Open a session first');
    row.add_suffix(attachButton);
    row.add_suffix(
      iconButton('user-trash-symbolic', _('Delete'), () => {
        const ask = new Adw.AlertDialog({
          heading: _('Delete File?'),
          body: fmt(_('“{name}” from {device} is deleted from this device.'), {
            name: file.name,
            device: file.from,
          }),
        });
        ask.add_response('cancel', _('Cancel'));
        ask.add_response('delete', _('Delete'));
        ask.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        // Both ends of a destructive question default to keeping the file.
        ask.set_default_response('cancel');
        ask.set_close_response('cancel');
        ask.connect('response', (_a: Adw.AlertDialog, response: string) => {
          if (response !== 'delete') return;
          try {
            options.inbox.remove(file.device, file.id);
          } catch (error) {
            fail(_('Deleting'), error);
          }
          draw();
        });
        ask.present(dialog);
      }),
    );
    return row;
  };

  draw();
  dialog.present(parent);
  return dialog;
}
