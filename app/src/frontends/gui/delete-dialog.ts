/**
 * "Delete Session?" (ADR 0055): what goes, whether the agent's own copy goes with it, and the sessions it
 * started as a choice. The agent has to be started to be asked, so the dialog opens at once and *Delete*
 * waits for the answer: nobody confirms what is not said yet. Cancel is the default and the close response.
 */

import { _ } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { DeleteQuestion } from '../../core/shelf-words.ts';
import { CSS } from './css.ts';

const CANCEL = 'cancel';
const DELETE = 'delete';

export interface DeleteDialogOptions {
  readonly question: DeleteQuestion;
  /** What becomes of the agents' copies, without and with the sessions it started. Never rejects. */
  readonly copies: (all: boolean) => Promise<string>;
  /** The person said yes; `all`: with the sessions it started. */
  readonly onDelete: (all: boolean) => void;
}

export function showDeleteDialog(parent: Gtk.Widget, options: DeleteDialogOptions): Adw.AlertDialog {
  const { question } = options;
  const dialog = new Adw.AlertDialog({ heading: question.heading, body: question.body });
  const spinner = new Adw.Spinner({ valign: Gtk.Align.START });
  const copies = new Gtk.Label({ wrap: true, justify: Gtk.Justification.CENTER, useMarkup: false });
  const line = new Gtk.Box({ spacing: 10, halign: Gtk.Align.CENTER });
  line.append(spinner);
  line.append(copies);
  const extra = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 18 });
  extra.append(line);
  const check =
    question.below === null
      ? null
      : new Gtk.CheckButton({
          child: new Gtk.Label({ label: question.below, wrap: true, xalign: 0, useMarkup: false }),
        });
  if (check) extra.append(check);
  dialog.extraChild = extra;

  dialog.add_response(CANCEL, _('Cancel'));
  dialog.add_response(DELETE, _('Delete'));
  dialog.set_response_appearance(DELETE, Adw.ResponseAppearance.DESTRUCTIVE);
  dialog.set_default_response(CANCEL);
  dialog.set_close_response(CANCEL);

  let asked = 0;
  const ask = (): void => {
    const turn = ++asked;
    dialog.set_response_enabled(DELETE, false);
    spinner.visible = true;
    copies.label = _('Asking the agent about its own copy…');
    copies.add_css_class(CSS.dim);
    void options.copies(check?.active === true).then((text) => {
      if (turn !== asked) return;
      spinner.visible = false;
      copies.label = text;
      copies.remove_css_class(CSS.dim);
      line.visible = text !== '';
      dialog.set_response_enabled(DELETE, true);
    });
  };
  check?.connect('toggled', ask);
  ask();
  dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
    asked++;
    if (response === DELETE) options.onDelete(check?.active === true);
  });
  dialog.present(parent);
  return dialog;
}

/** Something of a deleted session stayed: what, and why. */
export function showDeleteLeftovers(parent: Gtk.Widget, body: string): Adw.AlertDialog {
  const dialog = new Adw.AlertDialog({ heading: _('Not everything was deleted'), body });
  dialog.add_response(CANCEL, _('Close'));
  dialog.set_default_response(CANCEL);
  dialog.set_close_response(CANCEL);
  dialog.present(parent);
  return dialog;
}
