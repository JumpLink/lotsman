/**
 * Which agents a host with limits offers (ADR 0062): every one a new chat could start on that can be held, and
 * the others with the sentence why not. `openAgent` asks the same question again before it starts one, so a
 * host that names an agent itself gets the same answer.
 */

import { agentVersion } from '../agents/agent-version.ts';
import { BUNDLED_AGENTS } from '../agents/catalog.ts';
import { STAND_IN_AGENT_ID } from '../agents/dev-agent.ts';
import { adapterSetupFor } from '../agents/host-agents.ts';
import { LAUNCHERS } from '../agents/launcher.ts';
import { agentLabel, newChatAgents, withAccounts, type NewChatAgent } from '../agents/new-chat.ts';
import type { AgentChoice } from '../agents/choice.ts';
import { PI_COMMAND } from '../agents/pi.ts';
import type { ResolveContext } from '../agents/resolve.ts';
import { currentSandboxFacts, isSandboxed } from '../agents/sandbox.ts';
import { whichAsync, type AgentCommand } from '../agents/stdio.ts';
import { limitProblem } from './host-limits.ts';

/** An agent that is there and not offered. */
export interface NotOffered {
  readonly id: string;
  readonly label: string;
  /** A sentence for the person. */
  readonly reason: string;
}

export interface LimitLookup {
  readonly version?: typeof agentVersion;
  readonly which?: typeof whichAsync;
  readonly sandboxed?: () => boolean;
}

/** Why the agent `command` starts cannot be held, or `null`. Looks at the program that is installed now. */
export async function limitProblemOf(
  command: AgentCommand,
  lookup: LimitLookup = {},
): Promise<string | null> {
  const { version = agentVersion, which = whichAsync } = lookup;
  if (command.id === STAND_IN_AGENT_ID) return null;
  if (command.bundled) {
    const pin = BUNDLED_AGENTS.find(({ id }) => id === command.id)?.version ?? null;
    return limitProblem({ id: command.id, version: pin });
  }
  const acrossSandbox = (lookup.sandboxed ?? (() => isSandboxed(currentSandboxFacts())))();
  if (acrossSandbox) return limitProblem({ id: command.id, version: null, acrossSandbox });
  // Pi's switches are Pi's own; its adapter only passes them on.
  const pi = command.id === PI_COMMAND.id ? adapterSetupFor(command.id)?.companion : undefined;
  const program = pi ?? command.program;
  const path = await which(program);
  const found = path === null ? null : await version({ ...command, program }, path);
  return limitProblem({ id: command.id, version: found });
}

export interface OfferedAgents {
  /** The default first, as `newChatAgents` orders them. */
  readonly agents: readonly NewChatAgent[];
  readonly notOffered: readonly NotOffered[];
}

/** `newChatAgents` for a host with limits. */
export async function offeredUnderLimits(
  context: ResolveContext,
  setting: AgentChoice | null,
  lookup: LimitLookup = {},
): Promise<OfferedAgents> {
  const agents: NewChatAgent[] = [];
  const notOffered: NotOffered[] = [];
  const launchers = context.launchers ?? LAUNCHERS;
  for (const agent of newChatAgents({ ...context, accounts: undefined }, setting)) {
    const { id, source } = agent;
    const command = launchers.find((entry) => entry.id === id);
    const known = command ?? { id, title: id, program: id, args: [] };
    const copy = source === 'bundled' ? { ...known, bundled: true as const } : known;
    const problem = await limitProblemOf(copy, lookup);
    if (problem === null) agents.push(agent);
    else {
      notOffered.push({ id, label: agentLabel(id), reason: problem });
      // The copy the host ships stands behind an own install that cannot be held.
      if (source === 'host' && context.bundledAvailable(id)) agents.push({ ...agent, source: 'bundled' });
    }
  }
  return { agents: withAccounts(agents, context.accounts), notOffered };
}
