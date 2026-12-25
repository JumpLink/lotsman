/**
 * A way on for a session whose folder is gone (ADR 0045): which agents can go on in another folder, and what
 * the agent and the person are told once there is a folder again.
 *
 * **The agent is told, always.** It remembers files that are not there any more, and one that is not told
 * writes them anew from memory, in a place that belongs to no branch.
 *
 * Pure: no `gi://`, no file system.
 */

import { homedir } from 'node:os';

import type { FolderNews } from '@lotsman/session';

import { STAND_IN_AGENT_ID } from './agents/dev-agent.ts';
import { displayCwd } from './cwd.ts';
import { _, fmt } from './i18n.ts';

/** A stored session's folder that is not there. */
export interface MissingFolder {
  readonly cwd: string;
  /** Its agent can load the session in another folder. */
  readonly elsewhere: boolean;
}

/**
 * Agents seen to load a session in another folder with its whole history, by what reached the model
 * (`scripts/probes/acp-load-other-folder.mjs`). opencode 2.6.1 and Pi refuse it.
 */
const LOADS_ELSEWHERE: ReadonlySet<string> = new Set(['claude', STAND_IN_AGENT_ID]);

export const loadsElsewhere = (agentId: string): boolean => LOADS_ELSEWHERE.has(agentId);

/** What goes in front of the next message to the agent. English, like every note to an agent. */
export function folderNote(cwd: string, news: FolderNews): string {
  if (news.how === 'own')
    return [
      `[Note from Lotsman, not written by the person] Your working folder, ${cwd}, is a git worktree that Lotsman made for this session alone, on its own branch ${news.branch}.`,
      `The checkout the person works in is ${news.checkout}. Rules and files that lie in the folders above that one are not above this worktree; look there when you need them.`,
      ...(news.setup === undefined ? [] : [news.setup]),
    ].join(' ');
  const what =
    news.how === 'made'
      ? `The working folder of this session, ${cwd}, was gone. The person had it made again, and it is empty.`
      : `The working folder of this session, ${news.from}, is gone. The person moved the session to ${cwd}, which is your working folder now.`;
  return [
    `[Note from Lotsman, not written by the person] ${what}`,
    'The files you had in the old folder are not there, and neither is anything that was not committed.',
    'Look before you write anything: if it was a git worktree, find out in the main repository where that work is now (`git worktree list`, `git branch -a`, `git log`).',
    'Do not write the earlier files again from memory. If you cannot find the work, say so.',
  ].join(' ');
}

/** The one button that always helps; on the card in the chat and on the one about a lost question. */
export const createFolderLabel = (): string => _('Create the Folder and Go On');

/** What the card says before the person decides. */
export function missingFolderBody(missing: MissingFolder, home: string | null = homedir()): string {
  const folder = displayCwd(missing.cwd, home);
  return fmt(
    _(
      '{folder} is no longer there. Lotsman can create it again, but it will be empty: the files that were in it do not come back. The agent is told.',
    ),
    { folder },
  );
}

/** The line in the transcript. */
export function folderLine(
  cwd: string,
  news: Exclude<FolderNews, { how: 'own' }>,
  home: string | null,
): string {
  const folder = displayCwd(cwd, home);
  return news.how === 'made'
    ? fmt(_('The folder {folder} was created again. It is empty.'), { folder })
    : fmt(_('This chat goes on in {folder}. Its earlier folder {from} is gone.'), {
        folder,
        from: displayCwd(news.from, home),
      });
}
