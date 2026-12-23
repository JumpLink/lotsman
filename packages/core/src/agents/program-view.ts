/** What a person reads about their agents' versions and updates (ADR 0054). Pure; the surfaces only draw it. */

import { dayAndMonth } from '../day.ts';
import { _, fmt } from '../i18n.ts';
import { agentLabel } from './new-chat.ts';
import type { KnownProgram } from './program-install.ts';
import type { ProgramState, UpdatePlan } from './program-update.ts';
import type { BackResult, UpdateResult } from './update-run.ts';

/** How the last update of one program went. Versions and a time, nothing else, so it may be kept. */
export interface UpdateRecord {
  /** ISO. */
  readonly at: string;
  readonly outcome: 'updated' | 'unchanged' | 'broken' | 'failed' | 'reverted';
  readonly from: string;
  /** The version afterwards; `null` when it did not say one. */
  readonly to: string | null;
}

/** `null` for a run the person stopped: nothing happened that they do not know. */
export function updateRecord(result: UpdateResult, at: string): UpdateRecord | null {
  const { from } = result;
  switch (result.kind) {
    case 'updated':
      return { at, outcome: 'updated', from, to: result.to };
    case 'broken':
      return { at, outcome: 'broken', from, to: result.to };
    case 'unchanged':
      return { at, outcome: 'unchanged', from, to: from };
    case 'failed':
    case 'no-program':
      return { at, outcome: 'failed', from, to: from };
    case 'cancelled':
      return null;
  }
}

export function programLabel(known: KnownProgram): string {
  const agent = agentLabel(known.agentId);
  return known.part === 'agent' ? agent : fmt(_('{agent} adapter'), { agent });
}

/** Who installed it, and who updates it where Lotsman does not. */
export function ownerLine(state: ProgramState): string {
  const { owner, manager } = state.install;
  switch (owner) {
    case 'own':
      return _('Installed with its own installer');
    case 'npm':
      return _('Installed with npm');
    case 'pnpm':
      return _('Installed with pnpm');
    case 'volta':
      return _('Installed with Volta');
    case 'bundled':
      return _('Comes with Lotsman and is updated with it');
    case 'system':
      return _('Installed for the whole computer. Your software manager or administrator updates it');
    case 'other':
      return fmt(_('Installed with {manager}. Update it there'), { manager: manager ?? '' });
    case 'unknown':
      return _('Lotsman cannot tell how it was installed. Update it the way you installed it');
  }
}

function versionLine(state: ProgramState): string {
  const { version, latest, plan } = state;
  if (version === null) return _('Version unknown');
  if (plan) return fmt(_('{installed} → {latest}'), { installed: plan.from, latest: plan.to });
  return latest === null ? version : fmt(_('{version}, up to date'), { version });
}

export function recordLine(record: UpdateRecord): string {
  const values = { day: dayAndMonth(new Date(record.at)), from: record.from, to: record.to ?? '?' };
  switch (record.outcome) {
    case 'updated':
      return fmt(_('Updated from {from} to {to} on {day}'), values);
    case 'unchanged':
      return fmt(_('Update on {day} left it at {from}'), values);
    case 'broken':
      return fmt(_('Update on {day}: the new version did not work'), values);
    case 'failed':
      return fmt(_('Update on {day} did not finish'), values);
    case 'reverted':
      return fmt(_('Went back from {from} to {to} on {day}'), values);
  }
}

export interface ProgramRowView {
  readonly title: string;
  /** One fact per line. */
  readonly subtitle: string;
  /** `null`: nothing to press. */
  readonly button: string | null;
}

export function programRowView(state: ProgramState, last: UpdateRecord | null): ProgramRowView {
  const { known } = state;
  const lines = [versionLine(state), ownerLine(state)];
  if (state.updatesItself) lines.push(_('Updates itself, unless you turned that off'));
  if (last) lines.push(recordLine(last));
  return {
    title: known.part === 'agent' ? agentLabel(known.agentId) : _('Adapter'),
    subtitle: lines.join('\n'),
    button: state.plan ? _('Update…') : null,
  };
}

/** Under an agent's name on the page, or `null` when there is nothing particular to say. */
export function agentUpdateNote(states: readonly ProgramState[], agentId: string): string | null {
  if (agentId !== 'claude') return null;
  const adapter = states.find((state) => state.known.key === 'claude:adapter');
  if (!adapter) return null;
  return adapter.carries === null
    ? _(
        'Chats in Lotsman run the Claude Code inside the adapter. Updating Claude Code itself changes only ' +
          'your terminal.',
      )
    : fmt(
        _(
          'Chats in Lotsman run Claude Code {version}, which comes inside the adapter. Updating Claude Code ' +
            'itself changes only your terminal.',
        ),
        { version: adapter.carries },
      );
}

/** The new chat card's row: which program, both versions. */
export function updateOfferView(state: ProgramState): ProgramRowView {
  return { title: programLabel(state.known), subtitle: versionLine(state), button: _('Update…') };
}

export interface UpdateQuestionView {
  readonly heading: string;
  readonly body: string;
  readonly command: string;
  readonly cancel: string;
  readonly install: string;
}

/** The question before anything runs, with the exact command a yes starts. */
export function updateQuestionView(state: ProgramState, plan: UpdatePlan): UpdateQuestionView {
  const program = programLabel(state.known);
  const effect =
    state.known.key === 'claude'
      ? _('This changes Claude Code in your terminal. Chats in Lotsman run the copy inside the adapter.')
      : _('Chats that are open keep the version they started with until their agent restarts.');
  return {
    heading: fmt(_('Update {program}?'), { program }),
    body: `${fmt(_('Installed is {installed}, available is {latest}.'), {
      installed: plan.from,
      latest: plan.to,
    })} ${effect}\n\n${_('Lotsman runs this command and then checks that the new version works:')}`,
    command: plan.command.display,
    cancel: _('Cancel'),
    install: _('Update'),
  };
}

export interface UpdateOutcomeView {
  readonly heading: string;
  readonly body: string;
  /** To copy and run by hand, or `null`. */
  readonly command: string | null;
  /** The label of the way back, only where the new version does not work and the old one can return. */
  readonly back: string | null;
}

export function updateOutcomeView(
  result: Exclude<UpdateResult, { kind: 'cancelled' }>,
  state: ProgramState,
  plan: UpdatePlan,
): UpdateOutcomeView {
  const program = programLabel(state.known);
  const command = plan.command.display;
  switch (result.kind) {
    case 'updated':
      return {
        heading: fmt(_('{program} updated'), { program }),
        body: state.known.inChats
          ? fmt(_('Version {version} is installed and answers. New chats use it.'), { version: result.to })
          : fmt(_('Version {version} is installed and starts. Your terminal uses it.'), {
              version: result.to,
            }),
        command: null,
        back: null,
      };
    case 'unchanged':
      return {
        heading: fmt(_('{program} was not updated'), { program }),
        body: fmt(
          _(
            'The updater finished without an error, but version {version} is still the one that starts. It ' +
              'may follow another release channel, or have updated another copy. Lotsman starts {path}.',
          ),
          { version: result.from, path: state.path },
        ),
        command: null,
        back: null,
      };
    case 'broken':
      return {
        heading: fmt(_('{program} does not work after the update'), { program }),
        body: [
          result.to === null
            ? _('The new version does not start.')
            : fmt(_('Version {version} is installed, but it does not answer: {reason}'), {
                version: result.to,
                reason: result.reason,
              }),
          plan.back === null
            ? fmt(_('Its installer has no way back to version {version}.'), { version: plan.from })
            : fmt(_('You can go back to version {version}.'), { version: plan.from }),
          // Its own paragraph: the reason is the agent's, and may end without a full stop.
        ].join('\n\n'),
        command: null,
        back: plan.back === null ? null : fmt(_('Go back to {version}'), { version: plan.from }),
      };
    case 'no-program':
      return {
        heading: fmt(_('{program} was not found'), { program: result.program }),
        body: _('Lotsman could not start the updater. You can run this command in a terminal yourself:'),
        command,
        back: null,
      };
    case 'failed':
      return {
        heading: _('The update did not finish'),
        body: fmt(
          _('Version {version} is still installed. You can run this command in a terminal to see why:'),
          { version: result.from },
        ),
        command,
        back: null,
      };
  }
}

export function backOutcomeView(
  result: BackResult,
  state: ProgramState,
  plan: UpdatePlan,
): UpdateOutcomeView {
  const program = programLabel(state.known);
  return result.ok
    ? {
        heading: fmt(_('{program} is back at {version}'), { program, version: plan.from }),
        body: _('The earlier version is installed and works.'),
        command: null,
        back: null,
      }
    : {
        heading: fmt(_('{program} could not go back'), { program }),
        body: _('You can run this command in a terminal yourself:'),
        command: plan.back?.display ?? null,
        back: null,
      };
}
