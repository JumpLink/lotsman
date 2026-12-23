/**
 * Several accounts for one agent (ADR 0056): a second login of the same agent lives in a folder of its own,
 * and the agent finds that folder through an environment variable.
 *
 * **Only a name and a folder, never a credential.** Lotsman does not look into the folder. The agent as it
 * is without any of this is the first account: it has no entry here and gets no variable, so nothing changes
 * for somebody with one account. An entry's id is what a session record holds; the folder comes from the
 * settings at each start, so a record cannot bring one of its own.
 */

import { CLAUDE_COMMAND } from './claude.ts';
import type { AgentCommand } from './stdio.ts';

export interface AgentAccount {
  /** What a session record and a start name it by. */
  readonly id: string;
  /** What the person calls it. */
  readonly name: string;
  /** An absolute path, or one that starts with `~/`. */
  readonly folder: string;
}

/** The further accounts by launcher id. An agent that is not named has one account. */
export type AgentAccounts = Readonly<Record<string, readonly AgentAccount[]>>;

/** How a start names the agent's own login, the one without an entry. */
export const FIRST_ACCOUNT = 'default';

/** The variable that moves an agent's folder, its login included. An agent not listed has no accounts. */
const FOLDER_ENV: Readonly<Record<string, string>> = { [CLAUDE_COMMAND.id]: 'CLAUDE_CONFIG_DIR' };

const ACCOUNT_ID = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
export const MAX_ACCOUNT_NAME = 40;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `agentAccounts` of a settings file: agent id → a list of `{ id, name, folder }`. A string is the problem. */
export function parseAgentAccounts(raw: unknown): AgentAccounts | null | string {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) return '"agentAccounts" must be an object of agent ids';
  const out: Record<string, AgentAccount[]> = {};
  for (const [agent, entries] of Object.entries(raw)) {
    const at = `agentAccounts.${agent}`;
    if (!Object.hasOwn(FOLDER_ENV, agent)) return `"${at}": this agent cannot have several accounts`;
    if (!Array.isArray(entries)) return `"${at}" must be a list of accounts`;
    const accounts: AgentAccount[] = [];
    for (const entry of entries as unknown[]) {
      if (!isRecord(entry) || Object.keys(entry).some((key) => !['id', 'name', 'folder'].includes(key)))
        return `"${at}" must hold objects with an id, a name and a folder, and nothing else`;
      const { id, name, folder } = entry;
      if (typeof id !== 'string' || !ACCOUNT_ID.test(id) || id === FIRST_ACCOUNT)
        return `"${at}": an account needs an id of letters, digits, "-", "_" or ".", other than "${FIRST_ACCOUNT}"`;
      if (accounts.some((account) => account.id === id)) return `"${at}" has the account "${id}" twice`;
      if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_ACCOUNT_NAME)
        return `"${at}.${id}.name" must be text of at most ${MAX_ACCOUNT_NAME} characters`;
      if (typeof folder !== 'string' || !/^(\/|~\/)./.test(folder))
        return `"${at}.${id}.folder" must be an absolute path, or one that starts with ~/`;
      accounts.push({ id, name: name.trim(), folder });
    }
    if (accounts.length > 0) out[agent] = accounts;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function accountsOf(accounts: AgentAccounts | undefined, agentId: string): readonly AgentAccount[] {
  return accounts && Object.hasOwn(accounts, agentId) ? accounts[agentId]! : [];
}

export function accountFolder(account: AgentAccount, home: string): string {
  return account.folder.startsWith('~/') ? `${home}${account.folder.slice(1)}` : account.folder;
}

/** What tells one agent's logins apart in a memory of allowances or offers: `claude`, `claude@work`. */
export function agentKey(agentId: string, account?: string): string {
  return account === undefined ? agentId : `${agentId}@${account}`;
}

/** The launcher id of an `agentKey`. */
export function agentOfKey(key: string): string {
  return key.split('@', 1)[0]!;
}

/** `command` on another of the agent's accounts, whose folder is `folder`. */
export function onAccount(command: AgentCommand, account: AgentAccount, folder: string): AgentCommand {
  return {
    ...command,
    account: account.id,
    env: { ...command.env, [FOLDER_ENV[command.id]!]: folder },
  };
}

/** What a program beside the agent, its login say, needs to act on the same account. */
export function accountEnv(command: AgentCommand): Record<string, string> {
  const name = command.account === undefined ? undefined : FOLDER_ENV[command.id];
  const folder = name === undefined ? undefined : command.env?.[name];
  return name === undefined || folder === undefined ? {} : { [name]: folder };
}
