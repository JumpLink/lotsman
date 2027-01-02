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
import type { LostFolderView } from './disk/lost-folder.ts';
import { savedSummary, type SavedState } from './disk/saved-folder.ts';
import { _, fmt } from './i18n.ts';

/** A stored session's folder that is not there. */
export interface MissingFolder {
  readonly cwd: string;
  /** Its agent can load the session in another folder. */
  readonly elsewhere: boolean;
  /** It was Lotsman's own worktree for this chat, and its state is saved (ADR 0060). */
  readonly saved?: SavedFolderView;
  /** It was that too, and somebody else removed it: nothing is saved. */
  readonly lost?: LostFolderView;
}

export interface SavedFolderView extends Pick<SavedState, 'at' | 'commits' | 'files'> {
  /** The short name; `null`: on none. */
  readonly branch: string | null;
  /** It is on its way back right now. */
  readonly coming?: true;
  /** The last try failed. `repository`: the person can say where that is now. */
  readonly stuck?: 'repository' | 'other';
}

/**
 * Agents seen to load a session in another folder with its whole history, by what reached the model
 * (`scripts/probes/acp-load-other-folder.mjs`). opencode 2.6.1 and Pi refuse it.
 */
const LOADS_ELSEWHERE: ReadonlySet<string> = new Set(['claude', STAND_IN_AGENT_ID]);

export const loadsElsewhere = (agentId: string): boolean => LOADS_ELSEWHERE.has(agentId);

/** Why a chat cannot go on in another folder while its own is there (ADR 0068). */
export type FolderFixed = 'agent' | 'own';

export const folderFixedText = (why: FolderFixed): string =>
  why === 'agent'
    ? _('This agent cannot go on with a chat in another folder. Start a new chat there instead.')
    : _(
        'This chat has a working folder of its own, and its work would stay behind there. Start a new chat in the other folder instead.',
      );

/**
 * What the agent has to hear after the person changed the folder `from` to `to`, when `before` is what it has not
 * heard yet. `null`: nothing, it is where it believes to be.
 */
export function newsOfChange(before: FolderNews | null, from: string, to: string): FolderNews | null {
  // What it lost stays the news: its files are in neither folder.
  if (before?.how === 'moved') return before;
  if (before?.how === 'made') return { how: 'moved', from };
  const first = before?.how === 'changed' ? before.from : from;
  return first === to ? null : { how: 'changed', from: first };
}

/** What goes in front of the next message to the agent. English, like every note to an agent. */
export function folderNote(cwd: string, news: FolderNews): string {
  if (news.how === 'own')
    return [
      `[Note from Lotsman, not written by the person] Your working folder, ${cwd}, is a git worktree that Lotsman made for this session alone, on its own branch ${news.branch}.`,
      `The checkout the person works in is ${news.checkout}. Rules and files that lie in the folders above that one are not above this worktree; look there when you need them.`,
      ...(news.setup === undefined ? [] : [news.setup]),
    ].join(' ');
  if (news.how === 'back') {
    const { branch, before, checkout, missing = [], setup } = news;
    return [
      `[Note from Lotsman, not written by the person] Your working folder, ${cwd}, was put away and is back: the commits, what was staged, and the changed and untracked files are as you left them.`,
      ...(before === undefined
        ? []
        : [
            `It is on the branch ${branch ?? '(none)'} now, because its earlier branch ${before} has moved on or is checked out elsewhere. Look at both before you commit or push.`,
          ]),
      'Files that git ignores are gone, so what was installed or built there has to be made again. File times are new.',
      ...(missing.length === 0
        ? []
        : [`Git could not bring these files back, because a filter failed: ${missing.join(', ')}.`]),
      `The checkout the person works in is ${checkout}.`,
      ...(setup === undefined ? [] : [setup]),
    ].join(' ');
  }
  if (news.how === 'again') {
    const { branch, checkout, missing = [], setup } = news;
    return [
      `[Note from Lotsman, not written by the person] Your working folder, ${cwd}, was removed by somebody, and Lotsman had saved nothing of it. The person had it made again as a git worktree ${branch === null ? 'on the same commit' : `on the branch ${branch}`}.`,
      'Changes and new files that were in no commit are gone, and so is everything git ignores. File times are new.',
      ...(missing.length === 0
        ? []
        : [`Git could not bring these files back, because a filter failed: ${missing.join(', ')}.`]),
      'Look at `git status` and `git log` before you write anything. Do not write lost work again from memory without saying so.',
      `The checkout the person works in is ${checkout}.`,
      ...(setup === undefined ? [] : [setup]),
    ].join(' ');
  }
  if (news.how === 'changed')
    return [
      `[Note from Lotsman, not written by the person] The person moved this session to another folder: your working folder is ${cwd} now, no longer ${news.from}.`,
      'The rules and settings of the new folder hold from here on. The old folder is still there with everything in it, so nothing is lost and nothing was copied.',
      'Relative paths from earlier in this conversation mean the old folder.',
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

/** The heading of the card and its first button, by what there is to do. */
export const missingFolderTitle = ({ saved, lost }: MissingFolder): string =>
  saved
    ? _('The folder of this chat was saved and removed')
    : lost
      ? _('The folder of this chat was removed')
      : _('The folder of this chat is gone');
export const folderBackLabel = ({ saved, lost }: MissingFolder): string =>
  !saved
    ? !lost
      ? createFolderLabel()
      : lost.coming
        ? _('Making the Folder Again…')
        : _('Make the Folder Again')
    : saved.coming
      ? _('Bringing the Folder Back…')
      : saved.stuck
        ? _('Try Again')
        : _('Bring Back the Folder');

/** What the card says before the person decides. */
export function missingFolderBody(missing: MissingFolder, home: string | null = homedir()): string {
  const folder = displayCwd(missing.cwd, home);
  const { saved } = missing;
  if (saved) {
    const { branch } = saved;
    const about = { date: new Date(saved.at).toLocaleDateString(), what: savedSummary(saved) };
    return branch === null
      ? fmt(
          _(
            'Saved on {date}: {what}. Your next message brings it back to the same place. Files that git ignores do not come back, so what was installed or built there has to be made again.',
          ),
          about,
        )
      : fmt(
          _(
            'Saved on {date}: {what}. Your next message brings it back to the same place, on its branch {branch}. Files that git ignores do not come back, so what was installed or built there has to be made again.',
          ),
          { ...about, branch },
        );
  }
  if (missing.lost)
    return fmt(
      _(
        '{folder} is no longer there, and it was not Lotsman that removed it. Nothing was saved, so changes that were in no commit may be gone. Lotsman can make the folder again on its branch, with what was committed. The agent is told.',
      ),
      { folder },
    );
  return fmt(
    _(
      '{folder} is no longer there. It can be created again, but it will be empty: the files that were in it do not come back. The agent is told.',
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
  if (news.how === 'back') {
    const { branch, before, missing = [] } = news;
    return [
      before !== undefined && branch !== null
        ? fmt(
            _(
              'The folder {folder} is back as it was saved. Its branch {before} has moved on or is in use elsewhere, so it is on {branch} now.',
            ),
            { folder, before, branch },
          )
        : fmt(_('The folder {folder} is back as it was saved.'), { folder }),
      ...(missing.length === 0
        ? []
        : [fmt(_('Git could not bring back: {files}'), { files: missing.join(', ') })]),
    ].join(' ');
  }
  if (news.how === 'again') {
    const { branch, missing = [] } = news;
    return [
      branch === null
        ? fmt(_('The folder {folder} was made again, with what was committed.'), { folder })
        : fmt(_('The folder {folder} was made again on its branch {branch}, with what was committed.'), {
            folder,
            branch,
          }),
      ...(missing.length === 0
        ? []
        : [fmt(_('Git could not bring back: {files}'), { files: missing.join(', ') })]),
    ].join(' ');
  }
  if (news.how === 'changed')
    return fmt(_('This chat goes on in {folder}. Before, it ran in {from}.'), {
      folder,
      from: displayCwd(news.from, home),
    });
  return news.how === 'made'
    ? fmt(_('The folder {folder} was created again. It is empty.'), { folder })
    : fmt(_('This chat goes on in {folder}. Its earlier folder {from} is gone.'), {
        folder,
        from: displayCwd(news.from, home),
      });
}
