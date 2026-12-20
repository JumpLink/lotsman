/**
 * The three questions a take-over asks the person on the taking device (ADR 0040): whether to accept
 * what the old agent reported, whether a folder this device never worked in may be used, and which
 * folder to use when the old one is not here.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _, fmt } from '../../i18n.ts';

const ACCEPT = 'accept';
const DECLINE = 'decline';

/** Ask in a dialog; resolves with the response id, `fallback` when it is closed some other way. */
function ask(
  parent: Gtk.Widget,
  dialog: Adw.AlertDialog,
  responses: readonly [string, string][],
  fallback: string,
  suggested?: string,
): Promise<string> {
  return new Promise((resolve) => {
    for (const [id, label] of responses) dialog.add_response(id, label);
    if (suggested) dialog.set_response_appearance(suggested, Adw.ResponseAppearance.SUGGESTED);
    dialog.set_close_response(fallback);
    dialog.set_default_response(fallback);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => resolve(response));
    dialog.present(parent);
  });
}

/**
 * The card of the hand-over round: what the old agent reported (or that no round ran), to accept or to
 * decline. The report is the other agent's own words, shown as text and nothing else.
 */
export async function askTakeOver(
  parent: Gtk.Widget,
  from: string,
  report: string | null,
): Promise<'accept' | 'decline'> {
  const text = report?.trim();
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('Continue the session from {device} here?'), { device: from }),
    body:
      text === undefined || text === ''
        ? _('No hand-over was asked for. What the other device did not save will not be here.')
        : text,
  });
  dialog.set_body_use_markup(false);
  const answer = await ask(
    parent,
    dialog,
    [
      [DECLINE, _('Not now')],
      [ACCEPT, _('Continue here')],
    ],
    DECLINE,
    ACCEPT,
  );
  return answer === ACCEPT ? 'accept' : 'decline';
}

/** A folder this device has not worked in is named by the other device: the person says yes or no. */
export async function askFolderAllowed(parent: Gtk.Widget, folder: string): Promise<boolean> {
  const dialog = new Adw.AlertDialog({
    heading: _('Let the agent work in this folder?'),
    body: fmt(
      _('The other device wants the agent to work in {folder}. Nothing on this device has worked there yet.'),
      { folder },
    ),
  });
  dialog.set_body_use_markup(false);
  const answer = await ask(
    parent,
    dialog,
    [
      [DECLINE, _('Cancel')],
      [ACCEPT, _('Allow')],
    ],
    DECLINE,
  );
  return answer === ACCEPT;
}

/** The old folder is not on this device: pick another one (`Gtk.FileDialog`, a portal inside a Flatpak). */
export function chooseLocalFolder(parent: Gtk.Widget, missing: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = new Gtk.FileDialog({
      title: fmt(_('Choose the folder for {folder}'), { folder: missing }),
    });
    const root = parent.get_root();
    dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      try {
        resolve(dialog.select_folder_finish(result)?.get_path() ?? null);
      } catch {
        resolve(null);
      }
    });
  });
}
