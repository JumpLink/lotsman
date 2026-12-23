/**
 * Adding, renaming and removing an account of Claude Code (ADR 0056): a name and a folder in the settings.
 *
 * **Lotsman makes an empty folder and never deletes one.** It does not read what is in a folder: whether one is
 * free is told from the names in it, and who is signed in there only the agent says (`signedInAt`).
 */

import { mkdirSync, readdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import {
  CLAUDE_COMMAND,
  accountFolder,
  accountNameProblem,
  accountStates,
  accountsOf,
  folderGone,
  newAccountId,
  newChatLabel,
  onAccount,
  quotaView,
  withAccounts,
  withClaudeAccounts,
  type AccountChoice,
  type AgentAccount,
  type AgentCommand,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { claudeDirsWith, defaultStateRoots } from './agent-state-files.ts';
import { forgetQuota, quotaStore } from './quota.ts';
import { readSettings, saveSettings, type Settings } from './settings.ts';

/** What an edit has to know of a session. */
export interface SessionOnAccount {
  readonly id: string;
  readonly agent: string;
  readonly agentAccount?: string;
}

export interface AccountEditPorts {
  readonly settingsFile: string;
  readonly stateDir: string;
  /** Every session of this device, the archived ones too. */
  readonly sessions: () => readonly SessionOnAccount[];
  readonly home?: string;
}

/** An account as Preferences lists it. The first one is the agent's own login. */
export interface AccountEntry extends AccountChoice {
  readonly name: string | null;
  readonly folder: string;
  readonly folderGone: boolean;
  /** How many chats are on it. */
  readonly chats: number;
}

/** Names of which one is there wherever Claude Code has run. */
const OF_CLAUDE = ['.claude.json', 'projects', 'settings.json'];
/** A removed account's chats that are looked for in a folder, at most: one that is found is enough. */
const LOOKED_FOR = 40;

const listOf = (settingsFile: string): readonly AgentAccount[] =>
  accountsOf(readSettings(settingsFile).settings.agentAccounts, CLAUDE_COMMAND.id);

const homeOf = (ports: AccountEditPorts): string => ports.home ?? homedir();

const ownFolder = (): string => dirname(defaultStateRoots().claude);

/** Without the links on the way; one that is not there yet is taken as it is named. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realOf(parent), path.slice(parent.length + 1));
  }
}

const chatsOn = (ports: AccountEditPorts, account: string | null): SessionOnAccount[] =>
  ports.sessions().filter((one) => one.agent === CLAUDE_COMMAND.id && (one.agentAccount ?? null) === account);

/** Every account, with what is known of its allowance. */
export function accountEntries(ports: AccountEditPorts, now: number = Date.now()): AccountEntry[] {
  const accounts = listOf(ports.settingsFile);
  const home = homeOf(ports);
  const own = { id: CLAUDE_COMMAND.id, source: 'host' as const, label: newChatLabel(CLAUDE_COMMAND.id) };
  const views = quotaView(quotaStore(ports.stateDir).read(), now);
  const states = accountStates(
    withAccounts([own], { [own.id]: accounts }),
    { id: own.id, source: 'host' },
    null,
    views,
  );
  return states.map((state) => {
    const entry = accounts.find(({ id }) => id === state.account);
    const path = entry ? accountFolder(entry, home) : ownFolder();
    return {
      ...state,
      name: entry?.name ?? null,
      folder: entry?.folder ?? shortened(path, home),
      folderGone: entry !== undefined && folderGone(path),
      chats: chatsOn(ports, state.account).length,
    };
  });
}

/** The agent on that account, for its own login. */
export function accountCommand(ports: AccountEditPorts, account: string | null): AgentCommand {
  const entry = listOf(ports.settingsFile).find(({ id }) => id === account);
  if (account !== null && !entry)
    throw new Error(fmt(_('The account “{account}” is not in the settings.'), { account }));
  const command = entry
    ? onAccount(CLAUDE_COMMAND, entry, accountFolder(entry, homeOf(ports)))
    : CLAUDE_COMMAND;
  return { ...command, title: newChatLabel(CLAUDE_COMMAND.id, entry?.name) };
}

const shortened = (path: string, home: string): string =>
  path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/** `text` as an absolute path. Throws for one that cannot be an account's folder. */
function folderFrom(text: string, home: string): string {
  const given = text.trim();
  const path = given.startsWith('~/') ? join(home, given.slice(2)) : given;
  if (!isAbsolute(path)) throw new Error(_('Name a whole path, or one that starts with ~/.'));
  return resolve(path);
}

/** Why `folder` cannot be a new account's, or `null`. */
function folderProblem(ports: AccountEditPorts, folder: string): string | null {
  const home = homeOf(ports);
  const real = realOf(folder);
  const realHome = realOf(home);
  if (real === '/' || real === realHome || realHome.startsWith(`${real}/`))
    return _('An account needs a folder of its own.');
  const used = [
    { label: newChatLabel(CLAUDE_COMMAND.id), path: ownFolder() },
    ...listOf(ports.settingsFile).map((entry) => ({
      label: newChatLabel(CLAUDE_COMMAND.id, entry.name),
      path: accountFolder(entry, home),
    })),
  ].find(({ path }) => realOf(path) === real);
  if (used) return fmt(_('This is the folder of {account} already.'), { account: used.label });
  let names: string[];
  try {
    if (!statSync(folder).isDirectory()) return _('This is a file, not a folder.');
    names = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return fmt(_('This folder cannot be read: {reason}'), {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  return names.length === 0 || names.some((name) => OF_CLAUDE.includes(name))
    ? null
    : _('There are other files in this folder. Choose an empty one, or one Claude Code already uses.');
}

/**
 * The id the sessions of a removed account have, when `folder` is that account's: it holds the conversation
 * of one of them. They go on then. `null` when it is a folder Lotsman never had.
 */
function formerId(ports: AccountEditPorts, folder: string, known: ReadonlySet<string>): string | null {
  const former = new Map<string, string[]>();
  for (const { id, agent, agentAccount } of ports.sessions())
    if (agent === CLAUDE_COMMAND.id && agentAccount !== undefined && !known.has(agentAccount))
      former.set(agentAccount, [...(former.get(agentAccount) ?? []), id]);
  const projects = join(folder, 'projects');
  for (const [account, ids] of former)
    if (ids.slice(0, LOOKED_FOR).some((id) => claudeDirsWith(projects, id).length > 0)) return account;
  return null;
}

function save(ports: AccountEditPorts, list: readonly AgentAccount[]): void {
  const { settings } = readSettings(ports.settingsFile);
  const { agentAccounts: old, ...rest } = settings;
  const agentAccounts = withClaudeAccounts(old, list);
  const next: Settings = agentAccounts ? { ...rest, agentAccounts } : rest;
  saveSettings(ports.settingsFile, next);
}

/** Put an account on the list, and make its folder when there is none. Throws a sentence, with nothing changed. */
export function addAccount(
  ports: AccountEditPorts,
  given: { readonly name: string; readonly folder: string },
): AgentAccount {
  const accounts = listOf(ports.settingsFile);
  const folder = folderFrom(given.folder, homeOf(ports));
  const problem = accountNameProblem(given.name, accounts) ?? folderProblem(ports, folder);
  if (problem !== null) throw new Error(problem);
  const known = new Set(accounts.map(({ id }) => id));
  const former = ports.sessions().flatMap(({ agentAccount }) => agentAccount ?? []);
  const id =
    formerId(ports, folder, known) ?? newAccountId(given.name.trim(), new Set([...known, ...former]));
  const entry = { id, name: given.name.trim(), folder: shortened(folder, homeOf(ports)) };
  const made = folderGone(folder);
  // The agent writes its login there: nobody else's to read.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  try {
    save(ports, [...accounts, entry]);
  } catch (error) {
    if (made) rmdirSync(folder);
    throw error;
  }
  return entry;
}

export function renameAccount(ports: AccountEditPorts, id: string, name: string): void {
  const accounts = listOf(ports.settingsFile);
  const problem = accountNameProblem(name, accounts, id);
  if (problem !== null) throw new Error(problem);
  save(
    ports,
    accounts.map((entry) => (entry.id === id ? { ...entry, name: name.trim() } : entry)),
  );
}

/** Take an account off the list. Its folder, the login and the conversations in it stay as they are. */
export function removeAccount(ports: AccountEditPorts, id: string): void {
  save(
    ports,
    listOf(ports.settingsFile).filter((entry) => entry.id !== id),
  );
  forgetQuota(`${CLAUDE_COMMAND.id}@${id}`, ports.stateDir);
}
