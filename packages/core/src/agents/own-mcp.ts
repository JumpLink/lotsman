/**
 * Keeping an agent's **own** MCP servers in hand (ADR 0052 point 8): the ones it starts from its own files,
 * whatever `session/new` lists. Without this a server switched off in Lotsman ran all the same, because the
 * project's `.mcp.json` named it too.
 *
 * Two rules, for every agent the same:
 *
 * - **A name Lotsman knows is Lotsman's to decide.** Off there means off, and on means Lotsman's entry runs,
 *   never the file's.
 * - **The rest start or do not, together**, by one switch per agent (`ownMcpMark`).
 *
 * How it reaches the agent differs, and each way was measured by counting started processes
 * (`scripts/probes/acp-mcp-own-files.mjs`):
 *
 * - **Claude Code** takes SDK options in `_meta.claudeCode.options` of `session/new`, `load` and `resume`:
 *   `strictMcpConfig` (nothing but the list) and `settings.deniedMcpServers` (a name, in every scope).
 *   `disabledMcpjsonServers` is not enough: the same name in `~/.claude.json` still starts.
 * - **opencode** takes a config layer in its environment, over the project's: an entry switched off by name,
 *   which the list of the session overrides, and a policy against all others. The policy came after 2.1, so
 *   the names its files hold are switched off one by one as well.
 * - **Pi** needs Lotsman's Pi extension, which gets the rule in its environment (`pi-extension/extension.ts`).
 *
 * **This writes `_meta`, it reads none** (guardrail 4), and no file of an agent or a project is written.
 * It is scope, not permission (guardrail 1): it says what starts, and every tool call is still asked about.
 */

import type { Meta } from '@lotsman/acp';

import { CLAUDE_COMMAND } from './claude.ts';
import { OPENCODE_COMMAND } from './opencode.ts';
import { ownMcpServers, parseJsonc, piHasExtension } from './own-mcp-files.ts';
import { PI_COMMAND } from './pi.ts';
import type { AgentCommand } from './stdio.ts';

/** What an agent's own files may start in one session. */
export interface McpHold {
  /** Whether the agent's own servers start at all. */
  readonly own: boolean;
  /** Names Lotsman decides about: never started from a file. */
  readonly ours: readonly string[];
  /** Those among them that are switched off for this session. */
  readonly off: readonly string[];
  /** The names in the agent's files, for an agent that cannot be told "none at all" (`own` false). */
  readonly named: readonly string[];
}

/** Nothing but the list: for a helper session that needs no tool (naming, asking for the options). */
export function onlyTheList(agent: AgentCommand, cwd: string): McpHold {
  return { own: false, ours: [], off: [], named: ownMcpServers(agent, cwd).map(({ name }) => name) };
}

/** The agents whose own servers Lotsman knows how to keep from starting. */
export const OWN_MCP_AGENTS: readonly string[] = [CLAUDE_COMMAND.id, OPENCODE_COMMAND.id, PI_COMMAND.id];

export function holdsOwnMcp(agentId: string): boolean {
  return OWN_MCP_AGENTS.includes(agentId);
}

/** Whether the agent here keeps to it: Pi does only through Lotsman's extension. */
export function canHoldOwnMcp(agentId: string): boolean {
  return holdsOwnMcp(agentId) && (agentId !== PI_COMMAND.id || piHasExtension());
}

const MARK = '@';

/**
 * The name under which "this agent's own servers" stand in a session's list of servers, beside the real
 * names, so that the card, the record, a move and a child's start treat them like any other. No server can
 * have it: a server's name starts with a letter or a digit.
 */
export function ownMcpMark(agentId: string): string {
  return `${MARK}${agentId}`;
}

/** The agent a mark stands for, or `null` for an ordinary server name. */
export function markedAgent(name: string): string | null {
  return name.startsWith(MARK) ? name.slice(MARK.length) : null;
}

/** `names` without the marks of other agents: they say nothing about a session of this one. */
export function namesFor(agentId: string, names: readonly string[]): string[] {
  return names.filter((name) => (markedAgent(name) ?? agentId) === agentId);
}

/** A server name the host decides about; not `offered`: switched off for good, so no session has it. */
export interface KnownMcp {
  readonly name: string;
  readonly offered: boolean;
}

/**
 * What the agent's files may start in a session that is handed `list`.
 *
 * `on` are the names the session has switched on, marks included; `null` is one from before ADR 0052, which
 * has every server. A name on the list is never off: whoever put it there said so.
 */
export function mcpHoldOf(input: {
  readonly agentId: string;
  readonly on: ReadonlySet<string> | null;
  readonly list: readonly string[];
  readonly known: readonly KnownMcp[];
  /** The names in the agent's files; asked for only when they matter. */
  readonly named: () => readonly string[];
}): McpHold {
  const { agentId, on, list, known } = input;
  const own = on === null || !holdsOwnMcp(agentId) || on.has(ownMcpMark(agentId));
  const off = known
    .filter(({ name, offered }) => !list.includes(name) && (!offered || (on !== null && !on.has(name))))
    .map(({ name }) => name);
  return { own, off, ours: [...new Set([...list, ...off])], named: own ? [] : input.named() };
}

/** The `_meta` a session call carries for this agent, or `undefined` when there is nothing to say. */
export function mcpHoldMeta(agentId: string, hold: McpHold): Meta | undefined {
  if (agentId !== CLAUDE_COMMAND.id) return undefined;
  if (!hold.own)
    return {
      claudeCode: { options: { strictMcpConfig: true, settings: { disableClaudeAiConnectors: true } } },
    };
  if (hold.off.length === 0) return undefined;
  const deniedMcpServers = hold.off.map((serverName) => ({ serverName }));
  return { claudeCode: { options: { settings: { deniedMcpServers } } } };
}

const OPENCODE_CONTENT_ENV = 'OPENCODE_CONFIG_CONTENT';

/** The variable the Pi extension reads the rule from. */
export const PI_OWN_MCP_ENV = 'LOTSMAN_MCP_OWN';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The person's own layer, if they set one, stays. One opencode itself could not read is replaced. */
function opencodeLayer(existing: string | undefined, hold: McpHold): string {
  let layer: Record<string, unknown> = {};
  try {
    layer = existing ? record(parseJsonc(existing)) : {};
  } catch {
    layer = {};
  }
  const names = [...new Set([...hold.ours, ...(hold.own ? [] : hold.named)])];
  const off = (how: object) =>
    Object.fromEntries(names.map((name) => [name, { type: 'local', command: ['true'], ...how }]));
  // The v1 spelling, since opencode 1.x reads only that one and 2.x both, unless the layer uses the new one.
  const mcp = record(layer['mcp']);
  const servers = record(mcp['servers']);
  const held =
    Object.keys(servers).length > 0
      ? { ...mcp, servers: { ...servers, ...off({ disabled: true }) } }
      : { ...mcp, ...off({ enabled: false }) };
  const before = Array.isArray(layer['policies']) ? layer['policies'] : [];
  const rule = (resource: string, effect: string) => ({ action: 'mcp.use', resource, effect });
  return JSON.stringify({
    ...layer,
    mcp: held,
    // The last match wins. A policy also covers the session's own list, so its names are let through.
    ...(hold.own
      ? {}
      : { policies: [...before, rule('*', 'deny'), ...hold.ours.map((name) => rule(name, 'allow'))] }),
  });
}

/** `command` with the rule in its environment, for an agent that takes it when it starts. */
export function withMcpHold(
  command: AgentCommand,
  hold: McpHold,
  inherited: Readonly<Record<string, string | undefined>> = process.env,
): AgentCommand {
  if (hold.own && hold.ours.length === 0) return command;
  if (command.id === OPENCODE_COMMAND.id) {
    const existing = command.env?.[OPENCODE_CONTENT_ENV] ?? inherited[OPENCODE_CONTENT_ENV];
    return { ...command, env: { ...command.env, [OPENCODE_CONTENT_ENV]: opencodeLayer(existing, hold) } };
  }
  if (command.id === PI_COMMAND.id) {
    const rule = JSON.stringify({ start: hold.own, without: hold.ours });
    return { ...command, env: { ...command.env, [PI_OWN_MCP_ENV]: rule } };
  }
  return command;
}

/**
 * What of a session's servers an agent process keeps as it was started, or `null` when a session call can
 * change all of it. Two lists that differ need a new process.
 */
export function mcpFixedAtStart(
  agentId: string,
  names: readonly string[],
  cwd: string | null,
): string[] | null {
  if (agentId === PI_COMMAND.id) return [...names];
  if (agentId !== OPENCODE_COMMAND.id) return null;
  // Its files are looked up from the folder, so the names in them belong to it.
  return names.includes(ownMcpMark(agentId)) ? [ownMcpMark(agentId)] : [`not in ${cwd ?? ''}`];
}
