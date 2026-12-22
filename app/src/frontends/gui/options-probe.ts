/**
 * Run the options probe (#433 stage 1b) over the agents a new chat can start on, one at a time. The
 * decision and the ACP exchange are `@lotsman/core`'s; this resolves each agent as a chat does.
 */
import { mkdirSync } from 'node:fs';

import {
  adapterSetupFor,
  agentVersion,
  refreshAgentOptions,
  resolveRecorded,
  whichAsync,
  type NewChatAgent,
  type ProbeStore,
  type ResolveContext,
  type ResolvedAgent,
} from '@lotsman/core';

export interface OptionsProbeHost {
  readonly agents: readonly NewChatAgent[];
  readonly context: () => Promise<ResolveContext>;
  readonly store: ProbeStore;
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** An entry was written: the card on screen is drawn again. */
  readonly changed: () => void;
}

/**
 * The adapter's version, with the agent's own beside it where the adapter runs a separate program
 * (`pi-acp` starts `pi`, whose update is what brings new models). `null` when neither tells.
 */
async function versionOf(agent: ResolvedAgent, context: ResolveContext): Promise<string | null> {
  if (agent.source === 'bundled') return agent.version;
  const path = context.detections.find((entry) => entry.id === agent.command.id)?.path;
  if (!path) return null;
  const versions = [await agentVersion(agent.command, path)];
  const companion = adapterSetupFor(agent.command.id)?.companion;
  const companionPath = companion ? await whichAsync(companion) : null;
  if (companion && companionPath) {
    const own = await agentVersion({ ...agent.command, program: companion }, companionPath);
    versions.push(own === null ? null : `${companion} ${own}`);
  }
  const known = versions.filter((version) => version !== null);
  return known.length > 0 ? known.join(', ') : null;
}

export async function probeAgentOptions(host: OptionsProbeHost): Promise<void> {
  const log = (line: string): void => console.log(line);
  try {
    mkdirSync(host.cwd, { recursive: true, mode: 0o700 });
    const context = await host.context();
    for (const { id, source } of host.agents) {
      if (host.signal.aborted) return;
      const resolution = resolveRecorded(id, source, context);
      if (!('agent' in resolution)) continue;
      const outcome = await refreshAgentOptions({
        agentId: id,
        version: await versionOf(resolution.agent, context),
        command: resolution.agent.command,
        cwd: host.cwd,
        store: host.store,
        signal: host.signal,
        log,
      });
      if (outcome === 'stored') host.changed();
    }
  } catch (error) {
    log(`lotsman: the options probe stopped — ${error instanceof Error ? error.message : String(error)}`);
  }
}
