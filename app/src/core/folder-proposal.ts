/**
 * An agent says that its chat belongs in another folder (ADR 0068). **It proposes, the person decides**: a folder
 * decides which rules and rights an agent reads, so nothing but the person's own choice on the card moves a chat.
 *
 * Pure. The refusals and the decision are for a model, in English and not translated; the card is the person's.
 */

import { homedir } from 'node:os';
import { resolve } from 'node:path';

import { displayCwd, loadsElsewhere, type AskAnswer, type PersonAsk } from '@lotsman/core';

import { _, fmt } from '../i18n.ts';

export const MAX_FOLDER_REASON = 500;

export interface ProposalFacts {
  /** The folder the chat is in now. */
  readonly now: string;
  readonly agent: string;
  readonly isMain: boolean;
  /** The worktrees Lotsman made, by the session each belongs to. */
  readonly worktrees: ReadonlyMap<string, { readonly path: string }>;
  exists(path: string): boolean;
  realpath(path: string): string;
}

export type Proposal =
  | { readonly folder: string; readonly why: string }
  | { readonly now: string }
  | { readonly refused: string };

/** Marks nobody sees, or that turn the words around: a name with one could show another folder than the one meant. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const oneLine = (text: string): string =>
  text.replace(new RegExp(HIDDEN, 'gu'), ' ').replace(/\s+/g, ' ').trim();

const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/** What `lotsman_ask_person` with a `folder` asks for, checked, or why the person is not asked. */
export function folderProposal(
  id: string,
  args: Readonly<Record<string, unknown>>,
  facts: ProposalFacts,
): Proposal {
  const extra = Object.keys(args).find((key) => key !== 'folder' && key !== 'question');
  if (extra !== undefined)
    return { refused: `with "folder" give only the reason as "question", not "${extra}"` };
  const { folder, question } = args;
  if (typeof question !== 'string' || question.trim() === '')
    return { refused: '"question" must say in a sentence why the chat belongs there; the person reads it' };
  if (question.length > MAX_FOLDER_REASON)
    return { refused: `the reason in "question" is longer than ${MAX_FOLDER_REASON} characters` };
  if (typeof folder !== 'string' || !folder.startsWith('/') || HIDDEN.test(folder))
    return { refused: '"folder" must be the absolute path of a folder' };
  const stays = 'Reading and changing files there by absolute path works from here as well.';
  if (facts.isMain) return { refused: `Refused: the main session stays in its folder. ${stays}` };
  if (!loadsElsewhere(facts.agent))
    return { refused: `Refused: this agent cannot go on with a chat in another folder. ${stays}` };
  if (facts.worktrees.has(id))
    return { refused: `Refused: this chat has a worktree of its own and stays with its work. ${stays}` };
  const path = resolve(folder);
  if (!facts.exists(path)) return { refused: `Refused: there is no folder ${path}.` };
  // The person is shown where a link leads.
  const real = facts.realpath(path);
  if (HIDDEN.test(real))
    return { refused: 'Refused: the name of that folder has characters nobody can see.' };
  if (real === facts.realpath(facts.now)) return { now: facts.now };
  if ([...facts.worktrees.values()].some((made) => isInside(real, facts.realpath(made.path))))
    return {
      refused: 'Refused: that folder is the worktree of another chat, which goes when that chat does.',
    };
  return { folder: real, why: oneLine(question) };
}

/**
 * The card in the chat: the whole path, and why in the agent's own words. `servers`: the MCP servers that files in
 * that folder start and the chat does not have now. A yes starts them, so it has to say them.
 */
export function folderAsk(
  folder: string,
  why: string,
  servers: readonly string[] = [],
  home: string | null = homedir(),
): PersonAsk {
  const question = fmt(_('Go on with this chat in {folder}?'), { folder: displayCwd(folder, home) });
  const names = servers.map((name) => `“${oneLine(name)}”`).join(', ');
  return {
    question:
      names === ''
        ? question
        : `${question} ${fmt(_('MCP servers from the files there start with it: {names}.'), { names })}`,
    choices: [_('Change Folder'), _('Stay Here')],
    context: fmt(_('The agent says: {why}'), { why }),
  };
}

/** What became of the person's answer: moved, a no, or a yes that could not be done and why. */
export type FolderOutcome = 'moved' | 'no' | { readonly failed: string };

/** What the asking session is sent once the person has decided. No answer sends nothing: nobody decided. */
export function folderDecision(folder: string, outcome: FolderOutcome, answer: AskAnswer): string {
  if (outcome === 'moved')
    return `[Lotsman] The person agreed: this chat works in ${folder} from now on. Go on there with the task they gave you.`;
  if (outcome === 'no') {
    const words = answer.choice ? '' : ` They wrote: ${answer.text}`;
    return `[Lotsman] This chat stays in its folder: the person did not choose to change it.${words} Do not propose a folder again; go on with the task here.`;
  }
  return `[Lotsman] The person agreed to ${folder}, but this chat is still in its old folder: ${outcome.failed} Tell them, and go on with the task here as far as you can.`;
}
