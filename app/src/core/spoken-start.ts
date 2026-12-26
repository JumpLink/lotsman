/**
 * A proposed start, said aloud in a conversation (ADR 0061, points 3.3 and 3.4), and whether a "ja" may start it.
 *
 * **What the voice cannot say in full needs a tap**, as for a permission question: the title, the folder, the agent and
 * the model. And always by tap: Auto and bypass modes, a mode nobody knows, MCP servers the asking session does not
 * have, a folder the person has not worked in yet, and a working folder of its own, which changes the repository.
 *
 * **The first message is not said.** What it leads to is asked about in the new session, which runs in Manual; the card
 * shows it.
 *
 * Pure: the window knows the folders, the labels and the modes.
 */

import { fmt, nameSession, sayableTitle, type NewSessionSpec, type SpokenQuestion } from '@lotsman/core';

import { _ } from '../i18n.ts';
import { insideRoots, isBypassMode } from './session-desk.ts';

export interface StartFacts {
  /** The agent as the person knows it. */
  readonly agent: string;
  /** The model as the agent names it; `null` when the start names none, `undefined` when nobody knows it. */
  readonly model: string | null | undefined;
  /** The mode the agent itself starts in; `null`: not known, which is not "safe" (`startAsksPerson`). */
  readonly agentMode: string | null;
  /** The servers the asking session does not have itself. */
  readonly asksFor: readonly string[];
  /** Whether the person has worked in the folder before (`knownFolder`). */
  readonly known: boolean;
  /** The other sessions: a title or a folder that sounds like another one is not said. */
  readonly others: readonly { readonly id: string; readonly title: string; readonly cwd: string }[];
}

/** A folder inside the person's roots, or one in which a session of their own has run. */
export function knownFolder(
  cwd: string,
  roots: readonly string[],
  sessions: readonly { readonly cwd: string; readonly parent?: string }[],
): boolean {
  const plain = (path: string): string => path.replace(/\/+$/, '');
  return (
    insideRoots(cwd, roots) ||
    sessions.some((session) => session.parent === undefined && plain(session.cwd) === plain(cwd))
  );
}

export function speakStart(spec: NewSessionSpec, facts: StartFacts): SpokenQuestion {
  const byTap: SpokenQuestion = {
    text: `${_('A new session is proposed.')} ${_('That only works with a tap.')}`,
    byVoice: false,
  };
  if (
    spec.mode !== 'manual' ||
    facts.agentMode === null ||
    isBypassMode(facts.agentMode) ||
    facts.asksFor.length > 0 ||
    spec.worktree !== undefined ||
    spec.supervised === true ||
    !facts.known ||
    spec.title === undefined ||
    facts.model === undefined
  )
    return byTap;
  const named = nameSession({ id: '', title: spec.title, cwd: spec.cwd }, facts.others);
  const agent = sayableTitle(facts.agent);
  const model = facts.model === null ? null : sayableTitle(facts.model);
  if (named === null || agent === null || (facts.model !== null && model === null)) return byTap;
  const { title, folder } = named;
  // The title in a sentence of its own: it comes from a model and must not pass for the question.
  const what = fmt(_('A new session is proposed: {title}.'), { title });
  const question =
    model === null
      ? fmt(_('May it start in the folder {folder}, with {agent}?'), { folder, agent })
      : fmt(_('May it start in the folder {folder}, with {agent} and the model {model}?'), {
          folder,
          agent,
          model,
        });
  return { text: `${what} ${question}`, byVoice: true };
}
