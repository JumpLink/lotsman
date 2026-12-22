/**
 * Asks before an agent's ACP adapter is installed, runs it, and says how it went (ADR 0038 point 2).
 *
 * Three dialogs in a row, one at a time: the question with the exact command, a wait with Cancel while
 * npm runs, and the outcome. Only Lotsman's own words are shown (`adapterQuestionView`,
 * `adapterOutcomeView`); npm runs with no stdio, so nothing it prints reaches this widget.
 *
 * **Nothing runs without the yes.** Cancel is the default and the close response of the question, so
 * Escape, a click outside and Enter all decline.
 */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';

import {
  _,
  adapterOutcomeView,
  adapterQuestionView,
  runAdapterInstall,
  type AdapterInstallRun,
  type AdapterOffer,
} from '@lotsman/core';

const CANCEL = 'cancel';
const INSTALL = 'install';
const CLOSE = 'close';
const RESTART = 'restart';

export interface AdapterDialogHooks {
  /** Injected for tests; the default runs npm through the person's shell. */
  readonly run?: (agentId: string) => AdapterInstallRun;
  /**
   * Restart Lotsman. With it, the outcome of a successful install offers "Restart now" next to "Later";
   * without it (a host that cannot restart itself) the person only gets the Close button.
   */
  readonly restart?: () => void;
}

export class AdapterDialog {
  #dialog: Adw.AlertDialog | null = null;
  #run: AdapterInstallRun | null = null;

  /** Ask whether to install `offer`'s adapter over `parent`; install only on Install. */
  ask(parent: Gtk.Widget, offer: AdapterOffer, hooks: AdapterDialogHooks = {}): void {
    // A running npm is never ended by a second ask: only its own Cancel stops it.
    if (this.#run !== null) return;
    this.cancel();
    const view = adapterQuestionView(offer);
    const dialog = new Adw.AlertDialog({ heading: view.heading, body: view.body });
    // Not `cssClasses`: that would drop libadwaita's `alert` class (see failure-dialog.ts).
    dialog.add_css_class('lotsman-adapter-dialog');
    dialog.extraChild = commandCard(view.command);
    dialog.add_response(CANCEL, view.cancel);
    dialog.add_response(INSTALL, view.install);
    dialog.set_response_appearance(INSTALL, Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response(CANCEL);
    dialog.set_close_response(CANCEL);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      if (this.#dialog !== dialog) return;
      this.#dialog = null;
      if (response === INSTALL) this.#install(parent, offer, hooks);
    });
    this.#dialog = dialog;
    dialog.present(parent);
  }

  /** End a running install and close whatever is open. */
  cancel(): void {
    const run = this.#run;
    this.#run = null;
    run?.cancel();
    const dialog = this.#dialog;
    this.#dialog = null;
    dialog?.force_close();
  }

  #install(parent: Gtk.Widget, offer: AdapterOffer, hooks: AdapterDialogHooks): void {
    const waiting = new Adw.AlertDialog({ heading: _('Installing the adapter…'), body: offer.command });
    waiting.add_css_class('lotsman-adapter-dialog');
    waiting.add_response(CANCEL, _('Cancel'));
    waiting.set_close_response(CANCEL);
    waiting.connect('response', () => {
      if (this.#dialog === waiting) this.cancel();
    });
    this.#dialog = waiting;
    const run = (hooks.run ?? runAdapterInstall)(offer.id);
    this.#run = run;
    waiting.present(parent);
    void run.done.then((result) => {
      if (this.#run !== run) return;
      this.#run = null;
      this.#dialog = null;
      waiting.force_close();
      if (result === null) return;
      const outcome = adapterOutcomeView(result, offer);
      const done = new Adw.AlertDialog({ heading: outcome.heading, body: outcome.body });
      done.add_css_class('lotsman-adapter-dialog');
      if (outcome.command !== null) done.extraChild = commandCard(outcome.command);
      const restart = hooks.restart !== undefined ? outcome.restart : null;
      if (restart !== null) {
        done.add_response(CLOSE, restart.later);
        done.add_response(RESTART, restart.now);
        done.set_response_appearance(RESTART, Adw.ResponseAppearance.SUGGESTED);
        done.set_default_response(RESTART);
        done.set_close_response(CLOSE);
        done.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
          if (response === RESTART) hooks.restart?.();
        });
      } else {
        done.add_response(CLOSE, _('Close'));
      }
      done.connect('closed', () => {
        if (this.#dialog === done) this.#dialog = null;
      });
      this.#dialog = done;
      done.present(parent);
    });
  }
}

/** The command as a card with a copy button, selectable for a partial copy; never markup. */
function commandCard(command: string): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6, cssClasses: ['card'] });
  box.append(
    new Gtk.Label({
      label: command,
      useMarkup: false,
      selectable: true,
      wrap: true,
      xalign: 0,
      hexpand: true,
      marginStart: 12,
      marginTop: 8,
      marginBottom: 8,
      cssClasses: ['monospace'],
    }),
  );
  const copy = new Gtk.Button({
    iconName: 'edit-copy-symbolic',
    tooltipText: _('Copy'),
    valign: Gtk.Align.CENTER,
    marginEnd: 6,
    cssClasses: ['flat'],
  });
  copy.update_property([Gtk.AccessibleProperty.LABEL], [_('Copy')]);
  copy.connect('clicked', () => Gdk.Display.get_default()?.get_clipboard().set(command));
  box.append(copy);
  return box;
}
