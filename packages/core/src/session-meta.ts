/**
 * The `_meta` Lotsman writes into `session/new`, `session/load` and `session/resume`. **The only place that
 * builds it**, so that two reasons for it can never overwrite each other:
 *
 * - which MCP servers of the agent's own files stay off (ADR 0052 point 8, `agents/own-mcp.ts`),
 * - that the tool that shows a fragment needs no question (ADR 0065 point 1.8),
 * - what a supervised session is opened with (ADR 0053, `supervised.ts`),
 * - what an embedding host holds every session to (ADR 0062, `limits/agent-limits.ts`).
 *
 * Only the last two bring `settingSources`: in every other session the person's rules, hooks and skills load
 * as ever, and only the servers are chosen. Written for one agent, never read back (guardrail 4).
 */

import { ownMcpOptions, type McpHold } from './agents/own-mcp.ts';
import { CLAUDE_COMMAND } from './agents/claude.ts';
import type { ShowTool } from './fragment/calls.ts';
import { limitOptions } from './limits/agent-limits.ts';
import { supervisedOptions } from './supervised.ts';

/** Spread into the parameters of a session call; empty when there is nothing to say. */
export interface SessionMeta {
  readonly _meta?: Record<string, unknown>;
}

export function sessionMeta(
  agentId: string,
  about: {
    readonly hold?: McpHold | undefined;
    /** The tool that shows a fragment, when the session has it. */
    readonly show?: Pick<ShowTool, 'server' | 'tool'> | undefined;
    readonly supervised?: boolean;
    /** The host's server names, when its limits hold. */
    readonly limited?: readonly string[] | undefined;
  },
): SessionMeta {
  const options = {
    ...(about.hold ? ownMcpOptions(agentId, about.hold) : {}),
    ...(about.show ? showOptions(agentId, about.show) : {}),
    // Last: nothing takes back what a supervised session is held to.
    ...(about.supervised ? supervisedOptions(agentId) : {}),
    ...(about.limited ? limitOptions(agentId, about.limited) : {}),
  };
  return Object.keys(options).length > 0 ? { _meta: { claudeCode: { options } } } : {};
}

/**
 * Claude Code asks before each call of a tool it has no rule for, in Manual. This one tool only checks its
 * input, so there is nothing to ask about. By its whole name: every other tool of the same server is asked for as
 * before (`scripts/probes/acp-show.mjs` measures both). It is an option of this session, not a stored grant.
 */
function showOptions(agentId: string, { server, tool }: Pick<ShowTool, 'server' | 'tool'>) {
  return agentId === CLAUDE_COMMAND.id ? { allowedTools: [`mcp__${server}__${tool}`] } : {};
}
