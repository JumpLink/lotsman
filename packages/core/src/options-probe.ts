/**
 * Ask an agent what it offers without a chat (#433 stage 1b): `initialize`, `session/new`, keep the
 * options, `session/close` where advertised, end the process. No prompt is sent, so no turn runs and
 * nothing is billed. Every permission request is refused and no MCP server is passed.
 */
import { mkdirSync } from 'node:fs';

import { DENY_EVERYTHING } from '@lotsman/acp/gate';
import type { SessionConfigOption } from '@lotsman/acp/types';

import { agentVersion } from './agents/agent-version.ts';
import { adapterSetupFor } from './agents/host-agents.ts';
import type { NewChatAgent } from './agents/new-chat.ts';
import { onlyTheList } from './agents/own-mcp.ts';
import { resolveRecorded, type ResolveContext, type ResolvedAgent } from './agents/resolve.ts';
import { whichAsync, type AgentCommand } from './agents/stdio.ts';
import { sanitizeCachedOptions, type ProbeStore } from './config-cache.ts';
import type { HostLimits } from './limits/host-limits.ts';
import { openAgent, type AgentHandle } from './run.ts';
import { sessionMeta, type SessionMeta } from './session-meta.ts';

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
  /** Ask whatever the entry says: the adapter was just installed or updated. */
  readonly force?: boolean;
  /** Ends the probe and its process, for an app that is quitting. */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Start it with nothing of the person's (ADR 0062): also a look runs an agent's hooks. */
  readonly limits?: HostLimits;
  readonly open?: typeof openAgent;
  /** Why a probe failed. */
  readonly log?: (line: string) => void;
}

export type ProbeOutcome = 'current' | 'stored' | 'failed';

/** Never throws. A failure leaves the entry as it was, so the next start asks again. */
export async function refreshAgentOptions(probe: OptionsProbe): Promise<ProbeOutcome> {
  try {
    if (!probe.force && !needsProbe(probe.store.probed(probe.agentId), probe.version)) return 'current';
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

function askOptions(probe: OptionsProbe): Promise<SessionConfigOption[]> {
  return withThrowawayAgent(probe, async (client, meta) => {
    const answer = await client.newSession({ cwd: probe.cwd, mcpServers: [], ...meta });
    // The answer is what was wanted: a refused close only means the process end does the closing.
    if (client.supportsCloseSession) {
      await client.closeSession({ sessionId: answer.sessionId }).catch(() => undefined);
    }
    return sanitizeCachedOptions(answer.configOptions) ?? [];
  });
}

export interface ThrowawayAgent {
  readonly command: AgentCommand;
  /** The folder its session would run in. */
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** See `OptionsProbe.limits`. */
  readonly limits?: HostLimits;
  readonly open?: typeof openAgent;
  /** See `OpenAgentOptions.whileUpdating`. */
  readonly whileUpdating?: boolean;
}

/**
 * Start an agent, shake hands, do `work` and end the process, whatever happens. Every permission request
 * is refused. `meta` belongs into a session it opens. Rejects with what went wrong, a timeout and a stop included.
 */
export async function withThrowawayAgent<T>(
  agent: ThrowawayAgent,
  work: (client: AgentHandle['client'], meta: SessionMeta) => Promise<T>,
): Promise<T> {
  if (agent.signal?.aborted) throw new Error('stopped');
  let kill: (() => void | Promise<void>) | null = null;
  // Called once, by whoever gets there first; everybody waits for the same end.
  let killing: Promise<void> | null = null;
  const reap = (): Promise<void> => (killing ??= Promise.resolve(kill?.()));
  let handle: AgentHandle | null = null;
  let stopped = false;
  let stop: (reason: Error) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    stop = (reason) => {
      stopped = true;
      if (kill) void reap();
      reject(reason);
    };
  });
  const abort = (): void => stop(new Error('stopped'));
  agent.signal?.addEventListener('abort', abort);
  const timer = setTimeout(() => stop(new Error('timed out')), agent.timeoutMs ?? PROBE_TIMEOUT_MS);

  // It asks for a list and ends: none of the agent's own servers has to start for that.
  const { limits } = agent;
  const hold = limits ? undefined : onlyTheList(agent.command, agent.cwd);
  const run = async (): Promise<T> => {
    handle = await (agent.open ?? openAgent)({
      command: agent.command,
      gate: DENY_EVERYTHING,
      ...(agent.whileUpdating ? { whileUpdating: true } : {}),
      ...(hold ? { mcpHold: hold } : {}),
      ...(limits ? { limited: { limits, servers: [], allow: () => false } } : {}),
      onSpawn: (close) => {
        kill = close;
        if (stopped) void reap();
      },
    });
    return work(handle.client, sessionMeta(agent.command.id, { hold, limited: limits ? [] : undefined }));
  };

  try {
    return await Promise.race([run(), interrupted]);
  } finally {
    clearTimeout(timer);
    agent.signal?.removeEventListener('abort', abort);
    // With no handle yet (stopped or refused during `initialize`) the spawn closer waits for the process.
    const opened = handle as AgentHandle | null;
    await (opened ? opened.close() : reap());
  }
}

export interface VersionLookup {
  readonly version?: typeof agentVersion;
  readonly which?: typeof whichAsync;
}

/**
 * The key a probe's entry is compared by: the adapter's version, with the agent's own beside it where the
 * adapter has a separate program (`pi` for `pi-acp`, `claude` for `claude-agent-acp`), whose update is
 * what brings new models. `null` when a part that is installed does not tell, so that one failed
 * `--version` does not read as a change now and another one at the next start.
 */
export async function agentVersionKey(
  agent: ResolvedAgent,
  context: ResolveContext,
  { version = agentVersion, which = whichAsync }: VersionLookup = {},
): Promise<string | null> {
  if (agent.source === 'bundled') return agent.version;
  const path = context.detections.find((entry) => entry.id === agent.command.id)?.path;
  if (!path) return null;
  const adapter = await version(agent.command, path);
  if (adapter === null) return null;
  const companion = adapterSetupFor(agent.command.id)?.companion;
  const companionPath = companion ? await which(companion) : null;
  if (!companion || !companionPath) return adapter;
  const own = await version({ ...agent.command, program: companion }, companionPath);
  return own === null ? null : `${adapter}, ${companion} ${own}`;
}

export interface OptionsSweep extends VersionLookup {
  /** The agents a new chat can start on. */
  readonly agents: readonly NewChatAgent[];
  readonly context: () => Promise<ResolveContext>;
  readonly store: ProbeStore;
  /** The `session/new` folder, made when missing. */
  readonly cwd: string;
  /** See `OptionsProbe.force`. */
  readonly force?: boolean;
  /** See `OptionsProbe.limits`. */
  readonly limits?: HostLimits;
  /** Stops the sweep, its lookups included. */
  readonly signal?: AbortSignal;
  /** An entry was written. */
  readonly changed: () => void;
  readonly open?: typeof openAgent;
  readonly log?: (line: string) => void;
}

/** `work`, or a rejection as soon as `signal` aborts; what `work` does later is ignored. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error('stopped'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Probe the agents one at a time, each resolved as a chat resolves it. Never throws. */
export async function probeAgentOptions(sweep: OptionsSweep): Promise<void> {
  const { signal, log, open } = sweep;
  try {
    mkdirSync(sweep.cwd, { recursive: true, mode: 0o700 });
    const context = await unlessAborted(sweep.context(), signal);
    for (const { id, source } of sweep.agents) {
      const resolution = resolveRecorded(id, source, context);
      if (!('agent' in resolution)) continue;
      const version = await unlessAborted(agentVersionKey(resolution.agent, context, sweep), signal);
      const outcome = await refreshAgentOptions({
        agentId: id,
        version,
        command: resolution.agent.command,
        cwd: sweep.cwd,
        store: sweep.store,
        ...(sweep.force ? { force: true } : {}),
        ...(sweep.limits ? { limits: sweep.limits } : {}),
        ...(signal ? { signal } : {}),
        ...(open ? { open } : {}),
        ...(log ? { log } : {}),
      });
      if (outcome === 'stored') sweep.changed();
    }
  } catch (error) {
    if (signal?.aborted) return;
    log?.(`lotsman: the options probe stopped — ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface OptionsProber {
  /** Queue a sweep over `agents`, behind whatever runs. Never rejects. */
  probe(agents: readonly NewChatAgent[], how?: { readonly force?: boolean }): Promise<void>;
  /** For a quit: end the running probe and its process, drop what waits, take nothing more. */
  stop(): Promise<void>;
}

/** The one queue every probe of an app goes through: one agent process at a time, one way to stop. */
export function optionsProber(base: Omit<OptionsSweep, 'agents' | 'force' | 'signal'>): OptionsProber {
  const stopped = new AbortController();
  let last: Promise<void> = Promise.resolve();
  return {
    probe: (agents, how) => {
      last = last.then(() =>
        stopped.signal.aborted
          ? undefined
          : probeAgentOptions({
              ...base,
              agents,
              signal: stopped.signal,
              ...(how?.force ? { force: true } : {}),
            }),
      );
      return last;
    },
    stop: () => {
      stopped.abort();
      return last;
    },
  };
}
