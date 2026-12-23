/**
 * The person's further accounts of an agent (ADR 0056), read from the settings wherever an agent is looked
 * up. **Read afresh each time**: the folder comes from the settings of the moment, never from a session.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  CLAUDE_COMMAND,
  accountFolder,
  accountsOf,
  folderGone,
  gatherResolveContext,
  gatherResolveContextAsync,
  onAccount,
  ownMcpServers,
  type AgentCommand,
  type AgentMcpEntry,
  type LotsmanPaths,
  type ResolveContext,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { defaultStateRoots, type AgentStateRoots } from './agent-state-files.ts';
import { readSettings } from './settings.ts';

const accountsIn = (settingsFile: string) => readSettings(settingsFile).settings.agentAccounts;

function inContext(context: ResolveContext, paths: LotsmanPaths): ResolveContext {
  const accounts = accountsIn(paths.settingsFile);
  return accounts ? { ...context, accounts, home: homedir(), folderGone } : context;
}

/** `gatherResolveContext` with the person's accounts. */
export function resolveContext(paths: LotsmanPaths, readVersions = true, probeHost = true): ResolveContext {
  return inContext(gatherResolveContext(paths, readVersions, probeHost), paths);
}

export async function resolveContextAsync(paths: LotsmanPaths): Promise<ResolveContext> {
  return inContext(await gatherResolveContextAsync(paths), paths);
}

/** The folder of an account, or `null` when the settings have no such account. */
export function folderOfAccount(settingsFile: string, agent: string, account: string): string | null {
  const entry = accountsOf(accountsIn(settingsFile), agent).find(({ id }) => id === account);
  return entry ? accountFolder(entry, homedir()) : null;
}

/** The servers an agent's own files name, also for a chat whose agent has not been started yet. */
export function ownServersOf(
  settingsFile: string,
): (agent: AgentCommand, cwd: string | null) => AgentMcpEntry[] {
  return (agent, cwd) => {
    const entry =
      agent.account === undefined
        ? undefined
        : accountsOf(accountsIn(settingsFile), agent.id).find(({ id }) => id === agent.account);
    return ownMcpServers(entry ? onAccount(agent, entry, accountFolder(entry, homedir())) : agent, cwd);
  };
}

/** Where the agent of a session keeps its files on this device. Throws when its account is not here. */
export function stateRootsOf(settingsFile: string, account: string | undefined): AgentStateRoots {
  if (account === undefined) return defaultStateRoots();
  const folder = folderOfAccount(settingsFile, CLAUDE_COMMAND.id, account);
  if (folder === null)
    throw new Error(fmt(_('The account “{account}” is not in the settings.'), { account }));
  return { ...defaultStateRoots(), claude: join(folder, 'projects') };
}
