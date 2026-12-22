/**
 * Ask an agent what it offers without a chat (#433 stage 1b): `initialize`, `session/new`, keep the
 * options, `session/close` where advertised, end the process. No prompt is sent, so no turn runs and
 * nothing is billed. Every permission request is refused and no MCP server is passed.
 */
import { DENY_EVERYTHING } from '@lotsman/acp/gate';
import type { SessionConfigOption } from '@lotsman/acp/types';

import type { AgentCommand } from './agents/stdio.ts';
import { sanitizeCachedOptions, type ProbeStore } from './config-cache.ts';
import { openAgent, type AgentHandle } from './run.ts';

/** The most a probe takes, from spawn to the answer of `session/close`. */
export const PROBE_TIMEOUT_MS = 60_000;

/**
 * Whether to ask: there is no entry, or a different agent version wrote it. An agent whose version
 * cannot be told is asked once only, since there is nothing to compare afterwards.
 */
export function needsProbe(
  entry: { readonly version: string | null } | null,
  version: string | null,
): boolean {
  return entry === null || (version !== null && entry.version !== version);
}

export interface OptionsProbe {
  readonly agentId: string;
  /** What `agentVersion` says about the program `command` starts. */
  readonly version: string | null;
  readonly command: AgentCommand;
  /** The `session/new` folder. Lotsman's own, so an agent that records sessions files nothing elsewhere. */
  readonly cwd: string;
  readonly store: ProbeStore;
  /** Ends the probe and its process, for an app that is quitting. */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly open?: typeof openAgent;
  /** Why a probe failed. */
  readonly log?: (line: string) => void;
}

export type ProbeOutcome = 'current' | 'stored' | 'failed';

/** Never throws. A failure leaves the entry as it was, so the next start asks again. */
export async function refreshAgentOptions(probe: OptionsProbe): Promise<ProbeOutcome> {
  try {
    if (!needsProbe(probe.store.probed(probe.agentId), probe.version)) return 'current';
    const options = await askOptions(probe);
    probe.store.writeProbed(probe.agentId, options, probe.version);
    return 'stored';
  } catch (error) {
    probe.log?.(
      `lotsman: could not ask ${probe.agentId} for its options — ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'failed';
  }
}

async function askOptions(probe: OptionsProbe): Promise<SessionConfigOption[]> {
  if (probe.signal?.aborted) throw new Error('stopped');
  let kill: (() => void) | null = null;
  let handle: AgentHandle | null = null;
  let stopped = false;
  let stop: (reason: Error) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    stop = (reason) => {
      stopped = true;
      kill?.();
      reject(reason);
    };
  });
  const abort = (): void => stop(new Error('stopped'));
  probe.signal?.addEventListener('abort', abort);
  const timer = setTimeout(() => stop(new Error('timed out')), probe.timeoutMs ?? PROBE_TIMEOUT_MS);

  const work = async (): Promise<SessionConfigOption[]> => {
    handle = await (probe.open ?? openAgent)({
      command: probe.command,
      gate: DENY_EVERYTHING,
      onSpawn: (close) => {
        kill = close;
        if (stopped) close();
      },
    });
    const { client } = handle;
    const answer = await client.newSession({ cwd: probe.cwd, mcpServers: [] });
    // The answer is what was wanted: a refused close only means the process end does the closing.
    if (client.supportsCloseSession) {
      await client.closeSession({ sessionId: answer.sessionId }).catch(() => undefined);
    }
    return sanitizeCachedOptions(answer.configOptions) ?? [];
  };

  try {
    return await Promise.race([work(), interrupted]);
  } finally {
    clearTimeout(timer);
    probe.signal?.removeEventListener('abort', abort);
    await (handle as AgentHandle | null)?.close();
  }
}
