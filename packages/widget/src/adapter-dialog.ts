/**
 * Asks before an agent's ACP adapter is installed or updated, runs it, and says how it went (ADR 0038
 * point 2, issue #433).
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
  adapterUpdateOutcomeView,
  adapterUpdateQuestionView,
  runAdapterInstall,
  runAdapterUpdate,
  type AdapterInstallResult,
  type AdapterInstallRun,
  type AdapterOffer,
  type AdapterOutcomeView,
  type AdapterQuestionView,
  type AdapterUpdate,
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
  /** Runs after a successful install, so the host can act on the new adapter before any restart. */
  readonly installed?: () => void;
}

/** One npm run as the dialogs see it: what the wait says, how it starts, and how its end is told. */
interface NpmJob {
  readonly waiting: string;
  readonly command: string;
  readonly start: () => AdapterInstallRun;
  readonly outcome: (result: AdapterInstallResult) => AdapterOutcomeView;
  readonly restart: (() => void) | undefined;
}

export class AdapterDialog {
  #dialog: Adw.AlertDialog | null = null;
  #run: AdapterInstallRun | null = null;

  /** Ask whether to install `offer`'s adapter over `parent`; install only on Install. */
  ask(parent: Gtk.Widget, offer: AdapterOffer, hooks: AdapterDialogHooks = {}): void {
    this.#ask(parent, adapterQuestionView(offer), {
      waiting: _('Installing the adapter…'),
      command: offer.command,
      start: () => (hooks.run ?? runAdapterInstall)(offer.id),
      outcome: (result) => {
        if (result.ok) hooks.installed?.();
        return adapterOutcomeView(result, offer);
      },
      restart: hooks.restart,
    });
  }

  /**
   * Ask whether to update `update`'s adapter to the version shown; update only on Update (issue #433).
   * `updated` runs after a success, so the host can stop offering it. No restart: a new chat spawns the
   * new adapter by itself.
   */
  askUpdate(parent: Gtk.Widget, update: AdapterUpdate, updated?: () => void): void {
    this.#ask(parent, adapterUpdateQuestionView(update), {
      waiting: _('Updating the adapter…'),
      command: update.command,
      start: () => runAdapterUpdate(update),
      outcome: (result) => {
        if (result.ok) updated?.();
        return adapterUpdateOutcomeView(result, update);
      },
      restart: undefined,
    });
  }

  #ask(parent: Gtk.Widget, view: AdapterQuestionView, job: NpmJob): void {
    // A running npm is never ended by a second ask: only its own Cancel stops it.
    if (this.#run !== null) return;
    this.cancel();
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
      if (response === INSTALL) this.#runJob(parent, job);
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

  #runJob(parent: Gtk.Widget, job: NpmJob): void {
    const waiting = new Adw.AlertDialog({ heading: job.waiting, body: job.command });
    waiting.add_css_class('lotsman-adapter-dialog');
    waiting.add_response(CANCEL, _('Cancel'));
    waiting.set_close_response(CANCEL);
    waiting.connect('response', () => {
      if (this.#dialog === waiting) this.cancel();
    });
    this.#dialog = waiting;
    const run = job.start();
    this.#run = run;
    waiting.present(parent);
    void run.done.then((result) => {
      if (this.#run !== run) return;
      this.#run = null;
      this.#dialog = null;
      waiting.force_close();
      if (result === null) return;
      const outcome = job.outcome(result);
      const done = new Adw.AlertDialog({ heading: outcome.heading, body: outcome.body });
      done.add_css_class('lotsman-adapter-dialog');
      if (outcome.command !== null) done.extraChild = commandCard(outcome.command);
      const restart = job.restart !== undefined ? outcome.restart : null;
      if (restart !== null) {
        done.add_response(CLOSE, restart.later);
        done.add_response(RESTART, restart.now);
        done.set_response_appearance(RESTART, Adw.ResponseAppearance.SUGGESTED);
        done.set_default_response(RESTART);
        done.set_close_response(CLOSE);
        done.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
          if (response === RESTART) job.restart?.();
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
