/**
 * The agents and models somebody chose, as they arrive on another device (ADR 0070, point 12). Pure.
 *
 * What this device has not got is left out and named. Which models an agent offers is known only once it ran here; until
 * then the choice is taken, and the chat itself says when the agent has no such model (`unofferedSentence`).
 */

import { agentLabel, type AgentChoice, type NewSessionMemory, type WantedOptions } from '@lotsman/core';

import type { Settings } from './settings.ts';

/** The agents of this device. */
export interface AgentsHere {
  /** The agent as it is installed here, of that source where there are two; `null`: not at all. */
  find(id: string, source?: string): AgentChoice | null;
  /** `false` only when the agent is known not to offer that model. */
  offers(id: string, model: string): boolean;
}

export type AgentSettings = Partial<
  Pick<Settings, 'agent' | 'newChat' | 'naming' | 'memoryAgent' | 'contextLimits' | 'agentMcp'>
>;

/** `settings` as far as this device has the agents and models in it, and the names of the others. */
export function fitAgents<T extends AgentSettings>(
  settings: T,
  here: AgentsHere,
): { settings: T; notHere: string[] } {
  const notHere = new Set<string>();
  const has = (id: string): boolean => {
    const isHere = here.find(id) !== null;
    if (!isHere) notHere.add(agentLabel(id));
    return isHere;
  };
  const offers = (id: string, model: string | undefined): boolean => {
    const isOffered = model === undefined || here.offers(id, model);
    if (!isOffered) notHere.add(`${agentLabel(id)}: ${model}`);
    return isOffered;
  };
  const ofAgents = <V>(record: Readonly<Record<string, V>>): Record<string, V> | undefined => {
    const kept = Object.entries(record).filter(([id]) => has(id));
    return kept.length > 0 ? Object.fromEntries(kept) : undefined;
  };

  const { agent, newChat, naming, memoryAgent, contextLimits, agentMcp, ...others } = settings;
  const found = agent && has(agent.id) ? here.find(agent.id, agent.source) : undefined;
  const memory = newChat && fitMemory(newChat, here, has, offers);
  const isNamer = naming && (isNoAgent(naming.agent) || has(naming.agent));
  const isNamed = isNamer && offers(naming.agent, 'model' in naming ? naming.model : undefined);
  const isSearcher =
    memoryAgent &&
    (memoryAgent.agent === undefined ||
      (has(memoryAgent.agent) && offers(memoryAgent.agent, memoryAgent.model)));
  const fitting: AgentSettings = {
    agent: found,
    newChat: memory,
    naming: isNamed ? naming : undefined,
    memoryAgent: isSearcher ? memoryAgent : undefined,
    contextLimits: contextLimits && ofAgents(contextLimits),
    agentMcp: agentMcp && ofAgents(agentMcp),
  } as AgentSettings;
  const kept = Object.entries(fitting).filter(([, value]) => value !== undefined && value !== null);
  return { settings: { ...others, ...Object.fromEntries(kept) } as T, notHere: [...notHere] };
}

/** Values of `naming.agent` that are no agent. */
const isNoAgent = (id: string): boolean => id === 'session' || id === 'off';

function fitMemory(
  { agent, byAgent = {} }: NewSessionMemory,
  here: AgentsHere,
  has: (id: string) => boolean,
  offers: (id: string, model: string | undefined) => boolean,
): NewSessionMemory | undefined {
  const last = agent && has(agent.id) ? here.find(agent.id, agent.source) : null;
  // The effort belongs to the model: with another one it would say something else.
  const wanted = Object.entries(byAgent).filter(([id, { model }]) => has(id) && offers(id, model));
  if (!last && wanted.length === 0) return undefined;
  return {
    ...(last ? { agent: last } : {}),
    ...(wanted.length > 0 ? { byAgent: Object.fromEntries(wanted) } : {}),
  };
}

/** What New Chat starts on without the account, which belongs to its device (ADR 0056). */
export function memoryThatTravels({ agent, byAgent }: NewSessionMemory): NewSessionMemory {
  return {
    ...(agent ? { agent: { id: agent.id, source: agent.source } } : {}),
    ...(byAgent ? { byAgent } : {}),
  };
}

/** `incoming` over `current`: an agent it does not name keeps its model. */
export function mergeMemory(
  current: NewSessionMemory | undefined,
  incoming: NewSessionMemory,
): NewSessionMemory {
  const byAgent = { ...current?.byAgent, ...incoming.byAgent };
  // The same agent goes on with the account it has here.
  const agent =
    incoming.agent && incoming.agent.id !== current?.agent?.id
      ? incoming.agent
      : (current?.agent ?? incoming.agent);
  return { ...(agent ? { agent } : {}), ...(Object.keys(byAgent).length > 0 ? { byAgent } : {}) };
}

/** "Claude Code · opus · high" */
export const wantedWords = (id: string, { model, effort }: WantedOptions = {}): string =>
  [agentLabel(id), model, effort].filter((part) => part !== undefined).join(' · ');
