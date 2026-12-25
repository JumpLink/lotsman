/**
 * The `_meta` Lotsman writes into `session/new`, `session/load` and `session/resume`. **The only place that
 * builds it**, so that two reasons for it can never overwrite each other:
 *
 * - which MCP servers of the agent's own files stay off (ADR 0052 point 8, `agents/own-mcp.ts`),
 * - what a supervised session is opened with (ADR 0053, `supervised.ts`),
 * - what an embedding host holds every session to (ADR 0062, `limits/agent-limits.ts`).
 *
 * Only the last two bring `settingSources`: in every other session the person's rules, hooks and skills load
 * as ever, and only the servers are chosen. Written for one agent, never read back (guardrail 4).
 */

import { ownMcpOptions, type McpHold } from './agents/own-mcp.ts';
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
    readonly supervised?: boolean;
    /** The host's server names, when its limits hold. */
    readonly limited?: readonly string[] | undefined;
  },
): SessionMeta {
  const options = {
    ...(about.hold ? ownMcpOptions(agentId, about.hold) : {}),
    // Last: nothing takes back what a supervised session is held to.
    ...(about.supervised ? supervisedOptions(agentId) : {}),
    ...(about.limited ? limitOptions(agentId, about.limited) : {}),
  };
  return Object.keys(options).length > 0 ? { _meta: { claudeCode: { options } } } : {};
}
