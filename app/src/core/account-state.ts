/**
 * The agent's own file of a session, taken to another account of the same agent on this device (ADR 0056).
 *
 * **A copy, filtered like one for another device** (ADR 0040): Claude Code writes the signed-in account and
 * its organisation into the file, and none of that belongs in another account's folder. The file it came from
 * stays: it is the whole original, it is the way back when the other account cannot load the copy, and the
 * agent clears its old files by itself.
 *
 * **What is there already is set aside, never written over.** The session may have been on that account
 * before, or a script may copy files between the folders. A copy that only holds what this session has had
 * goes once the move is certain; one that went on by itself is kept under a name the agent does not read.
 */

import { existsSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  CLAUDE_COMMAND,
  accountChoices,
  accountsOf,
  agentStateDir,
  diskText,
  newChatLabel,
  quotaView,
  withAccounts,
  type AccountChoice,
  type AccountMove,
  type AgentSessionOptions,
  type NewChatAgent,
} from '@lotsman/core';
import type { AgentRef } from '@lotsman/session';

import { _, _n, fmt } from '../i18n.ts';
import { stateRootsOf } from './agent-accounts.ts';
import { claudeDirOf, claudeDirsWith, isPlainId, type AgentStateRoots } from './agent-state-files.ts';
import {
  folderAbove,
  freeSpace,
  noFile,
  readClaudeFile,
  removeEmpty,
  whenStill,
  writeClaudeCopy,
  type FreeSpace,
  type ReadClaudeFile,
} from './claude-copy.ts';
import { Slices } from './file-lines.ts';
import { quotaStore } from './quota.ts';
import type { ResetConfirmation } from './session-reset.ts';
import { readSettings } from './settings.ts';

/**
 * Above this a conversation goes without its oldest parts, which the agent had replaced by a summary. Claude Code
 * reads the whole file into memory to load it, and a model reads a few megabytes of it.
 */
export const COPY_BUDGET = 64 * 1024 * 1024;

/** The most that is copied when what follows the last summary alone is over the budget. */
export const COPY_MAX = 256 * 1024 * 1024;

/** What a move writes to until the copy is whole. A crash leaves this name, which no agent reads. */
const UNFINISHED = '.moving';

/** A session's file on another account, until the agent has loaded it there. */
export interface PlacedState {
  /** A copy that was there and had gone on without this session: where it is now. `null`: there was none. */
  readonly kept: string | null;
  /** A copy that was there and begins earlier than this one, because an earlier move left that part behind. */
  readonly older: string | null;
  /** The oldest parts of the conversation were not copied. */
  readonly cut: boolean;
  /** The other account has the session: what was set aside and holds nothing of its own goes. */
  settle(): void;
  /** It does not: its folder is as it was. */
  undo(): void;
}

export interface PlaceOptions {
  readonly now?: () => Date;
  readonly free?: FreeSpace;
  readonly budget?: number;
  readonly max?: number;
  /** How long a file that changed has to be left alone before it is read again. */
  readonly stillMs?: number;
  /** Stops the work; what was written goes. */
  readonly signal?: AbortSignal;
}

const realOf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** What a copy on the other account holds that this session's file does not. */
type Beyond = 'nothing' | 'older' | 'own';

/**
 * Compare the copy in `dir` with what is moved. Without what a rewind dropped there: a session that comes back
 * does not bring it. A copy that cannot be read counts as one that went on by itself.
 */
async function beyondOf(
  dir: string,
  id: string,
  source: ReadClaudeFile,
  slices: Slices,
): Promise<{ readonly beyond: Beyond; unchanged(): boolean }> {
  try {
    const copy = await readClaudeFile(dir, id, null, slices);
    const unknown = [...copy.choice.messages].filter(([uuid]) => !source.file.messages.has(uuid));
    const { unchanged } = copy;
    if (unknown.length === 0) return { beyond: 'nothing', unchanged };
    // A file that was cut begins at a summary, and the whole one has the rest before that place.
    const begins = source.file.firstCompaction;
    const place = begins === null ? null : copy.file.placeOf(begins);
    const older = place !== null && unknown.every(([, at]) => at < place);
    return { beyond: older ? 'older' : 'own', unchanged };
  } catch (error) {
    // Called off, not unreadable.
    await slices.pause();
    console.warn(`lotsman: a copy of the chat there is kept, as it could not be compared: ${String(error)}`);
    return { beyond: 'own', unchanged: () => true };
  }
}

/**
 * Put a copy of the file of session `id`, run in `cwd`, where the agent finds it under `to`. The agent must
 * not run: it writes to the file until it has ended. Rejects, with nothing changed, when it cannot.
 *
 * **The names change at the end, all at once.** Everything that takes time comes before: reading, comparing and
 * writing the copy under a name no agent reads.
 */
export async function placeOnAccount(
  id: string,
  cwd: string,
  from: AgentStateRoots,
  to: AgentStateRoots,
  options: PlaceOptions = {},
): Promise<PlacedState> {
  const { now = () => new Date(), free = freeSpace, budget = COPY_BUDGET, max = COPY_MAX, signal } = options;
  if (!isPlainId(id)) throw new Error('the session id is not a plain id');
  const dir = claudeDirOf(from.claude, cwd, id);
  const path = join(to.claude, agentStateDir('claude', cwd), `${id}.jsonl`);
  if (!existsSync(join(dir, `${id}.jsonl`))) throw new Error(noFile());
  // Accounts whose transcripts are one folder, by a link: the other one has the session already.
  if (realOf(join(dir, `${id}.jsonl`)) === realOf(path))
    return { kept: null, older: null, cut: false, settle: () => {}, undo: () => {} };

  const slices = new Slices(signal);
  const above = folderAbove(path);
  const unfinished = `${path}${UNFINISHED}`;
  const copy = async () => {
    const source = await readClaudeFile(dir, id, budget, slices);
    const { bytes, cut, sessions } = source.choice;
    if (bytes > max)
      throw new Error(
        fmt(
          _(
            'What the agent still knows word for word is {size}, and at most {max} can be copied. Send /compact here, then try again.',
          ),
          { size: diskText(bytes), max: diskText(max) },
        ),
      );
    if ([...sessions].some((session) => session !== id))
      throw new Error(_('The agent’s file of this chat belongs to another chat, so it is not copied.'));

    // The agent takes the first file with the id, whatever folder of its own it is in.
    const compared = new Map<string, Awaited<ReturnType<typeof beyondOf>>>();
    for (const there of claudeDirsWith(to.claude, id))
      compared.set(there, await beyondOf(there, id, source, slices));

    await writeClaudeCopy(source, unfinished, cwd, slices, free);
    return { cut, compared };
  };
  const { cut, compared } = await whenStill(join(dir, `${id}.jsonl`), signal, copy, options.stillMs);

  const aside: { readonly path: string; readonly to: string; readonly beyond: Beyond }[] = [];
  const setAside = (file: string, beyond: Beyond): void => {
    const name =
      beyond === 'nothing'
        ? `${file}.before-move`
        : `${file}.kept-${now().toISOString().replace(/[:.]/g, '-')}`;
    renameSync(file, name);
    aside.push({ path: file, to: name, beyond });
  };
  const putBack = (): void => {
    for (const one of aside.splice(0).reverse()) renameSync(one.to, one.path);
    removeEmpty(dirname(path), above);
  };
  try {
    signal?.throwIfAborted();
    for (const there of claudeDirsWith(to.claude, id)) {
      // One that is new or was written to since it was read may hold anything.
      const seen = compared.get(there);
      setAside(join(there, `${id}.jsonl`), seen?.unchanged() ? seen.beyond : 'own');
      // It names messages of the copy that just went aside.
      const rewind = join(there, id, 'rewind.json');
      if (existsSync(rewind)) setAside(rewind, 'nothing');
    }
    renameSync(unfinished, path);
  } catch (error) {
    rmSync(unfinished, { force: true });
    putBack();
    throw error;
  }
  const whereIs = (beyond: Beyond): string | null => aside.find((one) => one.beyond === beyond)?.to ?? null;
  return {
    kept: whereIs('own'),
    older: whereIs('older'),
    cut,
    settle: () => {
      for (const one of aside.splice(0)) if (one.beyond === 'nothing') rmSync(one.to, { force: true });
    },
    undo: () => {
      rmSync(path, { force: true });
      putBack();
    },
  };
}

/** Every folder of transcripts Claude Code has here: the own login's, then one for each further account. */
function claudeAccounts(settingsFile: string): { readonly account: string | null; readonly root: string }[] {
  const accounts = accountsOf(readSettings(settingsFile).settings.agentAccounts, CLAUDE_COMMAND.id);
  return [null, ...accounts.map(({ id }) => id)].map((account) => ({
    account,
    root: stateRootsOf(settingsFile, account ?? undefined).claude,
  }));
}

/**
 * The other accounts with a file of session `id`. A session that moved leaves one behind, and a deleted session
 * is to be found nowhere (ADR 0055).
 */
export function otherAccountsWith(settingsFile: string, agent: AgentRef, id: string): AgentRef[] {
  if (agent.id !== CLAUDE_COMMAND.id || (agent.source ?? 'host') !== 'host') return [];
  const all = claudeAccounts(settingsFile);
  const own = all.find(({ account }) => account === (agent.account ?? null));
  // Folders that are one by a link hold one file, and it is deleted once.
  const seen = new Set(own ? [realOf(own.root)] : []);
  return all.flatMap(({ account, root }) => {
    if (seen.has(realOf(root)) || claudeDirsWith(root, id).length === 0) return [];
    seen.add(realOf(root));
    return [{ id: agent.id, source: 'host' as const, ...(account === null ? {} : { account }) }];
  });
}

/** Remove what a move set aside for these sessions: the agent does not know those files. Returns what stayed. */
export function forgetSetAside(settingsFile: string, ids: readonly string[]): string[] {
  const files = ids.map((id) => `${id}.jsonl`);
  const ours = (name: string): boolean =>
    files.some(
      (file) =>
        name === `${file}.before-move` || name === `${file}${UNFINISHED}` || name.startsWith(`${file}.kept-`),
    );
  const left: string[] = [];
  for (const root of new Set(claudeAccounts(settingsFile).map((one) => realOf(one.root)))) {
    if (!existsSync(root)) continue;
    for (const folder of readdirSync(root, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      const dir = join(root, folder.name);
      for (const name of readdirSync(dir).filter(ours))
        try {
          rmSync(join(dir, name), { force: true });
        } catch {
          left.push(join(dir, name));
        }
    }
  }
  return left;
}

/** The accounts the agent of a session has by the settings, with what is known of their allowance. */
export function accountChoicesFor(
  settingsFile: string,
  stateDir: string,
  agent: AgentRef,
  model: string | null,
  now: number = Date.now(),
): readonly AccountChoice[] {
  const accounts = readSettings(settingsFile).settings.agentAccounts;
  if (!accounts || accountsOf(accounts, agent.id).length === 0) return [];
  const own: NewChatAgent = { id: agent.id, source: 'host', label: newChatLabel(agent.id) };
  return accountChoices(
    withAccounts([own], accounts),
    agent,
    model,
    quotaView(quotaStore(stateDir).read(), now),
  );
}

const TITLES_SHOWN = 5;

/** The question after one chat left a used-up account, about the others that stand there. */
export function moveOthersConfirmation(titles: readonly string[]): ResetConfirmation {
  const count = titles.length;
  const more = count - TITLES_SHOWN;
  const names = titles.slice(0, TITLES_SHOWN).map((title) => `• ${title}`);
  if (more > 0) names.push(`• ${fmt(_n('{n} more', '{n} more', more), { n: String(more) })}`);
  return {
    heading: fmt(_n('{n} More Chat Stopped at This Limit', '{n} More Chats Stopped at This Limit', count), {
      n: String(count),
    }),
    body: [
      _(
        'Move them to the same account and go on? What they hold is copied and sent under that account, too.',
      ),
      names.join('\n'),
    ].join('\n\n'),
    confirm: _('Move and Go On'),
    cancel: _('Not Now'),
  };
}

/** What the person has to know about the files after a move, `null` for nothing. */
function noteOf({ kept, older, cut }: PlacedState): string | null {
  const said: string[] = [];
  if (cut)
    said.push(
      _(
        'It is very long, so the agent’s copy begins at an earlier summary. Nothing is missing here, and the agent knows as much as before.',
      ),
    );
  if (older !== null)
    said.push(
      fmt(_('The agent’s file with the older part of this chat is kept as {path}.'), { path: older }),
    );
  if (kept !== null)
    said.push(
      fmt(_('That account had a copy of this chat that had gone on by itself. It is kept as {path}.'), {
        path: kept,
      }),
    );
  return said.length === 0 ? null : said.join(' ');
}

/** `AgentSessionOptions.toAccount` with the accounts of the person's settings. */
export function accountMover(settingsFile: string): NonNullable<AgentSessionOptions['toAccount']> {
  return async ({ id, cwd, agent }, account, signal): Promise<AccountMove> => {
    const accounts = accountsOf(readSettings(settingsFile).settings.agentAccounts, agent.id);
    const label = newChatLabel(agent.id, accounts.find((entry) => entry.id === account)?.name);
    try {
      if (agent.id !== CLAUDE_COMMAND.id || (agent.source ?? 'host') !== 'host')
        throw new Error(_('This agent has one account.'));
      const placed = await placeOnAccount(
        id,
        cwd,
        stateRootsOf(settingsFile, agent.account),
        stateRootsOf(settingsFile, account ?? undefined),
        { signal },
      );
      return { label, note: noteOf(placed), settle: placed.settle, undo: placed.undo };
    } catch (error) {
      throw new Error(
        fmt(_('The chat could not be taken to {account}: {reason}'), {
          account: label,
          reason: error instanceof Error ? error.message : String(error),
        }),
        { cause: error },
      );
    }
  };
}
