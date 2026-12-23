/**
 * What the person's switches on the MCP page mean for a session (ADR 0052): the names it starts with, the
 * names Lotsman decides about, and what the agent's own files may start beside them.
 *
 * For everything that opens an agent: the window, the session host, the commands and the tasks. No `gi://`.
 */

import { readFileSync } from 'node:fs';

import {
  holdsOwnMcp,
  mcpHoldOf,
  namesFor,
  OWN_MCP_AGENTS,
  ownMcpMark,
  ownMcpServers,
  type AgentCommand,
  type KnownMcp,
  type McpHold,
} from '@lotsman/core';

import { defaultMcpNames, mergeGlobalMcp, readSystemMcp } from './global-mcp.ts';
import type { GlobalMcpServer } from './global-mcp.ts';
import { OWN_MCP_NAME } from './own-mcp.ts';
import { readSettings, type Settings } from './settings.ts';

export interface McpSwitches {
  /** Every name Lotsman decides about, also one it cannot hand out now. */
  readonly known: readonly KnownMcp[];
  /** What a new session starts with, the marks of the agents' own servers included. */
  readonly defaults: readonly string[];
}

/** The switches the agents' own servers have: on unless the person said otherwise. */
export function ownMcpMarks(settings: Pick<Settings, 'agentMcp'>): string[] {
  return OWN_MCP_AGENTS.filter((id) => settings.agentMcp?.[id] !== false).map(ownMcpMark);
}

export function mcpSwitchesOf(
  settings: Pick<Settings, 'agentMcp' | 'mcpServers'>,
  system: readonly GlobalMcpServer[],
): McpSwitches {
  const merged = mergeGlobalMcp(system, settings.mcpServers ?? []);
  return {
    known: [
      ...merged.map(({ server }) => ({ name: server.name, offered: server.enabled !== false })),
      { name: OWN_MCP_NAME, offered: true },
    ],
    defaults: [...defaultMcpNames(merged, [OWN_MCP_NAME]), ...ownMcpMarks(settings)],
  };
}

/** The switches as they are now; a missing system file brings nothing. */
export function mcpSwitches(settingsFile: string): McpSwitches {
  const { servers } = readSystemMcp((path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  });
  return mcpSwitchesOf(readSettings(settingsFile).settings, servers);
}

/**
 * The rule for a session opened without a controller (a command, a task) that hands its agent `list`.
 * `on`: the names on its record; `null` one from before ADR 0052. Absent: a new session, so the defaults.
 */
export function mcpHoldFor(
  switches: McpSwitches,
  agent: AgentCommand,
  cwd: string,
  list: readonly string[],
  on: readonly string[] | null = switches.defaults,
): McpHold {
  return mcpHoldOf({
    agentId: agent.id,
    on: on === null ? null : new Set(on),
    list,
    known: switches.known,
    named: () => ownMcpServers(agent, cwd).map(({ name }) => name),
  });
}

/** What a new session opened without a controller keeps on record: what it was handed, and the agent's mark. */
export function recordedNames(switches: McpSwitches, agentId: string, list: readonly string[]): string[] {
  const mark = ownMcpMark(agentId);
  return [
    ...list,
    ...(holdsOwnMcp(agentId) ? namesFor(agentId, switches.defaults).filter((n) => n === mark) : []),
  ];
}
