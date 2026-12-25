/**
 * Asks before an agent's ACP adapter is installed (ADR 0038 point 2) or an agent or adapter is updated
 * (ADR 0054), runs it, and says how it went.
 *
 * Three dialogs in a row, one at a time: the question with the exact command, a wait with Cancel while
 * it runs, and the outcome. Only Lotsman's own words are shown; the installer runs with no stdio, so
 * nothing it prints reaches this widget.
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
  backOutcomeView,
  fmt,
  programLabel,
  runAdapterInstall,
  updateOutcomeView,
  updateQuestionView,
  updateRecord,
  type AdapterInstallRun,
  type AdapterOffer,
  type AdapterQuestionView,
  type ProgramState,
  type ProgramUpdater,
  type UpdateOutcomeView,
  type UpdatePlan,
  type UpdateRecord,
  type UpdateRun,
} from '@lotsman/core';

const CANCEL = 'cancel';
const INSTALL = 'install';
const CLOSE = 'close';
const ACT = 'act';

export interface AdapterDialogHooks {
  /** Injected for tests; the default runs npm through the person's shell. */
  readonly run?: (agentId: string) => AdapterInstallRun;
  /**
   * Restart Lotsman. With it, the outcome of a successful install offers "Restart now" next to "Later";
   * without it (a host that cannot restart itself) the person only gets the Close button.
   */
  readonly restart?: () => void;
  /** The host uses the new adapter at once, so the outcome asks for no restart. */
  readonly readyAtOnce?: boolean;
  /** Runs after a successful install, so the host can act on the new adapter before any restart. */
  readonly installed?: () => void;
}

export interface UpdateHooks {
  readonly updater: ProgramUpdater;
  /** Every end that changed or tried something, with the record to keep; the host looks at the programs again. */
  readonly finished: (record: UpdateRecord) => void;
}

/** How a run ended: what to say, and what the one button beside Close does. */
interface Ending {
  readonly heading: string;
  readonly body: string;
  readonly command: string | null;
  readonly act: { readonly label: string; readonly close: string; readonly run: () => void } | null;
}

/** One run as the dialogs see it: what the wait says, how it starts, and how its end is told. */
interface Job<T> {
  readonly waiting: string;
  readonly command: string;
  readonly start: () => UpdateRun<T>;
  /** `null`: nothing to tell, the person stopped it. */
  readonly ending: (result: T) => Ending | null;
}

export class AdapterDialog {
  #dialog: Adw.AlertDialog | null = null;
  #run: { cancel(): void } | null = null;

  /** An install or update is running; a second one is not started beside it. */
  get running(): boolean {
    return this.#run !== null;
  }

  /** Ask whether to install `offer`'s adapter over `parent`; install only on Install. */
  ask(parent: Gtk.Widget, offer: AdapterOffer, hooks: AdapterDialogHooks = {}): void {
    this.#ask(parent, adapterQuestionView(offer), {
      waiting: _('Installing the adapter…'),
      command: offer.command,
      start: () => (hooks.run ?? runAdapterInstall)(offer.id),
      ending: (result) => {
        if (result === null) return null;
        if (result.ok) hooks.installed?.();
        const { restart, ...view } = adapterOutcomeView(result, offer, hooks.readyAtOnce);
        const run = hooks.restart;
        return { ...view, act: restart && run ? { label: restart.now, close: restart.later, run } : null };
      },
    });
  }

  /**
   * Ask whether to update `state` to the version shown; run it only on Update (ADR 0054). When the new
   * version does not work, the outcome offers the way back.
   */
  askUpdate(parent: Gtk.Widget, state: ProgramState, hooks: UpdateHooks): void {
    const { plan } = state;
    if (plan === null) return;
    this.#ask(parent, updateQuestionView(state, plan), {
      waiting: fmt(_('Updating {program}…'), { program: programLabel(state.known) }),
      command: plan.command.display,
      start: () => hooks.updater.update(state, plan),
      ending: (result) => {
        const record = updateRecord(result, new Date().toISOString());
        if (record) hooks.finished(record);
        if (result.kind === 'cancelled') return null;
        return this.#updateEnding(updateOutcomeView(result, state, plan), () =>
          this.#goBack(parent, state, plan, hooks, result.kind === 'broken' ? result.to : null),
        );
      },
    });
  }

  #updateEnding(view: UpdateOutcomeView, back: () => void): Ending {
    const { back: label, ...rest } = view;
    return { ...rest, act: label === null ? null : { label, close: _('Close'), run: back } };
  }

  #goBack(
    parent: Gtk.Widget,
    state: ProgramState,
    plan: UpdatePlan,
    hooks: UpdateHooks,
    broken: string | null,
  ): void {
    this.#runJob(parent, {
      waiting: fmt(_('Going back to {version}…'), { version: plan.from }),
      command: plan.back?.display ?? '',
      start: () => hooks.updater.back(state, plan),
      ending: (result) => {
        const at = new Date().toISOString();
        hooks.finished(
          result.ok
            ? { at, outcome: 'reverted', from: broken ?? plan.to, to: plan.from }
            : { at, outcome: 'broken', from: plan.from, to: result.version },
        );
        return this.#updateEnding(backOutcomeView(result, state, plan), () => {});
      },
    });
  }

  #ask<T>(parent: Gtk.Widget, view: AdapterQuestionView, job: Job<T>): void {
    // A running installer is never ended by a second ask: only its own Cancel stops it.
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

  #runJob<T>(parent: Gtk.Widget, job: Job<T>): void {
    const waiting = new Adw.AlertDialog({ heading: job.waiting, body: job.command });
    waiting.add_css_class('lotsman-adapter-dialog');
    waiting.add_response(CANCEL, _('Cancel'));
    waiting.set_close_response(CANCEL);
    this.#dialog = waiting;
    const run = job.start();
    this.#run = run;
    // The run stays the current one until it has ended: what it left behind is looked at then.
    waiting.connect('response', () => {
      if (this.#dialog !== waiting) return;
      this.#dialog = null;
      run.cancel();
    });
    waiting.present(parent);
    void run.done.then((result) => {
      if (this.#run !== run) return;
      this.#run = null;
      if (this.#dialog === waiting) {
        this.#dialog = null;
        waiting.force_close();
      }
      const outcome = job.ending(result);
      if (outcome === null) return;
      const done = new Adw.AlertDialog({ heading: outcome.heading, body: outcome.body });
      done.add_css_class('lotsman-adapter-dialog');
      if (outcome.command !== null) done.extraChild = commandCard(outcome.command);
      const { act } = outcome;
      done.add_response(CLOSE, act?.close ?? _('Close'));
      if (act !== null) {
        done.add_response(ACT, act.label);
        done.set_response_appearance(ACT, Adw.ResponseAppearance.SUGGESTED);
        done.set_default_response(ACT);
        done.set_close_response(CLOSE);
        done.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
          if (response !== ACT) return;
          if (this.#dialog === done) this.#dialog = null;
          act.run();
        });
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
