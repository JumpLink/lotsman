/**
 * The session runner: the three steps every command that talks to an agent performs.
 *
 * Start the process, shake hands, get out of the way. Everything protocol-shaped lives in
 * `@lotsman/acp`; everything decision-shaped lives in the `ClientGate` the caller passes in. What
 * is left here is the part that is *only* true of lotsman: which launcher, which working
 * directory, and what to do when the agent says it needs a login.
 *
 * The `finally` blocks are the reason this file exists as a unit. An ACP agent is a child process
 * with a model behind it; leaking one means a leaked process and a leaked session, and the second
 * `lotsman start` then fails for a reason nobody can reconstruct.
 */

import {
  AcpClient,
  isAuthRequired,
  type ClientGate,
  type McpServer,
  type SessionNotification,
  type StopReason,
} from '@lotsman/acp';

import { promptBlocks, type PromptImage } from './prompt-images.ts';
import { classifyAuthMethods } from '@lotsman/acp/gate';

import { trackAgent } from './agents/agent-group.ts';
import { withMcpHold, type McpHold } from './agents/own-mcp.ts';
import { serversFor } from './agents/flatpak-self.ts';
import { currentSandboxFacts, runsOnHost } from './agents/sandbox.ts';
import { nextAgentScope } from './agents/scope.ts';
import { sessionTmpFolder, withSessionTmp, type SessionTmpFolder } from './agents/session-tmp.ts';
import { StdioChannel, type AgentCommand } from './agents/stdio.ts';
import { acpTraceSink } from './acp-trace.ts';
import { limitedCommand, serversAtStart } from './limits/agent-limits.ts';
import { heldServers, LimitsError, type HostLimits } from './limits/host-limits.ts';
import { limitProblemOf } from './limits/offered.ts';
import { HostToolRelay, type RelayGate } from './limits/relay.ts';
import { channelTransport, tracedTransport } from '@lotsman/acp/transport';
import { describeAuthMethods } from './auth.ts';
import { AUTH_COMMAND, AuthRequiredError } from './failure.ts';

export interface AgentHandle {
  client: AcpClient;
  /** Stderr from the agent, already split into lines. */
  readonly logLines: string[];
  /** Name and version the agent reported, for `lotsman start`'s first line. */
  readonly agentInfo: string;
  /** The id of its processes (`agent-group.ts`). Absent in a test's handle. */
  readonly agentGroup?: string;
  /**
   * Its temporary folder belongs to this session from now on (`agents/session-tmp.ts`). For a session that is
   * kept: one that was only opened to ask something has none. Absent when the agent has no such folder.
   */
  readonly keepTmpFor?: SessionTmpFolder['keepFor'];
  /** That folder. */
  readonly tmpFolder?: string;
  /**
   * The host's servers as this agent gets them in a session call, when the host's limits hold. One that took
   * them when it started gets none. Absent without limits.
   */
  readonly wire?: (servers: readonly McpServer[]) => McpServer[];
  /**
   * Resolves when the agent knows the host's tools, since a message before that would find none. With the names of
   * servers whose tools it does not get, each once.
   */
  readonly toolsListed?: () => Promise<readonly string[]>;
  /**
   * End the agent. Resolves once it and what it started in its process group have ended (bounded by
   * `CLOSE_WAIT_MS`), so a caller that is about to start a replacement, or to read the session's file, can wait
   * for the old one instead of racing its shutdown.
   */
  close(): void | Promise<void>;
}

/** The most a close waits for the process to end: SIGTERM, then SIGKILL after the channel's grace. */
const CLOSE_WAIT_MS = 6_000;
/** How often a close looks whether the agent's own programs have gone. On GJS each look is a program. */
const LEFT_LOOK_MS = 100;

export interface OpenAgentOptions {
  command: AgentCommand;
  gate: ClientGate;
  /** Where the agent's stderr goes. A person watching a turn wants to see it. */
  onLog?: (line: string) => void;
  /** Printed once, before the handshake. */
  onNotice?: (message: string) => void;
  /**
   * Called the moment the child process exists and the connection can be closed — **before** the
   * handshake, not after it.
   *
   * The gap this closes is a real orphan, not a theoretical one: a cold `opencode acp` takes
   * seconds to answer `initialize`, and a Ctrl-C inside that window used to kill lotsman with no
   * handler installed and the agent still running. Handing the caller a closer at spawn time means
   * there is no interval in which a process exists that nobody can end. See `interrupt.ts`.
   * The closer resolves once the process has ended (as `AgentHandle.close`), for a caller that waits.
   */
  onSpawn?: (close: () => void | Promise<void>) => void;
  /** See `AcpClientOptions.concurrentPermissions`: for a gate that shows every question at once. */
  concurrentPermissions?: boolean;
  /** The look after an update: it starts the agent while everybody else waits (`setAgentStartGate`). */
  whileUpdating?: boolean;
  /** See `AcpClientOptions.airExtensions`: for a caller that maps subagent child sessions (ADR 0016). */
  airExtensions?: boolean;
  /**
   * What the agent's own files may start (ADR 0052 point 8), for an agent that takes it when it starts. One
   * that takes it with a session gets it from the caller, by `sessionMeta` in each session call. Absent: the
   * agent does as it likes.
   */
  mcpHold?: McpHold;
  /** Start it with nothing but the host's tools, each call asked about here (ADR 0062). */
  limited?: {
    readonly limits: HostLimits;
    readonly servers: readonly McpServer[];
    readonly allow: RelayGate;
  };
  /** The session it is started for, when there is one already: it gets the temporary folder it had before. */
  session?: string | null;
}

let startGate: ((agentId: string) => Promise<void> | null) | null = null;

/**
 * Set once by the app at start: what an agent's start waits for while its program is being replaced
 * (ADR 0054), or `null` when nothing does. Half an installation would fail the start.
 */
export function setAgentStartGate(gate: ((agentId: string) => Promise<void> | null) | null): void {
  startGate = gate;
}

/**
 * Start an agent and complete the handshake.
 *
 * The handshake is where trap 1 is caught. An agent that advertises an auth method means a session
 * will fail later; the notice is printed *now*, with the command to run, so the failure the user
 * meets is a sentence rather than a stack.
 */
export async function openAgent(options: OpenAgentOptions): Promise<AgentHandle> {
  // Only awaited when there is something to wait for: a caller may count on the process existing at once.
  const updating = options.whileUpdating || options.command.bundled ? null : startGate?.(options.command.id);
  if (updating) await updating;
  const logLines: string[] = [];
  const scope = nextAgentScope();
  const held = options.limited ? await holdAgent(options.command, options.limited, options.onLog) : null;
  // The limits say what starts, and leave nothing for the switches of ADR 0052 to decide.
  const command =
    held?.command ?? (options.mcpHold ? withMcpHold(options.command, options.mcpHold) : options.command);
  const tmp = sessionTmpFolder(command, { session: options.session ?? null, scope: scope?.unit ?? null });
  const onHost = runsOnHost(command, currentSandboxFacts());
  const channel = new StdioChannel({
    command: tmp ? withSessionTmp(command, tmp.path, onHost) : command,
    scope,
    onStderr: (line) => {
      logLines.push(line);
      options.onLog?.(line);
    },
  });
  const group = trackAgent(channel);
  const raw = channelTransport(channel);
  const trace = acpTraceSink();
  const transport = trace ? tracedTransport(raw, trace, options.command.id) : raw;
  const client = new AcpClient({
    transport,
    gate: options.gate,
    // Every session call passes here, whoever makes it.
    serversForAgent: (servers) => serversFor(command, servers),
    ...(options.concurrentPermissions ? { concurrentPermissions: true } : {}),
    ...(options.airExtensions ? { airExtensions: true } : {}),
  });
  let ended = false;
  const waiting = new Set<() => void>();
  transport.onClose(() => {
    ended = true;
    for (const resolve of waiting) resolve();
  });
  if (held) transport.onClose(() => held.relay.close());
  const closeAndWait = async (): Promise<void> => {
    const until = Date.now() + CLOSE_WAIT_MS;
    client.close();
    if (!ended)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CLOSE_WAIT_MS);
        (timer as { unref?: () => void }).unref?.();
        waiting.add(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    // They were told to end with it, and what they still write belongs to this session.
    while (Date.now() < until && channel.leavesProcesses)
      await new Promise<void>((resolve) => setTimeout(resolve, LEFT_LOOK_MS));
  };
  // Before the handshake on purpose — see the note on `onSpawn`.
  options.onSpawn?.(closeAndWait);

  try {
    const result = await client.initialize();
    const auth = classifyAuthMethods(client.authMethods);
    if (!auth.none) {
      options.onNotice?.(describeAuthMethods(auth));
    }
    const info = result.agentInfo;
    return {
      client,
      logLines,
      agentInfo: info ? `${info.name} ${info.version}` : 'an unnamed agent',
      agentGroup: group.id,
      ...(tmp ? { keepTmpFor: tmp.keepFor, tmpFolder: tmp.path } : {}),
      ...(held ? { wire: held.wire, toolsListed: () => held.relay.listed() } : {}),
      close: closeAndWait,
    };
  } catch (error) {
    client.close(`handshake failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** The relay for one agent process and the command that starts it with nothing else. */
async function holdAgent(
  command: AgentCommand,
  { limits, servers, allow }: NonNullable<OpenAgentOptions['limited']>,
  onLog?: (line: string) => void,
) {
  // Judged where agents are offered as well; here it holds for a caller that names an agent itself, and for a
  // program that was replaced meanwhile.
  const problem = await limitProblemOf(command);
  if (problem !== null) throw new LimitsError(problem);
  const now = heldServers(servers);
  const relay = await HostToolRelay.start({ dir: limits.dir, allow, ...(onLog ? { onLog } : {}) });
  try {
    const atStart = serversAtStart(command.id);
    return {
      relay,
      command: limitedCommand(command, atStart ? relay.wire(now) : [], limits.dir),
      wire: (list: readonly McpServer[]): McpServer[] => (atStart ? [] : relay.wire(heldServers(list))),
    };
  } catch (error) {
    relay.close();
    throw error;
  }
}

/**
 * Re-thrown with the `lotsman auth` hint attached, so a caller does not have to know the code.
 *
 * **`AuthRequiredError` and not a plain `Error`, and the message alone is why.** The hint turns
 * ACP's `-32000` into a sentence a person can act on, and a sentence is not a classification: a
 * surface that can only see the text cannot tell "run this in a terminal" from "the binary is not on
 * PATH", so plan §6's auth dialog would have to be guessed at from wording. The class carries the kind
 * across the hint, and `failureKind` reads it — see `core/failure.ts`. The message still leads with
 * the command, so the CLI and the log read the same as before.
 */
export async function withAuthHint<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isAuthRequired(error)) {
      throw new AuthRequiredError(
        `${what} failed: the agent wants a human to log in first. Run \`${AUTH_COMMAND}\`, then try again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export interface TurnOptions {
  sessionId: string;
  text: string;
  /** Sent before the text. The caller has checked that the agent takes them. */
  images?: readonly PromptImage[];
  /** Called for every `session/update`, in order, before the turn settles. */
  onUpdate: (notification: SessionNotification) => void;
}

/**
 * One prompt turn, with the `session/update` stream wired up.
 *
 * `session/prompt` is the one request with no timeout: a turn legitimately runs for minutes while
 * the model thinks, and a timeout here would cancel work that was going to finish.
 *
 * **No signal handling here any more.** Ctrl-C belongs to the command, which owns the state that
 * decides what it means — see `interrupt.ts` for the orphan this rearrangement closed.
 */
export async function runTurn(client: AcpClient, options: TurnOptions): Promise<{ stopReason: StopReason }> {
  const unsubscribe = client.onSessionUpdate(options.onUpdate);
  try {
    const response = await client.prompt({
      sessionId: options.sessionId,
      prompt: options.images?.length
        ? promptBlocks(options.text, options.images)
        : [{ type: 'text', text: options.text }],
    });
    return { stopReason: response.stopReason };
  } finally {
    unsubscribe();
  }
}
