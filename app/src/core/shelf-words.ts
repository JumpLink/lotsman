/** What the window says about archiving and deleting (ADR 0055), so the tests read it without a display. */

import { atStakeText, savedSummary, type DeleteAnswer, type DeleteOutcome } from '@lotsman/core';

import { _, _n, fmt } from '../i18n.ts';

/** After an archive: what went, and what stayed because it works or waits. `null`: nothing to say. */
export function archivedText(done: number, busy: number): string | null {
  const went =
    done === 0
      ? ''
      : done === 1
        ? _('Session archived')
        : fmt(_n('{count} session archived', '{count} sessions archived', done), { count: done });
  if (busy === 0) return went || null;
  const stayed =
    busy === 1
      ? _('A session that works or waits for you stays')
      : fmt(
          _n(
            '{count} session that works or waits for you stays',
            '{count} sessions that work or wait for you stay',
            busy,
          ),
          { count: busy },
        );
  return went ? `${went}. ${stayed}` : stayed;
}

export function unarchivedText(done: number): string {
  return done === 1
    ? _('Session is back in the list')
    : fmt(_n('{count} session is back in the list', '{count} sessions are back in the list', done), {
        count: done,
      });
}

/** The first time chats went into the archive by themselves (ADR 0067). */
export function agedText(count: number): { readonly title: string; readonly body: string } {
  return {
    title: fmt(_n('{count} chat archived', '{count} chats archived', count), { count }),
    body: _(
      'You had not touched them for a while, so Lotsman put them away. Nothing is deleted: you find them under “Archived”. From now on this happens without a message.',
    ),
  };
}

export interface DeleteQuestion {
  readonly heading: string;
  readonly body: string;
  /** The check that takes the sessions it started along; `null` when it started none. */
  readonly below: string | null;
}

/** The question before a delete: what goes, and what does not. */
export function deleteQuestion(subject: {
  readonly label: string;
  /** How many sessions it started. */
  readonly below: number;
  /** It works or waits for the person now. */
  readonly works: boolean;
  /** Where else a copy of it is deleted, from before it moved. */
  readonly alsoOn: readonly string[];
  /** Devices that hold a copy and cannot be asked. */
  readonly unreachable: readonly string[];
}): DeleteQuestion {
  const lines = [
    fmt(_('“{name}” is deleted for good, with everything Lotsman keeps of it.'), { name: subject.label }),
    ...(subject.works ? [_('It works right now, and is stopped.')] : []),
    ...(subject.alsoOn.length > 0
      ? [
          fmt(_('It moved between devices. Its copy on {devices} goes too.'), {
            devices: subject.alsoOn.join(', '),
          }),
        ]
      : []),
    ...(subject.unreachable.length > 0
      ? [
          fmt(_('{devices} cannot be reached or does not allow it: the copy there stays.'), {
            devices: subject.unreachable.join(', '),
          }),
        ]
      : []),
  ];
  return {
    heading: _('Delete Session?'),
    body: lines.join('\n\n'),
    below:
      subject.below === 0
        ? null
        : fmt(
            _n(
              'Also delete the session it started',
              'Also delete the {count} sessions it started',
              subject.below,
            ),
            { count: subject.below },
          ),
  };
}

/** What becomes of the agents' own copies, one sentence per kind of answer. */
export function agentCopyText(answers: readonly DeleteAnswer[]): string {
  const agents = (which: boolean | null): string =>
    [...new Set(answers.filter((one) => one.agentDeletes === which).map((one) => one.agent))].join(', ');
  const [yes, no, unknown] = [agents(true), agents(false), agents(null)];
  return [
    ...(yes ? [fmt(_('The agent ({agent}) deletes its own copy too.'), { agent: yes })] : []),
    ...(no
      ? [
          fmt(_('The agent ({agent}) cannot delete its own copy, so it keeps the conversation.'), {
            agent: no,
          }),
        ]
      : []),
    ...(unknown
      ? [fmt(_('The agent ({agent}) could not be asked, so its own copy may stay.'), { agent: unknown })]
      : []),
  ].join(' ');
}

/** What becomes of the files in their folders: they stay, but for the worktrees Lotsman made (ADR 0060). */
export function folderText(answers: readonly DeleteAnswer[]): string {
  const all = answers.flatMap(({ folder }) => (folder ? [folder] : []));
  const [stays, goes] = [
    all.find(({ what }) => what === 'stays'),
    all.filter(({ what }) => what !== 'stays'),
  ];
  const sum = (of: 'commits' | 'files'): number => goes.reduce((n, one) => n + one[of], 0);
  if (all.length === 0) return _('Files its agent wrote in the folder stay.');
  return [
    ...(goes.length === 1 ? [atStakeText(goes[0]!)] : []),
    ...(goes.length > 1
      ? [
          fmt(_('{count} working folders go too. {what} exist only there.'), {
            count: String(goes.length),
            what: savedSummary({ commits: sum('commits'), files: sum('files') }),
          }),
        ]
      : []),
    ...(stays ? [atStakeText(stays)] : []),
    ...(goes.length > 0 && all.length < answers.length ? [_('Files in other folders stay.')] : []),
  ].join(' ');
}

/** What did not go although the session did; `null` when all of it went. */
export function deleteLeftovers(
  outcome: Pick<DeleteOutcome, 'kept' | 'left'>,
  failed: readonly { readonly device: string; readonly why: string }[],
): string | null {
  const lines = [
    ...failed.map(({ device, why }) =>
      device === ''
        ? fmt(_('It could not be deleted: {reason}'), { reason: why })
        : fmt(_('It is still on {device}: {reason}'), { device, reason: why }),
    ),
    ...outcome.kept.map(({ agent, why }) =>
      fmt(_('The agent ({agent}) still has its own copy: {reason}'), { agent, reason: why }),
    ),
    ...(outcome.left.length > 0
      ? [fmt(_('These files may still name it: {files}'), { files: outcome.left.join(', ') })]
      : []),
  ];
  return lines.length === 0 ? null : [...new Set(lines)].join('\n\n');
}
