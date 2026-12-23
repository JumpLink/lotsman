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

import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLAUDE_COMMAND,
  accountChoices,
  accountsOf,
  agentStateDir,
  claudeMessageIds,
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
import {
  claudeDirOf,
  claudeDirsWith,
  fileAgentState,
  readAgentState,
  readClaudeFile,
  unfileAgentState,
  type AgentStateRoots,
} from './agent-state-files.ts';
import { quotaStore } from './quota.ts';
import type { ResetConfirmation } from './session-reset.ts';
import { readSettings } from './settings.ts';

/** More than crosses to another device: this one goes from folder to folder on one disk. */
export const LOCAL_STATE_MAX = 256 * 1024 * 1024;

/** A session's file on another account, until the agent has loaded it there. */
export interface PlacedState {
  /** A copy that was there and had gone on without this session: where it is now. `null`: there was none. */
  readonly kept: string | null;
  /** The other account has the session: what was set aside and holds nothing of its own goes. */
  settle(): void;
  /** It does not: its folder is as it was. */
  undo(): void;
}

const realOf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * Whether the copy in `dir` goes on with messages this session never had. Without what a rewind dropped there:
 * a session that comes back does not bring it. A copy that cannot be read counts as one of its own.
 */
function hasOwnMessages(dir: string, id: string, known: ReadonlySet<string> | null): boolean {
  const copy = readClaudeFile(dir, id, LOCAL_STATE_MAX);
  const ids = copy.ok ? claudeMessageIds(copy.text) : null;
  return ids === null || known === null || [...ids].some((one) => !known.has(one));
}

/**
 * Put a copy of the file of session `id`, run in `cwd`, where the agent finds it under `to`. The agent must
 * not run: it writes to the file until it has ended. Throws, with nothing changed, when it cannot.
 */
export function placeOnAccount(
  id: string,
  cwd: string,
  from: AgentStateRoots,
  to: AgentStateRoots,
  now: () => Date = () => new Date(),
): PlacedState {
  const read = readAgentState('claude', cwd, id, from, LOCAL_STATE_MAX);
  if (!read.ok) throw new Error(read.reason);
  const source = join(claudeDirOf(from.claude, cwd, id), `${id}.jsonl`);
  const target = join(to.claude, agentStateDir('claude', cwd), `${id}.jsonl`);
  // Accounts whose transcripts are one folder, by a link: the other one has the session already.
  if (realOf(source) === realOf(target)) return { kept: null, settle: () => {}, undo: () => {} };

  const aside: { readonly path: string; readonly to: string; readonly keep: boolean }[] = [];
  const setAside = (path: string, keep: boolean): void => {
    const name = keep ? `${path}.kept-${now().toISOString().replace(/[:.]/g, '-')}` : `${path}.before-move`;
    renameSync(path, name);
    aside.push({ path, to: name, keep });
  };
  const putBack = (): void => {
    for (const one of aside.splice(0).reverse()) renameSync(one.to, one.path);
  };
  let path: string;
  try {
    // The agent takes the first file with the id, whatever folder of its own it is in.
    const there = claudeDirsWith(to.claude, id);
    const known = there.length > 0 ? claudeMessageIds(readFileSync(source, 'utf8')) : null;
    for (const dir of there) {
      setAside(join(dir, `${id}.jsonl`), hasOwnMessages(dir, id, known));
      // It names messages of the copy that just went aside.
      const rewind = join(dir, id, 'rewind.json');
      if (existsSync(rewind)) setAside(rewind, false);
    }
    const filed = fileAgentState('claude', read.text, cwd, id, to, { maxBytes: LOCAL_STATE_MAX });
    if (!filed.ok) throw new Error(filed.reason);
    path = filed.path;
  } catch (error) {
    putBack();
    throw error;
  }
  return {
    kept: aside.find(({ keep }) => keep)?.to ?? null,
    settle: () => {
      for (const one of aside.splice(0)) if (!one.keep) rmSync(one.to, { force: true });
    },
    undo: () => {
      unfileAgentState(path);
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
    files.some((file) => name === `${file}.before-move` || name.startsWith(`${file}.kept-`));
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

/** `AgentSessionOptions.toAccount` with the accounts of the person's settings. */
export function accountMover(settingsFile: string): NonNullable<AgentSessionOptions['toAccount']> {
  return ({ id, cwd, agent }, account): AccountMove => {
    const accounts = accountsOf(readSettings(settingsFile).settings.agentAccounts, agent.id);
    const label = newChatLabel(agent.id, accounts.find((entry) => entry.id === account)?.name);
    try {
      if (agent.id !== CLAUDE_COMMAND.id || (agent.source ?? 'host') !== 'host')
        throw new Error(_('This agent has one account.'));
      const { kept, settle, undo } = placeOnAccount(
        id,
        cwd,
        stateRootsOf(settingsFile, agent.account),
        stateRootsOf(settingsFile, account ?? undefined),
      );
      const note =
        kept === null
          ? null
          : fmt(_('That account had a copy of this chat that had gone on by itself. It is kept as {path}.'), {
              path: kept,
            });
      return { label, note, settle, undo };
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
