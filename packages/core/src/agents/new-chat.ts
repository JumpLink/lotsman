/**
 * Which agents a new chat can start on — pure over the same facts `resolveDefault` reads.
 *
 * The first entry is the default (the saved setting, else the person's own install, else the bundled
 * copy; ADR 0038), so a person who never touches the picker gets exactly what they got before it existed. The
 * others are every other detected launcher, once each: an agent that is not found is not offered, because
 * a choice that can only fail on the first prompt is worse than none. A picker with one entry is not
 * shown at all (`needsPicker`).
 */

import { LAUNCHERS } from './launcher.ts';
import { resolveDefault, type ResolveContext, type ResolvedSource } from './resolve.ts';
import type { AgentChoice } from './choice.ts';

export interface NewChatAgent {
  readonly id: string;
  readonly source: ResolvedSource;
  /** A short name for a phone-wide row, not the launcher's command line. */
  readonly label: string;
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
  return list;
}

/** A picker only means something when there is more than one place to start. */
export function needsPicker(agents: readonly NewChatAgent[]): boolean {
  return agents.length > 1;
}
