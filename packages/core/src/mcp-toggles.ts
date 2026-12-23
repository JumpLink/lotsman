/**
 * Per-conversation MCP server toggles, as data (ADR 0007 §2, ADR 0052).
 *
 * A conversation starts with the servers that are on in new sessions (the host says which; without a word
 * all of them) or with the ones its record names. The person may switch one on or off for this
 * conversation, before the first message or later; a later change applies from the NEXT turn, when the
 * controller puts the new list in front of the agent.
 *
 * **How it gets there differs per agent** (measured with `scripts/probes/acp-mcp-switch-on.mjs`):
 * claude-agent-acp 0.119.2 and opencode 2.6.1 take it with `session/resume`, also for a server that was off
 * from the start; opencode leaves a server that was switched off running, an agent-side leak. pi-acp 0.0.36
 * has no `session/resume` and gets its list in its environment (ADR 0026), so its process is replaced and
 * loads the session again.
 *
 * Everything decision-shaped is here so Node can test it. The widget draws the view and nothing else.
 *
 * **Servers are passed through, not known** (AGENTS.md): only `name` is read, to label a toggle and to
 * compare lists. Two servers with one name toggle together.
 */

import type { McpServer } from '@lotsman/acp';

import { _, fmt } from './i18n.ts';

export interface McpToggle {
  readonly name: string;
  readonly on: boolean;
  /** The tooltip: what the toggle does, or why it cannot be used. */
  readonly tooltip: string;
  /** The accessible name: the server, not the sentence. */
  readonly label: string;
  /** A short line for a row: the host of a remote server or the command of a local one. Display only. */
  readonly detail: string;
}

export interface McpTogglesView {
  /** False when the conversation has no MCP servers — no toggle, no gap. */
  readonly visible: boolean;
  readonly toggles: readonly McpToggle[];
  /** False when the agent holds this session and offers no `session/resume`. */
  readonly selectable: boolean;
  /** A change waits for background work; `McpToggle.tooltip` says so, and a row without one shows it. */
  readonly waiting?: boolean;
}

/** The view of a conversation with no MCP servers. */
export const NO_MCP_TOGGLES: McpTogglesView = { visible: false, toggles: [], selectable: true };

/**
 * The names of the servers a conversation has switched on. `null`: nobody ever said, so all of them, which
 * is what every session had before ADR 0052. A name the host has no server for is kept and does nothing.
 */
export type McpOn = ReadonlySet<string> | null;

/** The servers a conversation runs with. */
export function activeMcpServers(servers: readonly McpServer[], on: McpOn): McpServer[] {
  return servers.filter((server) => on === null || on.has(server.name));
}

export function mcpServerNames(servers: readonly McpServer[]): string[] {
  return servers.map((server) => server.name);
}

/**
 * Whether the agent holds a different list than the toggles now say. Order-insensitive: a list is a
 * set of servers, and a resume for a reordering would be a round trip that changes nothing.
 * `null` — the agent holds no list for this session — is never pending: a later attach carries it.
 */
export function resumePending(held: readonly string[] | null, active: readonly McpServer[]): boolean {
  if (held === null) return false;
  const want = new Set(mcpServerNames(active));
  const have = new Set(held);
  if (want.size !== have.size) return true;
  for (const name of want) if (!have.has(name)) return true;
  return false;
}

export interface McpTogglesInput {
  readonly servers: readonly McpServer[];
  readonly on: McpOn;
  /** Whether the agent process already holds this conversation's session. */
  readonly agentHolds: boolean;
  /** `session/resume` offered by the agent; `null` while there is no agent to ask. */
  readonly resume: boolean | null;
  /** The agent takes a new list only as a new process, which can load the session again (Pi). */
  readonly respawn?: boolean;
  /** A change waits because work runs in the background, which the agent would lose with it. */
  readonly waiting?: boolean;
}

/** Where a server lives, in one short line: a remote one by host, a local one by command. */
function serverDetail(server: McpServer | undefined): string {
  if (!server) return '';
  if (server.type === 'http' || server.type === 'sse') {
    try {
      return new URL(server.url).host;
    } catch {
      return '';
    }
  }
  return server.command.split('/').pop() ?? '';
}

/**
 * **No silent new session.** Once the agent holds the conversation, a changed list reaches it through
 * `session/resume` or, where the list is fixed at start, through a new process that loads the session. An
 * agent that can do neither gets disabled toggles with a sentence, rather than a fresh session that would
 * lose the conversation. Before the agent holds it (a new chat, a stored session) the list simply goes out
 * with `session/new` or the reattach, so toggles are free.
 */
export function mcpTogglesView(input: McpTogglesInput): McpTogglesView {
  const names = [...new Set(mcpServerNames(input.servers))];
  if (names.length === 0) return NO_MCP_TOGGLES;
  const selectable = !(input.agentHolds && input.resume === false && input.respawn !== true);
  const tooltip = (name: string): string => {
    if (!selectable) return _('This agent cannot change MCP servers in a running conversation.');
    if (input.waiting === true)
      return _('Work runs in the background. The change applies once it has ended.');
    return fmt(_('MCP server {name}. A change applies from the next message.'), { name });
  };
  return {
    visible: true,
    selectable,
    ...(input.waiting === true ? { waiting: true } : {}),
    toggles: names.map((name) => ({
      name,
      on: input.on === null || input.on.has(name),
      label: fmt(_('MCP server {name}'), { name }),
      detail: serverDetail(input.servers.find((server) => server.name === name)),
      tooltip: tooltip(name),
    })),
  };
}

/**
 * `on` with `name` switched. Unknown names are ignored, so a stale click cannot invent a server; names
 * already in `on` that the host has no server for right now (a missing key) stay in it.
 */
export function toggleMcpServer(
  servers: readonly McpServer[],
  on: McpOn,
  name: string,
  value: boolean,
): Set<string> | null {
  if (!servers.some((server) => server.name === name)) return on === null ? null : new Set(on);
  const next = new Set(on ?? mcpServerNames(servers));
  if (value) next.add(name);
  else next.delete(name);
  return next;
}
