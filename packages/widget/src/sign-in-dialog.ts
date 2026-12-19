/**
 * The wait dialog while an agent's own login runs in the person's browser (ADR 0031).
 *
 * The dialog shows only Lotsman's own words. The login process has no stdio here (`runSignIn`), so
 * nothing the agent prints, and no credential, can reach this widget. Cancel ends the process.
 */

import Adw from '@girs/adw-1';
import type Gtk from '@girs/gtk-4.0';

import { _, fmt, installCommandFor, runSignIn, signInCommandFor, type AgentCommand } from '@lotsman/core';
import type { SignInResult, SignInRun } from '@lotsman/core';

export interface SignInDialogHooks {
  /** The login exited 0: restart the agent so it reads the new login. Resolves `false` if a turn is running. */
  readonly onSignedIn: () => Promise<boolean>;
  /** A short line for the composer, once the dialog is gone. */
  readonly onHint: (line: string) => void;
  /** Injected for tests and the headless hook. */
  readonly run?: (command: AgentCommand) => SignInRun;
}

/** The sentence for an outcome that is not a success. Fixed words, no agent text. */
export function signInFailureBody(result: SignInResult, agent: AgentCommand): string {
  if (result.kind === 'missing') {
    const install = installCommandFor(agent.id);
    return install
      ? fmt(_('{program} was not found. Install it with `{install}`, then try again.'), {
          program: result.program,
          install,
        })
      : fmt(_('{program} was not found. Install it, then try again.'), { program: result.program });
  }
  if (result.kind === 'failed') {
    return fmt(_('The sign-in ended with exit code {code}. Nothing was changed. Try again.'), {
      code: result.code,
    });
  }
  return '';
}

export class SignInDialog {
  #dialog: Adw.AlertDialog | null = null;
  #run: SignInRun | null = null;

  get open(): boolean {
    return this.#dialog !== null;
  }

  show(parent: Gtk.Widget, agent: AgentCommand, hooks: SignInDialogHooks): void {
    this.cancel();
    const command = signInCommandFor(agent);
    if (command === null) return;
    const dialog = new Adw.AlertDialog({
      heading: _('Finish signing in'),
      body: fmt(_('{title} opens its own sign-in page in your browser. Come back here when you are done.'), {
        title: agent.title,
      }),
    });
    // Added, never passed as `cssClasses`: that property replaces the list, and libadwaita's own `alert`
    // class (all of its alert-dialog padding and spacing) would go with it (app/tests/probes/alert-dialog-style.ts).
    dialog.add_css_class('lotsman-sign-in-dialog');
    dialog.add_response('cancel', _('Cancel'));
    dialog.set_close_response('cancel');
    dialog.connect('response', () => this.cancel());
    this.#dialog = dialog;
    const run = (hooks.run ?? runSignIn)(command);
    this.#run = run;
    dialog.present(parent);
    void run.done.then(async (result) => {
      if (this.#run !== run) return;
      this.#run = null;
      this.#close();
      if (result.kind === 'cancelled') return;
      if (result.kind === 'signed-in') {
        const restarted = await hooks.onSignedIn();
        hooks.onHint(
          restarted
            ? _('Signed in. The agent was restarted.')
            : _('Signed in. Send again once the turn ends.'),
        );
        return;
      }
      const failed = new Adw.AlertDialog({
        heading: _('Sign-in did not finish'),
        body: signInFailureBody(result, agent),
      });
      failed.add_response('close', _('Close'));
      this.#dialog = failed;
      failed.connect('closed', () => {
        if (this.#dialog === failed) this.#dialog = null;
      });
      failed.present(parent);
    });
  }

  /** Cancel a running login and close the dialog. */
  cancel(): void {
    const run = this.#run;
    this.#run = null;
    run?.cancel();
    this.#close();
  }

  #close(): void {
    const dialog = this.#dialog;
    this.#dialog = null;
    dialog?.force_close();
  }
}
