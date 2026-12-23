/**
 * What an agent is told when Lotsman goes on with its interrupted session (ADR 0045). It stands in the
 * transcript as the person's message, so it is translated.
 */

import { _, _n, fmt } from '../i18n.ts';
import type { EndedBy, Work } from './interrupted.ts';

export interface Relative {
  readonly id: string;
  readonly title: string;
}

export interface ContinuationFacts {
  readonly version: string;
  readonly ended: EndedBy;
  readonly work: readonly Work[];
  /** What it had asked the person when Lotsman ended, in one line. */
  readonly asked?: string | null;
  /** The session that started this one, when it is continued as well. */
  readonly parent?: Relative | null;
  /** Its sub-sessions that are continued as well. */
  readonly children?: readonly Relative[];
}

const list = (sessions: readonly Relative[]): string =>
  sessions.map(({ id, title }) => `- "${title.replaceAll('\n', ' ')}" (${id})`).join('\n');

export function continuationText(facts: ContinuationFacts): string {
  const { version, ended, work } = facts;
  const what =
    ended === 'restart'
      ? _('Lotsman was restarted (version {version}); if you asked for that, it is done.')
      : _('Lotsman was started again after it ended while you were working (version {version}).');
  const cut = work.includes('turn')
    ? _('Your last turn did not finish.')
    : _('Your turn had ended, but background work you were waiting for did not finish.');
  const lines = [
    `${fmt(what, { version })} ${cut} ${_(
      'Commands, background scripts and watchers you had started are gone. Check the current state before you repeat anything, then continue where you left off.',
    )}`,
  ];
  if (facts.asked)
    lines.push(
      fmt(
        _(
          'You were waiting for an answer from the person: "{question}". Because Lotsman ended, the question was not answered. That is not a yes. If you still need the answer, ask again.',
        ),
        { question: facts.asked },
      ),
    );
  const children = facts.children ?? [];
  if (children.length > 0)
    lines.push(
      `${_n(
        'This sub-session of yours is being continued by Lotsman too. Do not start its work again; you are told when it ends:',
        'These sub-sessions of yours are being continued by Lotsman too. Do not start their work again; you are told when each one ends:',
        children.length,
      )}\n${list(children)}`,
    );
  if (facts.parent)
    lines.push(
      fmt(
        _(
          'The session that started you, "{title}", is being continued too and knows that you are. Finish your own part only.',
        ),
        { title: facts.parent.title.replaceAll('\n', ' ') },
      ),
    );
  return lines.join('\n\n');
}

/** Parent and children of `id` among the sessions that are continued together. */
export function relativesOf(
  id: string,
  records: readonly { readonly id: string; readonly parent?: string; readonly title: string }[],
  continued: ReadonlySet<string>,
): { readonly parent: Relative | null; readonly children: readonly Relative[] } {
  const own = records.find((record) => record.id === id);
  const parent = own?.parent === undefined ? undefined : records.find((record) => record.id === own.parent);
  return {
    parent: parent && continued.has(parent.id) ? { id: parent.id, title: parent.title } : null,
    children: records
      .filter((record) => record.parent === id && record.id !== id && continued.has(record.id))
      .map((record) => ({ id: record.id, title: record.title })),
  };
}

/**
 * `draft` without `messages`: both came from the same queue, and what is delivered as another session's
 * message must not stand in the person's entry as well.
 */
export function withoutMessages(draft: string, messages: string): string {
  if (messages === '') return draft;
  const at = draft.indexOf(messages);
  if (at === -1) return draft;
  return [draft.slice(0, at), draft.slice(at + messages.length)]
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join('\n\n');
}
