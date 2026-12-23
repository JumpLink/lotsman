/**
 * "Start Over…": one `Adw.AlertDialog` that says what happens before it does (ADR 0029).
 *
 * The words are `resetConfirmation`'s (`core/session-reset.ts`), so the tests read them without a
 * display. Cancel is the default and the close response: Enter or Escape on a dialog that ends a
 * conversation's context must not be the way it ends.
 */

import Adw from '@girs/adw-1';
import type Gtk from '@girs/gtk-4.0';

import type { ResetConfirmation } from '../../core/session-reset.ts';
import { _ } from '../../i18n.ts';

const CANCEL = 'cancel';
const RESET = 'reset';

/** Ask over `parent`; `onReset` runs when the person confirms, `onKeep` when they do not. */
export function showResetDialog(
  parent: Gtk.Widget,
  words: ResetConfirmation,
  onReset: () => void,
  onKeep: () => void = () => undefined,
  appearance: Adw.ResponseAppearance = Adw.ResponseAppearance.DESTRUCTIVE,
): Adw.AlertDialog {
  const dialog = new Adw.AlertDialog({ heading: words.heading, body: words.body });
  dialog.add_response(CANCEL, words.cancel);
  dialog.add_response(RESET, words.confirm);
  dialog.set_response_appearance(RESET, appearance);
  dialog.set_default_response(CANCEL);
  dialog.set_close_response(CANCEL);
  dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
    if (response === RESET) onReset();
    else onKeep();
  });
  dialog.present(parent);
  return dialog;
}

/** Say why an agent was not restarted. */
export function showRestartProblem(parent: Gtk.Widget, body: string): Adw.AlertDialog {
  const dialog = new Adw.AlertDialog({ heading: _('The agent was not restarted'), body });
  dialog.add_response(CANCEL, _('Close'));
  dialog.set_default_response(CANCEL);
  dialog.set_close_response(CANCEL);
  dialog.present(parent);
  return dialog;
}
