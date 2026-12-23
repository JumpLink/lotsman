/**
 * Which agents a new chat can start on — pure over the same facts `resolveDefault` reads.
 *
 * The first entry is the default (the saved setting, else the person's own install, else the bundled
 * copy; ADR 0038), so a person who never touches the picker gets exactly what they got before it existed. The
 * others are every other detected launcher, once each: an agent that is not found is not offered, because
 * a choice that can only fail on the first prompt is worse than none. A picker with one entry is not
 * shown at all (`needsPicker`). An agent's further accounts follow it, each as an entry of its own.
 */

import { accountsOf, type AgentAccounts } from './accounts.ts';
import { LAUNCHERS } from './launcher.ts';
import { resolveDefault, type ResolveContext, type ResolvedSource } from './resolve.ts';
import type { AgentChoice } from './choice.ts';

export interface NewChatAgent {
  readonly id: string;
  readonly source: ResolvedSource;
  /** A short name for a phone-wide row, not the launcher's command line. */
  readonly label: string;
  /** One of the agent's further accounts (ADR 0056). Absent: the agent's own login. */
  readonly account?: string;
}

/** Short names for the picker; an unknown launcher id is shown as it is. */
const SHORT_NAMES: Readonly<Record<string, string>> = {
  opencode: 'OpenCode',
  claude: 'Claude Code',
  pi: 'Pi',
};

/** The short name of a launcher, for a row or a spoken summary. */
export function agentLabel(id: string): string {
  return SHORT_NAMES[id] ?? id;
}

/** The same with the name the person gave one of its further accounts. */
export function newChatLabel(id: string, accountName?: string): string {
  return accountName === undefined ? agentLabel(id) : `${agentLabel(id)} · ${accountName}`;
}

export function newChatAgents(context: ResolveContext, setting: AgentChoice | null): NewChatAgent[] {
  const label = agentLabel;
  const list: NewChatAgent[] = [];
  const first = resolveDefault(context, setting);
  if (first) list.push({ id: first.command.id, source: first.source, label: label(first.command.id) });
  for (const detection of context.detections) {
    if (detection.source === 'none' || list.some((entry) => entry.id === detection.id)) continue;
    if (!(context.launchers ?? LAUNCHERS).some((entry) => entry.id === detection.id)) continue;
    list.push({ id: detection.id, source: detection.source, label: label(detection.id) });
  }
  return withAccounts(list, context.accounts);
}

/** The agents a surface offers: a list, or what looks them up, when an account may come or go meanwhile. */
export type NewChatAgents = readonly NewChatAgent[] | (() => readonly NewChatAgent[]);

export const agentsNow = (agents: NewChatAgents | undefined): readonly NewChatAgent[] =>
  typeof agents === 'function' ? agents() : (agents ?? []);

/** `list` with the further accounts of each agent behind it. A bundled copy keeps one login of its own. */
export function withAccounts(
  list: readonly NewChatAgent[],
  accounts: AgentAccounts | undefined,
): NewChatAgent[] {
  return list.flatMap((entry) => [
    entry,
    ...(entry.source === 'host' ? accountsOf(accounts, entry.id) : []).map(({ id, name }) => ({
      ...entry,
      label: `${entry.label} · ${name}`,
      account: id,
    })),
  ]);
}

/** The agents of `list`, each once, on their own login. */
export function withoutAccounts(list: readonly NewChatAgent[]): NewChatAgent[] {
  return list.filter((entry) => entry.account === undefined);
}

/** Where a named agent is in `list`; `-1` when it is not offered. Without a source, any copy will do. */
export function findNewChatAgent(
  list: readonly NewChatAgent[],
  agent: { readonly id: string; readonly source?: ResolvedSource; readonly account?: string },
): number {
  const same = (entry: NewChatAgent) => entry.id === agent.id && entry.account === agent.account;
  const exact = list.findIndex((entry) => same(entry) && entry.source === agent.source);
  return exact >= 0 ? exact : list.findIndex(same);
}

/** A picker only means something when there is more than one place to start. */
export function needsPicker(agents: readonly NewChatAgent[]): boolean {
  return agents.length > 1;
}
