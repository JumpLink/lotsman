import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EXPLANATION } from './refusal-and-fallback.test.ts';
import { goLimit } from './turn-failure.test.ts';
import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import type { SessionConfigOption } from '@lotsman/acp/types';
import type { ConfigCache } from '@lotsman/core';
import type { AgentSource, SessionRecord, TranscriptEntry } from '@lotsman/session';

import {
  AGENT_REFUSED_PREFIX,
  ELEVENLABS_TAGS,
  voiceTurnContext,
  AgentOutOfMemoryError,
  AgentSession,
  CLAUDE_AUTO_COMPACT_ENV,
  CLAUDE_COMMAND,
  withMcpHold,
  type KnownMcp,
  IMAGES_REFUSED_PREFIX,
  LimitMemory,
  OwnFolderError,
  type SetupEnd,
  type QuotaNews,
  CommandMemory,
  OPENCODE_COMMAND,
  PI_COMMAND,
  agentStatus,
  composerView,
  failureNotice,
  failureToShow,
  unsavedMessage,
  type AgentCommand,
  type AgentSessionOptions,
  type AgentSnapshot,
  type AgentTasksView,
  type UsageView,
  type ConfigRowView,
  type McpServer,
  type ModelPolicy,
  type PermissionQuestion,
  type RecordedResolution,
  type ResolveAgent,
  type SlashCommand,
} from '@lotsman/core';
import { syntheticImage } from './prompt-images.test.ts';
import {
  FixtureAgent,
  opencodeConfigOptions,
  type FixtureAgentOptions,
} from '../../support/fixture-agent.ts';

const SESSION = { id: 'ses_fixture_0001', cwd: '/fixture' };
/** A subagent's child session, as AIR's nativeSubagentSessions announces it. Synthetic. */
const CHILD = 'agent_fixture_child_1';
const CHILD_SPAWNED = {
  sessionUpdate: 'subagent_spawned',
  subagentSessionId: CHILD,
  name: 'Explore',
  task: 'find the parser',
  prompt: 'Find where the parser lives.',
  capabilities: {},
};
const AT = '2026-10-01T12:00:00.000Z';

interface Harness {
  readonly session: AgentSession;
  readonly agent: FixtureAgent;
  /** Every agent stand-in started, in order; `agent` is the first. */
  readonly agents: FixtureAgent[];
  readonly snapshots: AgentSnapshot[];
  readonly entries: TranscriptEntry[];
  readonly persisted: { sessionId: string; entries: TranscriptEntry[] }[];
  readonly notices: string[];
  /** Every server list the controller asked its host to keep. */
  readonly savedMcp: { id: string; names: readonly string[] }[];
  /** The text of every message handed back because the agent takes no images. */
  readonly handedBack: string[];
  /** Records handed to `create`, and the ones the surface was told about, in order. */
  readonly created: SessionRecord[];
  readonly conversations: SessionRecord[];
  /** The command of every process the controller started. */
  readonly opened: AgentCommand[];
  /** How many connections the controller has ended. */
  closed(): number;
  /** Every config view handed to the surface, in order. */
  readonly configViews: ConfigRowView[];
  /** Every task view handed to the surface, in order. */
  readonly taskViews: AgentTasksView[];
  readonly usageViews: UsageView[];
  /** Every command list handed to the surface, in order. */
  readonly commandViews: (readonly SlashCommand[])[];
  /** True once `onSpawn`'s closer has been called — the "nothing unowned" assertion. */
  spawnCloserUsed(): boolean;
  /** Let a `slowClose` close finish. */
  finishClose(): void;
  /** One tick of the microtask queue, which is where the fixture's turn replies land. */
  flush(): Promise<void>;
  /**
   * Wait until something the fixture only does asynchronously has happened.
   *
   * **`flush` cannot express this.** A gate question is put to the surface after the handshake, the
   * `session/load` and the prompt — several awaits deep — so "the question is on screen" has no fixed
   * tick count, and a fixed count is a number that happens to work today. A one-millisecond timer with
   * a bound fails loudly instead: it is the difference between waiting for the event and guessing when
   * it happens.
   */
  waitUntil(seen: () => boolean): Promise<void>;
}

interface HarnessOptions extends FixtureAgentOptions {
  /** Make `openAgent` reject, to exercise the "failed to start" path without a missing binary. */
  failWith?: Error;
  /**
   * Bind a session in the harness. Off by default, so a test can observe the state *before* anything
   * has happened to it — which is the only way to assert what the constructor does and does not do.
   */
  bind?: boolean;
  /**
   * Stand in for the surface's dialog. Absent means "no surface can ask", which is the CLI and is
   * guardrail 2 — the same path, not a special case.
   */
  onPermission?: (question: PermissionQuestion) => Promise<string | null | undefined>;
  /** Which copy the window's command is, for the record a new conversation writes. */
  source?: AgentSource;
  /** What `create` throws, to exercise a store that cannot write. */
  createFails?: Error;
  resolveAgent?: ResolveAgent;
  /** `close()` returns a promise that `finishClose()` resolves, like a process that is still ending. */
  slowClose?: boolean;
  /**
   * Every `open` after the first starts a new agent stand-in with these options (the first agent exited):
   * the synthetic process a restart reaches.
   */
  respawn?: FixtureAgentOptions;
  /** How long a close waits for the turn; default the controller's own. */
  closeGraceMs?: number;
  /** Refuse every `open` after the first: the fixture has one transport, so a second process cannot be real. */
  failAfterFirstOpen?: boolean;
  mcpServers?: McpServer[];
  /** The names a new conversation starts with (ADR 0052). */
  mcpDefaults?: string[];
  mcpKnown?: KnownMcp[];
  /** What the agent's own files name, for every agent and folder (ADR 0052 point 8). */
  ownNames?: string[];
  /** An agent that starts those whatever it is told. */
  unheld?: boolean;
  /** Leave `append` out, like a host that configured no `appendTurns`. */
  noAppend?: boolean;
  /**
   * The embedding host's rule about which models a prompt may reach. Absent is lotsman's own window,
   * which is why every other test in this file says nothing about it.
   */
  modelPolicy?: ModelPolicy;
  /** The host holds the agent to its own tools (ADR 0062). */
  limits?: AgentSessionOptions['limits'];
  /** Where the agent's last-offered options are kept, to cover the new chat's cached row. */
  configCache?: ConfigCache;
  /** The window's shared rate limits, for tests of two chats on one agent. */
  limitMemory?: LimitMemory;
  permissionMode?: 'manual' | 'auto';
  /** Per-turn context sent in front of the prompt text. */
  turnContext?: () => string | null;
  /** The bound session's folder, for tests that need a real one. */
  cwd?: string;
  /** The window's shared command memory, to cover a second chat on the same agent. */
  commandMemory?: CommandMemory;
  /** The folders that are not there; default none, as `/fixture` never is. */
  folderGone?: (path: string) => boolean;
  /** Makes a new chat's own worktree (ADR 0060). */
  makeOwnFolder?: AgentSessionOptions['makeOwnFolder'];
  /** A new chat's first message that never went out. */
  onNotStarted?: (text: string) => void;
  /** The window's command; default opencode. */
  command?: AgentCommand;
  /** The person's context limit per agent (ADR 0020). */
  contextLimit?: (agentId: string) => number | null;
}

/**
 * A controller over `FixtureAgent` — a real ACP peer, in this process.
 *
 * **The `open` seam is what makes this possible without a subprocess.** `openAgent` builds a
 * `StdioChannel` and nothing else; swap the transport for `FixtureAgent.transport` and the whole
 * controller — connect, reattach, stream, persist, cancel, settle — runs on both runtimes with no
 * process anywhere. This is the Node half of the rule AGENTS.md states: a change that made the Node run
 * impossible would be in the wrong file.
 */
function harness(options: HarnessOptions = {}): Harness {
  const agent = new FixtureAgent(options);
  const agents: FixtureAgent[] = [agent];
  const snapshots: AgentSnapshot[] = [];
  const entries: TranscriptEntry[] = [];
  const persisted: { sessionId: string; entries: TranscriptEntry[] }[] = [];
  const notices: string[] = [];
  const handedBack: string[] = [];
  const savedMcp: Harness['savedMcp'] = [];
  const configViews: ConfigRowView[] = [];
  const taskViews: AgentTasksView[] = [];
  const usageViews: UsageView[] = [];
  const commandViews: (readonly SlashCommand[])[] = [];
  const created: SessionRecord[] = [];
  const conversations: SessionRecord[] = [];
  const opened: AgentCommand[] = [];
  let spawnCloserUsed = false;
  let closed = 0;
  let finishClose = (): void => {};
  const closing = new Promise<void>((resolve) => {
    finishClose = resolve;
  });
  let tick = 0;
  const clock = (): string => {
    tick += 1;
    return new Date(Date.parse(AT) + tick * 1000).toISOString();
  };

  const session = new AgentSession({
    command: options.command ?? OPENCODE_COMMAND,
    now: clock,
    events: {
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onEntries: (batch) => entries.push(...batch),
      onNotice: (message) => notices.push(message),
      onImagesRefused: (text) => handedBack.push(text),
      // The row's own channel, collected like the snapshots: what a surface would be handed, and the
      // only way to see *when* it was handed something rather than only what it holds now.
      onConfig: (view) => configViews.push(view),
      onTasks: (view) => taskViews.push(view),
      onUsage: (view) => usageViews.push(view),
      onCommands: (commands) => commandViews.push(commands),
      onConversation: (record) => conversations.push(record),
      ...(options.onNotStarted ? { onNotStarted: options.onNotStarted } : {}),
      // Spread so an absent hook stays absent: `onPermission: undefined` would be a hook that exists
      // and cannot ask, which is not the same thing the CLI has.
      ...(options.onPermission ? { onPermission: options.onPermission } : {}),
    },
    ...(options.noAppend
      ? {}
      : {
          append: (sessionId: string, batch: TranscriptEntry[]) =>
            persisted.push({ sessionId, entries: batch }),
        }),
    create: (record) => {
      if (options.createFails) throw options.createFails;
      created.push(record);
    },
    ...(options.source ? { source: options.source } : {}),
    ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
    ...(options.mcpDefaults ? { mcpDefaults: options.mcpDefaults } : {}),
    ...(options.mcpKnown ? { mcpKnown: () => options.mcpKnown! } : {}),
    ...(options.ownNames
      ? {
          ownMcpServers: (command: AgentCommand) =>
            options.ownNames!.map((name) => ({ agent: command.id, name, where: 'x', enabled: true })),
        }
      : {}),
    ...(options.unheld ? { canHoldOwnMcp: () => false } : {}),
    saveMcp: (id, names) => void savedMcp.push({ id, names }),
    // Spread, like every other optional: `modelPolicy: undefined` and an absent `modelPolicy` mean
    // the same thing to the controller, and only one of them is what a host that set nothing passes.
    ...(options.modelPolicy ? { modelPolicy: options.modelPolicy } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.configCache ? { configCache: options.configCache } : {}),
    ...(options.limitMemory ? { limitMemory: options.limitMemory } : {}),
    ...(options.commandMemory ? { commandMemory: options.commandMemory } : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(options.turnContext ? { turnContext: options.turnContext } : {}),
    ...(options.resolveAgent ? { resolveAgent: options.resolveAgent } : {}),
    ...(options.contextLimit ? { contextLimit: options.contextLimit } : {}),
    ...(options.folderGone ? { folderGone: options.folderGone } : {}),
    ...(options.makeOwnFolder ? { makeOwnFolder: options.makeOwnFolder } : {}),
    ...(options.closeGraceMs === undefined ? {} : { closeGraceMs: options.closeGraceMs }),
    // The gate lotsman passes is the gate the client answers with, so the refusal assertions are about
    // the wire and not about a local array — that is what makes guardrail 2 a measurement.
    open: async (openOptions) => {
      const { mcpHold } = openOptions;
      // As `openAgent` does it, over the fixture's transport.
      opened.push(mcpHold ? withMcpHold(openOptions.command, mcpHold, {}) : openOptions.command);
      openOptions.onSpawn?.(() => {
        spawnCloserUsed = true;
      });
      if (options.failWith) throw options.failWith;
      if (options.failAfterFirstOpen && opened.length > 1)
        throw new Error('the second process could not start');
      if (options.respawn && opened.length > 1) agents.push(new FixtureAgent(options.respawn));
      const client = new AcpClient({
        transport: (agents[agents.length - 1] ?? agent).transport,
        gate: openOptions.gate,
        ...(openOptions.airExtensions ? { airExtensions: true } : {}),
      });
      await client.initialize();
      return {
        client,
        logLines: [],
        agentInfo: 'FixtureAgent 0.1.0',
        // As `openAgent` does it under limits: no server of the host is needed here.
        ...(openOptions.limited ? { wire: () => [] } : {}),
        close: () => {
          closed += 1;
          client.close();
          return options.slowClose ? closing : undefined;
        },
      };
    },
  });

  if (options.bind !== false) session.bind(options.cwd ? { ...SESSION, cwd: options.cwd } : SESSION);
  return {
    session,
    agent,
    agents,
    snapshots,
    entries,
    persisted,
    notices,
    savedMcp,
    handedBack,
    created,
    conversations,
    opened,
    closed: () => closed,
    finishClose: () => finishClose(),
    configViews,
    taskViews,
    usageViews,
    commandViews,
    spawnCloserUsed: () => spawnCloserUsed,
    flush: async () => {
      // The fixture's turn runs on the microtask queue, so a fixed number of ticks is what "the turn has
      // progressed" means here. A real timer would make the suite slow and no more correct.
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    },
    waitUntil: async (seen) => {
      for (let i = 0; i < 2_000 && !seen(); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      if (!seen()) throw new Error('the fixture never got there within two seconds');
    },
  };
}

export default async () => {
  await describe('agent-session — spawning', async () => {
    await it('emits nothing from its constructor', async () => {
      // Measured, not assumed. A caller that has just constructed the controller holds the only state
      // there is, so it can read `snapshot` — and an emit here reached a caller whose widgets were not
      // built yet, which is a crash inside a constructor, before there was a window to report it on.
      // `refresh()` is the explicit, safe way to ask for the first render.
      const h = harness({ bind: false });
      expect(h.snapshots.length).toBe(0);
      h.session.refresh();
      expect(h.snapshots.length).toBe(1);
      expect(h.snapshots[0]?.state).toBe('idle');
    });

    await it('starts no agent on bind — a stored transcript is shown with no process', async () => {
      // Plan §6, and the reason a person can click through thirty sessions without thirty `opencode`s.
      const h = harness({ bind: false });
      expect(h.snapshots.length).toBe(0);
      h.session.bind(SESSION);
      expect(h.snapshots.every((snapshot) => snapshot.attachment.status === 'none')).toBe(true);
      expect(h.session.snapshot.sessionId).toBe(SESSION.id);
    });

    await it('starts the agent on the first prompt, not before', async () => {
      const h = harness();
      await h.session.prompt('why is this slow?');
      expect(h.snapshots.map((s) => s.attachment.status)).toContain('attached');
      expect(h.snapshots.map((s) => s.attachment.status)).toContain('attaching');
    });

    await it('reports the agent it attached, by name', async () => {
      const h = harness();
      await h.session.prompt('hello');
      const attached = h.snapshots.find((s) => s.attachment.status === 'attached');
      expect(attached?.attachment).toStrictEqual({ status: 'attached', name: 'FixtureAgent 0.1.0' });
    });

    await it('reuses one process for a second turn — one agent per window', async () => {
      const h = harness();
      await h.session.prompt('first');
      const spawnsAfterFirst = h.snapshots.filter((s) => s.attachment.status === 'attaching').length;
      await h.session.prompt('second');
      expect(h.snapshots.filter((s) => s.attachment.status === 'attaching').length).toBe(spawnsAfterFirst);
    });

    await it('registers the spawn-time closer before the handshake, so no process is unowned', async () => {
      // The whole reason `onSpawn` exists: a cold `opencode acp` takes seconds to answer `initialize`,
      // and a close in that window used to leave the agent running with nothing owning it.
      const h = harness();
      await h.session.prompt('hello');
      expect(h.session.agentRunning).toBe(true);
      expect(h.spawnCloserUsed()).toBe(false); // Registered, not yet used — nothing has closed it.
    });
  });

  await describe('agent-session — a folder that is gone', async () => {
    await it('starts no agent, says which folder, and a message sent again is delivered once it is back', async () => {
      let gone = true;
      const h = harness({ folderGone: (path) => gone && path === SESSION.cwd });
      await h.session.prompt('hello');
      expect(h.opened.length).toBe(0);
      const failed = h.session.snapshot.attachment;
      expect(failed.status === 'failed' ? failed.kind : failed.status).toBe('folder');
      expect(failed.status === 'failed' && failed.message.includes(SESSION.cwd)).toBe(true);
      expect(failureToShow(failed, null)).toBe(null);
      const view = composerView({
        state: h.session.snapshot.state,
        agent: agentStatus(failed),
        sessionId: SESSION.id,
      });
      expect(view.buttonEnabled).toBe(true);
      expect(view.status).toContain(SESSION.cwd);
      gone = false;
      await h.session.prompt('hello again');
      expect(h.opened.length).toBe(1);
      expect(h.agent.prompts.length).toBe(1);
      expect(h.session.snapshot.attachment.status).toBe('attached');
    });

    await it('is not asked about while the agent holds the session', async () => {
      let gone = false;
      const h = harness({ folderGone: () => gone });
      await h.session.prompt('first');
      gone = true;
      await h.session.prompt('second');
      expect(h.agent.prompts.length).toBe(2);
    });

    await it('a new chat says so as well, and goes on in the folder chosen next', async () => {
      const h = harness({ bind: false, folderGone: (path) => path === '/gone' });
      h.session.startConversation('/gone');
      await h.session.prompt('hello');
      expect(h.opened.length).toBe(0);
      expect(h.created.length).toBe(0);
      const failed = h.session.snapshot.attachment;
      expect(failed.status === 'failed' ? failed.kind : failed.status).toBe('folder');
      h.session.chooseNewChatFolder('/fixture');
      await h.session.prompt('hello');
      expect(h.created[0]?.cwd).toBe('/fixture');
    });
  });

  await describe('agent-session — a worktree of its own for a new chat', async () => {
    /** Makes `/own/1`, `/own/2`… and says what became of each. */
    const maker = (fails: () => OwnFolderError | null = () => null) => {
      const log: string[] = [];
      let count = 0;
      const makeOwnFolder: AgentSessionOptions['makeOwnFolder'] = async (cwd, { branch }) => {
        const failure = fails();
        if (failure) throw failure;
        const path = `/own/${(count += 1)}`;
        log.push(`${path} from ${cwd} on ${branch}`);
        return {
          cwd: path,
          news: { how: 'own', branch: branch ?? 'lotsman/ab12cd', checkout: cwd },
          keepFor: (id) => void log.push(`${path} for ${id}`),
          discard: async () => void log.push(`${path} gone`),
        };
      };
      return { log, makeOwnFolder };
    };

    await it('is made with the first message, and the agent works in it and is told once', async () => {
      const { log, makeOwnFolder } = maker();
      const h = harness({ bind: false, makeOwnFolder });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: 'feat/x' });
      h.session.chooseNewChatAgent(null);
      expect(log).toStrictEqual([]);
      await h.session.prompt('hello');
      const id = h.created[0]!.id;
      expect(log).toStrictEqual(['/own/1 from /fixture on feat/x', `/own/1 for ${id}`]);
      expect(h.created[0]?.cwd).toBe('/own/1');
      expect(h.created[0]?.folderNews).toStrictEqual({ how: 'own', branch: 'feat/x', checkout: '/fixture' });
      expect(h.snapshots.some((snapshot) => snapshot.makingFolder === true)).toBe(true);
      expect(h.session.snapshot.makingFolder).toBe(undefined);
      await h.session.prompt('again');
      const [first, second] = h.agent.prompts.map((one) => JSON.stringify(one));
      expect(first).toContain('is a git worktree that Lotsman made');
      expect(second!.includes('git worktree')).toBe(false);
      // The next new chat is an ordinary one again.
      h.session.startConversation('/fixture');
      await h.session.prompt('third');
      expect(h.created[1]?.cwd).toBe('/fixture');
      expect(h.created[1]?.folderNews).toBe(undefined);
      expect(log.length).toBe(2);
    });

    await it('starts nowhere when it cannot be made, and the message goes back', async () => {
      let failure: OwnFolderError | null = new OwnFolderError({ why: 'taken', branch: 'a' });
      const { log, makeOwnFolder } = maker(() => failure);
      const back: string[] = [];
      const h = harness({ bind: false, makeOwnFolder, onNotStarted: (text) => back.push(text) });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: 'a' });
      await h.session.prompt('hello');
      expect(back).toStrictEqual(['hello']);
      expect(h.opened.length).toBe(0);
      expect(h.created.length).toBe(0);
      const failed = h.session.snapshot.attachment;
      expect(failed.status === 'failed' ? failed.kind : failed.status).toBe('folder');
      const state = {
        state: h.session.snapshot.state,
        agent: agentStatus(failed),
        sessionId: null,
        startsConversation: true,
      };
      expect(composerView(state).status).toContain('already is a branch a');
      expect(composerView(state).buttonEnabled).toBe(true);
      failure = null;
      h.session.chooseNewChatOwnFolder({ branch: 'b' });
      await h.session.prompt('hello');
      expect(log[0]).toBe('/own/1 from /fixture on b');
      expect(h.session.snapshot.attachment.status).toBe('attached');
      expect(h.created[0]?.cwd).toBe('/own/1');
    });

    await it('says nothing of a first try that failed once the next one works, also with an agent that runs', async () => {
      let failure: OwnFolderError | null = null;
      const h = harness({ bind: false, ...maker(() => failure) });
      h.session.startConversation('/fixture');
      await h.session.prompt('first');
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: 'a' });
      failure = new OwnFolderError({ why: 'taken', branch: 'a' });
      await h.session.prompt('second');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      failure = null;
      await h.session.prompt('second');
      expect(h.session.snapshot.attachment.status).toBe('attached');
      expect(h.opened.length).toBe(1);
    });

    await it('waits for the next try when the agent does not start, and goes when there is none', async () => {
      const { log, makeOwnFolder } = maker();
      const h = harness({ bind: false, makeOwnFolder, failWith: new Error('it does not start') });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      await h.session.prompt('hello');
      await h.session.prompt('hello');
      expect(log).toStrictEqual(['/own/1 from /fixture on null']);
      // Another name: that is another worktree.
      h.session.chooseNewChatOwnFolder({ branch: 'x' });
      await h.session.prompt('hello');
      expect(log.slice(1)).toStrictEqual(['/own/1 gone', '/own/2 from /fixture on x']);
      h.session.startConversation('/fixture');
      expect(log.at(-1)).toBe('/own/2 gone');
      h.session.chooseNewChatOwnFolder({ branch: null });
      await h.session.prompt('hello');
      await h.session.shutdown();
      expect(log.at(-1)).toBe('/own/3 gone');
    });

    /** One with a setup command; `end` ends the newest run of it. */
    const settingUp = () => {
      const runs: AbortSignal[] = [];
      const ends: ((end: SetupEnd) => void)[] = [];
      const log: string[] = [];
      const makeOwnFolder: AgentSessionOptions['makeOwnFolder'] = async (cwd) => ({
        cwd: '/own/1',
        news: { how: 'own', branch: 'b', checkout: cwd },
        lines: [{ title: '1 file copied', detail: '.env' }],
        setup: {
          command: 'make ready',
          log: '/own.d/1.log',
          run: (stop) =>
            new Promise((resolve) => {
              runs.push(stop);
              ends.push(resolve);
              stop.addEventListener('abort', () => resolve(ended('stopped', null)));
            }),
        },
        keepFor: () => void log.push('kept'),
        discard: async () => void log.push('gone'),
      });
      return { runs, log, makeOwnFolder, end: (end: SetupEnd) => ends.at(-1)!(end) };
    };
    const ended = (how: SetupEnd['how'], code: number | null): SetupEnd => ({
      how,
      code,
      ms: 2000,
      tail: 'done',
    });
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
    const titles = (h: ReturnType<typeof harness>) =>
      h.persisted.flatMap(({ entries }) => entries.flatMap(({ notice }) => (notice ? [notice.title] : [])));

    await it('the first message waits for the setup, and the agent hears how it ended', async () => {
      const { makeOwnFolder, runs, end } = settingUp();
      const h = harness({ bind: false, makeOwnFolder });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await settle();
      expect(h.session.snapshot.settingUp).toStrictEqual({ command: 'make ready' });
      expect([h.opened.length, h.created.length, runs.length]).toStrictEqual([0, 0, 1]);
      end(ended('ended', 3));
      await turn;
      expect(h.session.snapshot.settingUp).toBe(undefined);
      expect(JSON.stringify(h.agent.prompts[0])).toContain('failed here with exit code 3');
      expect(JSON.stringify(h.agent.prompts[0])).toContain('/own.d/1.log');
      expect(titles(h)).toStrictEqual(['1 file copied', 'Setup failed with exit code 3']);
    });

    await it('Start Now does not wait, and the agent is told again once the setup is over', async () => {
      const { makeOwnFolder, runs, end } = settingUp();
      const h = harness({ bind: false, makeOwnFolder });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await settle();
      h.session.startNow();
      await turn;
      expect(JSON.stringify(h.agent.prompts[0])).toContain('is still running in this folder');
      expect([runs.length, runs[0]!.aborted]).toStrictEqual([1, false]);
      expect(titles(h)).toStrictEqual(['1 file copied']);
      end(ended('ended', 0));
      await settle();
      expect(titles(h)).toStrictEqual(['1 file copied', 'Setup finished']);
      await h.session.prompt('again');
      expect(JSON.stringify(h.agent.prompts[1])).toContain('ended with exit code 0');
      await h.session.prompt('third');
      expect(JSON.stringify(h.agent.prompts[2]).includes('setup command')).toBe(false);
    });

    await it('Stop ends the setup, the message goes back, and the next try runs it again', async () => {
      const { makeOwnFolder, runs, end, log } = settingUp();
      const back: string[] = [];
      const h = harness({ bind: false, makeOwnFolder, onNotStarted: (text) => back.push(text) });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await settle();
      h.session.stop();
      await turn;
      expect(runs[0]!.aborted).toBe(true);
      expect(back).toStrictEqual(['hello']);
      expect([h.opened.length, h.created.length]).toStrictEqual([0, 0]);
      const next = h.session.prompt('hello');
      await settle();
      expect(runs.length).toBe(2);
      end(ended('ended', 0));
      await next;
      expect(log).toStrictEqual(['kept']);
    });

    await it('a setup that is over does not run again when only the agent did not start', async () => {
      const { makeOwnFolder, runs, end, log } = settingUp();
      const h = harness({ bind: false, makeOwnFolder, failWith: new Error('it does not start') });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await settle();
      end(ended('ended', 0));
      await turn;
      await h.session.prompt('hello');
      expect(runs.length).toBe(1);
      await h.session.shutdown();
      expect(log).toStrictEqual(['gone']);
    });

    await it('closing ends a setup nobody waited for', async () => {
      const { makeOwnFolder, runs } = settingUp();
      const h = harness({ bind: false, makeOwnFolder });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await settle();
      h.session.startNow();
      await turn;
      await h.session.shutdown();
      expect(runs[0]!.aborted).toBe(true);
    });

    await it('Stop ends the making, and the message goes back', async () => {
      const back: string[] = [];
      const makeOwnFolder: AgentSessionOptions['makeOwnFolder'] = (_cwd, _wish, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new OwnFolderError({ why: 'git', said: '' }))),
        );
      const h = harness({ bind: false, makeOwnFolder, onNotStarted: (text) => back.push(text) });
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      const turn = h.session.prompt('hello');
      await h.waitUntil(() => h.session.snapshot.makingFolder === true);
      h.session.stop();
      await turn;
      expect(back).toStrictEqual(['hello']);
      expect(h.opened.length).toBe(0);
      expect(h.session.snapshot.attachment.status).toBe('none');
      expect(h.session.snapshot.state).toBe('stopped');
    });

    await it('is refused where none can be made, and forgotten with the folder', async () => {
      const plain = harness({ bind: false });
      plain.session.startConversation('/fixture');
      expect(plain.session.snapshot.makesOwnFolder).toBe(undefined);
      expect(() => plain.session.chooseNewChatOwnFolder({ branch: null })).toThrow();
      const { log, makeOwnFolder } = maker();
      const h = harness({ bind: false, makeOwnFolder });
      expect(h.session.snapshot.makesOwnFolder).toBe(true);
      h.session.startConversation('/fixture');
      h.session.chooseNewChatOwnFolder({ branch: null });
      h.session.chooseNewChatFolder('/other');
      await h.session.prompt('hello');
      expect(log).toStrictEqual([]);
      expect(h.created[0]?.cwd).toBe('/other');
    });
  });

  await describe('agent-session — the question that waits', async () => {
    await it('is named in one line while it is open', async () => {
      let answer: (id: string | null) => void = () => {};
      const h = harness({
        permissionOptions: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }],
        onPermission: () => new Promise((resolve) => (answer = resolve)),
      });
      expect(h.session.waitingQuestion).toBe(null);
      const turn = h.session.prompt('hello');
      await h.waitUntil(() => h.session.permissionWaiting);
      expect((h.session.waitingQuestion ?? '').length > 0).toBe(true);
      expect(h.session.waitingQuestion!.includes('\n')).toBe(false);
      answer(null);
      await turn;
      expect(h.session.waitingQuestion).toBe(null);
    });
  });

  // Images in a prompt (ADR 0028). The fixture advertises `promptCapabilities.image` unless told not to.
  await describe('agent-session — images in a prompt', async () => {
    const IMAGE = syntheticImage();
    const NO_IMAGES = { capabilities: { promptCapabilities: { image: false } } };

    await it('does not know whether the agent takes images before it has answered', async () => {
      const h = harness();
      expect(h.session.acceptsImages).toBe(null);
      await h.session.prompt('hello');
      expect(h.session.acceptsImages).toBe(true);
    });

    await it('sends the image block before the text', async () => {
      const h = harness();
      await h.session.prompt('what is this?', [IMAGE]);
      expect(h.agent.prompts).toStrictEqual([
        [
          { type: 'image', mimeType: 'image/png', data: IMAGE.data },
          { type: 'text', text: 'what is this?' },
        ],
      ]);
    });

    await it('sends a picture with no text as an image block alone', async () => {
      const h = harness();
      await h.session.prompt('', [IMAGE]);
      expect(h.agent.prompts).toStrictEqual([[{ type: 'image', mimeType: 'image/png', data: IMAGE.data }]]);
    });

    await it('keeps the preview in the transcript and on disk, never the sent bytes', async () => {
      const h = harness();
      await h.session.prompt('what is this?', [IMAGE]);
      const shown = h.entries.filter((entry) => entry.kind === 'user');
      expect(shown.length).toBe(1);
      expect(shown[0]?.images).toStrictEqual([IMAGE.preview]);
      const stored = h.persisted.flatMap((write) => write.entries).filter((entry) => entry.kind === 'user');
      expect(stored.length).toBe(1);
      expect(stored[0]?.images).toStrictEqual([IMAGE.preview]);
      expect(JSON.stringify(h.persisted).includes(IMAGE.data)).toBe(false);
    });

    await it("drops the agent's echo of the image block", async () => {
      const h = harness();
      await h.session.prompt('what is this?', [IMAGE]);
      expect(h.entries.some((entry) => entry.text === '[image]')).toBe(false);
    });

    await it('a turn after it carries no image', async () => {
      const h = harness();
      await h.session.prompt('what is this?', [IMAGE]);
      await h.session.prompt('and now?');
      expect(h.agent.prompts[1]).toStrictEqual([{ type: 'text', text: 'and now?' }]);
      expect(h.entries.filter((entry) => entry.kind === 'user')[1]?.images).toBe(undefined);
    });

    await it('sends nothing to an agent that does not take images, says so, and stays usable', async () => {
      const h = harness(NO_IMAGES);
      await h.session.prompt('what is this?', [IMAGE]);
      expect(h.agent.prompts.length).toBe(0);
      expect(h.session.acceptsImages).toBe(false);
      const line = h.entries.find((entry) => entry.kind === 'system');
      expect(line?.text).toBe(IMAGES_REFUSED_PREFIX);
      expect(h.session.snapshot.attachment.status).toBe('attached');
      await h.session.prompt('in words then');
      expect(h.agent.prompts).toStrictEqual([[{ type: 'text', text: 'in words then' }]]);
    });

    await it('hands the text of a refused message back, once', async () => {
      const h = harness(NO_IMAGES);
      await h.session.prompt('a long question', [IMAGE]);
      expect(h.handedBack).toStrictEqual(['a long question']);
      await h.session.prompt('in words then');
      expect(h.handedBack.length).toBe(1);
    });

    await it("does not answer for an agent with the previous agent's capabilities", async () => {
      const h = harness(NO_IMAGES);
      await h.session.prompt('hello');
      expect(h.session.acceptsImages).toBe(false);
      h.session.startConversation('/synthetic/project', { id: 'another-agent', source: 'host' });
      expect(h.session.acceptsImages).toBe(null);
    });

    await it('refuses the first message of a new chat before a session is made', async () => {
      const h = harness({ bind: false, ...NO_IMAGES });
      h.session.startConversation('/synthetic/project');
      await h.session.prompt('', [IMAGE]);
      expect(h.created.length).toBe(0);
      expect(h.agent.prompts.length).toBe(0);
      expect(h.entries.some((entry) => entry.text === IMAGES_REFUSED_PREFIX)).toBe(true);
    });

    await it('starts a new chat with a picture', async () => {
      const h = harness({ bind: false });
      h.session.startConversation('/synthetic/project');
      await h.session.prompt('look', [IMAGE]);
      expect(h.created.length).toBe(1);
      expect(h.agent.prompts[0]?.[0]?.type).toBe('image');
      const stored = h.persisted.flatMap((write) => write.entries).filter((entry) => entry.kind === 'user');
      expect(stored[0]?.images).toStrictEqual([IMAGE.preview]);
    });
  });

  // A conversation that does not exist yet: the window opens on an empty composer, and the first prompt is
  // what makes the session. Everything here goes through the real client against `FixtureAgent`.
  await describe('agent-session — a new conversation', async () => {
    const NEW_CWD = '/synthetic/project';

    function fresh(options: HarnessOptions = {}): Harness {
      const h = harness({ bind: false, ...options });
      h.session.startConversation(NEW_CWD);
      return h;
    }

    await it('offers a first prompt and starts no process until it is sent', async () => {
      const h = fresh();
      expect(h.session.snapshot.sessionId).toBe(null);
      expect(h.session.snapshot.startsConversation).toBe(true);
      expect(h.session.agentRunning).toBe(false);
      expect(h.opened.length).toBe(0);
      expect(h.created.length).toBe(0);
    });

    await it('starts a chosen agent, resolved with its copy, and records that agent and copy', async () => {
      const CLAUDE: AgentCommand = { id: 'claude', title: 'c', program: '/synthetic/claude', args: [] };
      const asked: [string, AgentSource | undefined][] = [];
      const h = fresh({
        source: 'bundled',
        resolveAgent: async (id, source) => {
          asked.push([id, source]);
          return { agent: { command: CLAUDE, source: 'host', version: null, isolation: null } };
        },
      });
      h.session.chooseNewChatAgent({ id: 'claude', source: 'host' });
      await h.session.prompt('hello');
      expect(asked).toStrictEqual([['claude', 'host']]);
      // Without what lotsman loads into Claude's adapter (`claude-background.ts`).
      expect(h.opened.map(({ env: _env, ...command }) => command)).toStrictEqual([CLAUDE]);
      expect(h.created[0]!.agent).toBe('claude');
      expect(h.created[0]!.agentSource).toBe('host');
    });

    await it('keeps the chosen account in the record, the limits and the options cache (ADR 0056)', async () => {
      const own: AgentCommand = { id: 'claude', title: 'c', program: '/synthetic/claude', args: [] };
      const asked: (string | undefined)[] = [];
      const cached: string[] = [];
      const h = fresh({
        configCache: { read: () => null, write: (id) => void cached.push(id) },
        respawn: {},
        resolveAgent: async (_id, _source, account) => {
          asked.push(account);
          const command = account === undefined ? own : { ...own, account };
          return { agent: { command, source: 'host', version: null, isolation: null } };
        },
      });
      h.session.chooseNewChatAgent({ id: 'claude', source: 'host', account: 'work' });
      await h.session.prompt('hello');
      expect(h.opened[0]!.account).toBe('work');
      expect(h.created[0]!.agentAccount).toBe('work');
      expect(new Set(cached)).toStrictEqual(new Set(['claude@work']));
      // The next chat of the pane is on the agent's own login again, in a process of its own.
      h.session.startConversation(NEW_CWD, { id: 'claude', source: 'host' });
      await h.session.prompt('hello');
      expect(asked).toStrictEqual(['work', undefined]);
      expect(h.opened.length).toBe(2);
    });

    await it('starts in the chosen folder and records it', async () => {
      const h = fresh();
      h.session.chooseNewChatFolder('/synthetic/other');
      await h.session.prompt('hello');
      expect(h.created[0]!.cwd).toBe('/synthetic/other');
    });

    await it('keeps the folder after the agent is chosen too', async () => {
      const h = fresh({
        resolveAgent: async () => ({
          agent: { command: OPENCODE_COMMAND, source: 'host', version: null, isolation: null },
        }),
      });
      h.session.chooseNewChatFolder('/synthetic/other');
      h.session.chooseNewChatAgent({ id: OPENCODE_COMMAND.id, source: 'host' });
      await h.session.prompt('hello');
      expect(h.created[0]!.cwd).toBe('/synthetic/other');
    });

    await it('keeps the window agent for a new chat that was never told otherwise', async () => {
      const h = fresh({
        source: 'bundled',
        resolveAgent: async () => ({ problem: 'must not be asked' }),
      });
      await h.session.prompt('hello');
      expect(h.opened).toStrictEqual([OPENCODE_COMMAND]);
      expect(h.created[0]!.agent).toBe(OPENCODE_COMMAND.id);
      expect(h.created[0]!.agentSource).toBe('bundled');
    });

    await it('says why a chosen agent cannot start and writes no record', async () => {
      const h = fresh({ resolveAgent: async () => ({ problem: 'the chosen copy is gone' }) });
      h.session.chooseNewChatAgent({ id: 'claude', source: 'host' });
      await h.session.prompt('hello');
      expect(h.opened.length).toBe(0);
      expect(h.created.length).toBe(0);
    });

    await it('sends session/new with the directory, writes the record, then prompts', async () => {
      const h = fresh({ source: 'bundled' });
      await h.session.prompt('  Summarise this repository.  \nsecond line');
      const methods = h.agent.sent.map((entry) => entry.method);
      expect(methods.indexOf('session/new')).toBeGreaterThan(-1);
      expect(methods.indexOf('session/new')).toBeLessThan(methods.indexOf('session/prompt'));
      expect(methods).not.toContain('session/load');
      const params = h.agent.sent.find((entry) => entry.method === 'session/new')?.params as { cwd: string };
      expect(params.cwd).toBe(NEW_CWD);

      expect(h.created.length).toBe(1);
      const record = h.created[0]!;
      expect(record.id).toBe('ses_fixture_0001');
      expect(record.agent).toBe(OPENCODE_COMMAND.id);
      expect(record.agentSource).toBe('bundled');
      expect(record.cwd).toBe(NEW_CWD);
      expect(record.title).toBe('Summarise this repository.');
      expect(record.reattach).toBe('load');
      expect(h.conversations).toStrictEqual([record]);
    });

    await it('behaves like an opened session afterwards: bound, idle, and the next turn is a plain prompt', async () => {
      const h = fresh();
      await h.session.prompt('first');
      expect(h.session.snapshot.sessionId).toBe('ses_fixture_0001');
      expect(h.session.snapshot.startsConversation).toBe(false);
      expect(h.session.snapshot.state).toBe('idle');
      await h.session.prompt('second');
      const methods = h.agent.sent.map((entry) => entry.method);
      expect(methods.filter((method) => method === 'session/new').length).toBe(1);
      expect(methods.filter((method) => method === 'session/load').length).toBe(0);
      expect(h.opened.length).toBe(1);
    });

    await it('draws the person’s line first and persists it under the new session', async () => {
      const h = fresh();
      await h.session.prompt('hello there');
      expect(h.entries[0]).toMatchObject({ kind: 'user', text: 'hello there' });
      const user = h.persisted.flatMap((batch) => batch.entries).filter((entry) => entry.kind === 'user');
      expect(user.length).toBe(1);
      expect(user[0]).toMatchObject({ text: 'hello there', sessionId: 'ses_fixture_0001' });
      expect(h.persisted.every((batch) => batch.sessionId === 'ses_fixture_0001')).toBe(true);
      // Not drawn twice: the agent's echo of the prompt is filtered as it is for any turn.
      expect(h.entries.filter((entry) => entry.kind === 'user').length).toBe(1);
    });

    await it('shows the agent’s options for the new session', async () => {
      const h = fresh();
      await h.session.prompt('hello');
      expect(h.session.configOptions).not.toBe(null);
    });

    await it('ignores an empty prompt, and a window with neither a session nor a conversation', async () => {
      const h = fresh();
      await h.session.prompt('   ');
      expect(h.opened.length).toBe(0);
      const none = harness({ bind: false });
      await none.session.prompt('hello');
      expect(none.opened.length).toBe(0);
    });

    await it('is a sentence, and writes nothing, when the agent cannot start', async () => {
      const h = fresh({ failWith: new Error('spawn opencode ENOENT') });
      await h.session.prompt('hello');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.created.length).toBe(0);
      expect(h.persisted.length).toBe(0);
      expect(h.session.snapshot.startsConversation).toBe(true);
    });

    await it('names the login trap at session/new, as it does for a reattach', async () => {
      const h = fresh({ requireAuth: true });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('auth');
      expect(h.created.length).toBe(0);
    });

    await it('is a start failure when the record cannot be written, and sends no prompt', async () => {
      const h = fresh({ createFails: new Error('EACCES: cannot write the session file') });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('start');
      expect(attachment.status === 'failed' && attachment.message).toContain('EACCES');
      expect(h.agent.sent.map((entry) => entry.method)).not.toContain('session/prompt');
      expect(h.conversations.length).toBe(0);
    });

    await it('forgives a failed start when the person asks for a new chat, and keeps a refused model', async () => {
      const h = fresh({ failWith: new Error('spawn opencode ENOENT') });
      await h.session.prompt('hello');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      h.session.startConversation(NEW_CWD);
      expect(h.session.snapshot.attachment.status).toBe('none');
      expect(h.session.snapshot.startsConversation).toBe(true);

      const refused = fresh({ promptAuth: true });
      await refused.session.prompt('hello');
      const before = refused.session.snapshot.attachment;
      expect(before.status === 'failed' && before.kind).toBe('model');
      refused.session.startConversation(NEW_CWD);
      expect(refused.session.snapshot.attachment).toBe(before);
    });

    await it('restartAgent forgives a login trap and retires the process, so the next prompt starts a new one', async () => {
      const h = fresh({ requireAuth: true });
      h.session.startConversation(NEW_CWD);
      await h.session.prompt('hello');
      const before = h.session.snapshot.attachment;
      expect(before.status === 'failed' && before.kind).toBe('auth');
      const closedBefore = h.closed();
      expect(await h.session.restartAgent()).toBe(true);
      expect(h.session.snapshot.attachment.status).toBe('none');
      expect(h.closed()).toBe(closedBefore + 1);
    });

    await it('an agent that rests for memory starts again with the next message, in the same session', async () => {
      const h = harness({ respawn: {} });
      await h.session.prompt('hello');
      const id = h.session.snapshot.sessionId;
      expect(h.session.agentRunning).toBe(true);
      expect(await h.session.restartAgent({ keepLimits: true })).toBe(true);
      expect(h.session.agentRunning).toBe(false);
      expect(h.session.snapshot.sessionId).toBe(id);
      await h.session.prompt('again');
      expect(h.session.agentRunning).toBe(true);
      expect(h.session.snapshot.sessionId).toBe(id);
    });

    await it('says which agent process runs since when, and forgets it when the process is retired', async () => {
      const h = harness();
      expect(h.session.snapshot.agentProcess ?? null).toBe(null);
      await h.session.prompt('hello');
      const running = h.session.snapshot.agentProcess;
      expect(typeof running?.agentId).toBe('string');
      expect(Number.isNaN(Date.parse(running!.since))).toBe(false);
      expect(await h.session.restartAgent()).toBe(true);
      expect(h.session.snapshot.agentProcess ?? null).toBe(null);
    });

    await it('restartAgent with reattach starts the agent and loads the bound session without a prompt', async () => {
      // A second process is a second fixture agent: the first one's transport closed with its client.
      const h = harness({ respawn: {} });
      await h.session.prompt('hello');
      const opened = h.opened.length;
      expect(await h.session.restartAgent({ reattach: true })).toBe(true);
      expect(h.opened.length).toBe(opened + 1);
      expect(h.session.snapshot.agentProcess ?? null).not.toBe(null);
      expect(h.agent.sent.filter((entry) => entry.method === 'session/prompt').length).toBe(1);
      const second = h.agents.at(-1)!;
      expect(second.sent.map((entry) => entry.method)).toContain('session/load');
      expect(second.sent.map((entry) => entry.method)).not.toContain('session/prompt');
    });

    await it('restartAgent leaves a running turn alone unless it is told to stop it', async () => {
      const h = harness({ holdTurn: true, respawn: {} });
      const sent = h.session.prompt('a long question');
      await h.flush();
      expect(await h.session.restartAgent({ reattach: true })).toBe(false);
      expect(h.session.turnRunning).toBe(true);
      expect(h.agent.calls('session/cancel').length).toBe(0);

      expect(await h.session.restartAgent({ reattach: true, stop: true })).toBe(true);
      await sent;
      expect(h.agent.calls('session/cancel').length).toBe(1);
      expect(h.closed()).toBe(1);
      expect(h.opened.length).toBe(2);
      expect(h.session.snapshot.state).toBe('stopped');
      expect(h.session.agentRunning).toBe(true);
      expect(h.agents.at(-1)!.sent.map((entry) => entry.method)).toContain('session/load');
    });

    await it('ends an agent that does not answer the cancel after the grace time', async () => {
      const h = harness({ holdTurn: true, ignoreCancel: true, respawn: {}, closeGraceMs: 20 });
      const sent = h.session.prompt('a long question');
      await h.flush();
      expect(await h.session.restartAgent({ reattach: true, stop: true })).toBe(true);
      await sent;
      expect(h.closed()).toBe(1);
      expect(h.opened.length).toBe(2);
      expect(h.session.turnRunning).toBe(false);
      expect(h.session.snapshot.state).toBe('stopped');
    });

    await it('a message sent while the turn is being stopped goes to the new process', async () => {
      const h = harness({ holdTurn: true, respawn: {} });
      const sent = h.session.prompt('a long question');
      await h.flush();
      const restarted = h.session.restartAgent({ reattach: true, stop: true });
      await sent;
      await h.session.prompt('next');
      expect(await restarted).toBe(true);
      expect(h.opened.length).toBe(2);
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(h.agents.at(-1)!.calls('session/prompt').length).toBe(1);
    });

    await it('takes down a question that waits outside a turn before it restarts', async () => {
      const asked: PermissionQuestion[] = [];
      const h = harness({
        respawn: {},
        onPermission: (question) => {
          asked.push(question);
          return new Promise(() => undefined);
        },
      });
      await h.session.prompt('hello');
      void h.agent.requestPermission({
        sessionId: SESSION.id,
        toolCall: { toolCallId: 'call_outside', title: 'a tool' },
        options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
      });
      await h.flush();
      expect(h.session.permissionWaiting).toBe(true);
      expect(await h.session.restartAgent({ reattach: true, stop: true })).toBe(true);
      expect(h.session.permissionWaiting).toBe(false);
    });

    await it('serializes overlapping restarts: none returns, and no prompt spawns, before the old process ends', async () => {
      const h = harness({ slowClose: true, failAfterFirstOpen: true });
      await h.session.prompt('hello');
      expect(h.opened.length).toBe(1);
      let settled = 0;
      const count = (restarted: boolean): boolean => {
        settled += 1;
        return restarted;
      };
      const first = h.session.restartAgent().then(count);
      const second = h.session.restartAgent().then(count);
      const next = h.session.prompt('again');
      await h.flush();
      expect(h.closed()).toBe(1);
      expect(settled).toBe(0);
      expect(h.opened.length).toBe(1);
      h.finishClose();
      expect(await first).toBe(true);
      expect(await second).toBe(true);
      await next;
      expect(h.opened.length).toBe(2);
    });

    await it('leaves the pending conversation when a stored session is opened, and comes back to it', async () => {
      const h = fresh();
      h.session.bind(SESSION);
      expect(h.session.snapshot.startsConversation).toBe(false);
      expect(h.session.snapshot.sessionId).toBe(SESSION.id);
      h.session.startConversation(NEW_CWD);
      expect(h.session.snapshot.startsConversation).toBe(true);
      expect(h.session.snapshot.sessionId).toBe(null);
    });

    await it('ends where it began when Stop lands during the handshake: no session, no record', async () => {
      const h = fresh();
      const sent = h.session.prompt('hello');
      // The turn exists the moment `prompt` returns its promise, and the handshake has not finished:
      // Stop only records the intention, and `#runNewConversation` acts on it before `session/new`.
      h.session.stop();
      await sent;
      expect(h.created.length).toBe(0);
      expect(h.agent.sent.map((entry) => entry.method)).not.toContain('session/new');
      expect(h.agent.sent.map((entry) => entry.method)).not.toContain('session/prompt');
      expect(h.session.snapshot.state).toBe('stopped');
    });
  });

  // Opening a stored session reattaches it on the copy of the agent that holds its history.
  await describe('agent-session — the agent a stored session names', async () => {
    const BUNDLED: AgentCommand = {
      ...OPENCODE_COMMAND,
      title: 'bundled',
      program: '/synthetic/bundled',
      bundled: true,
    };
    const found = async (): Promise<RecordedResolution> => ({
      agent: { command: BUNDLED, source: 'bundled', version: '1.0.0', isolation: null },
    });

    await it('uses the window’s command when no resolver is wired — the pinned dev agent wins', async () => {
      const h = harness({ bind: false });
      h.session.bind({ ...SESSION, agent: { id: 'someone-else', source: 'bundled' } });
      await h.session.prompt('hello');
      expect(h.opened).toStrictEqual([OPENCODE_COMMAND]);
    });

    await it('asks the resolver for the record’s agent and copy, on the first prompt and not on bind', async () => {
      const asked: [string, AgentSource | undefined][] = [];
      const h = harness({
        bind: false,
        resolveAgent: async (id, source) => {
          asked.push([id, source]);
          return found();
        },
      });
      h.session.bind({ ...SESSION, agent: { id: 'opencode', source: 'bundled' } });
      expect(asked.length).toBe(0);
      await h.session.prompt('hello');
      expect(asked).toStrictEqual([['opencode', 'bundled']]);
      expect(h.opened).toStrictEqual([BUNDLED]);
    });

    await it('passes an absent source through as absent, which the resolver reads as host', async () => {
      const asked: (AgentSource | undefined)[] = [];
      const h = harness({
        bind: false,
        resolveAgent: async (_id, source) => {
          asked.push(source);
          return found();
        },
      });
      h.session.bind({ ...SESSION, agent: { id: 'opencode' } });
      await h.session.prompt('hello');
      expect(asked).toStrictEqual([undefined]);
    });

    await it('is a start failure naming why when the recorded copy is gone, and starts nothing', async () => {
      const problem = 'this session was started on the bundled opencode, which is not in this install';
      const h = harness({ bind: false, resolveAgent: async () => ({ problem }) });
      h.session.bind({ ...SESSION, agent: { id: 'opencode', source: 'bundled' } });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('start');
      expect(attachment.status === 'failed' && attachment.message).toBe(problem);
      expect(h.opened.length).toBe(0);
    });

    await it('lets a chat opened after a missing agent send again, and finds it once it is back', async () => {
      let installed = false;
      const h = harness({
        bind: false,
        resolveAgent: async () => (installed ? found() : { problem: 'pi is not found here' }),
      });
      h.session.bind({ ...SESSION, agent: { id: 'pi', source: 'host' } });
      await h.session.prompt('hello');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      h.session.bind({ id: 'ses_other', cwd: '/synthetic', agent: { id: 'opencode', source: 'host' } });
      expect(h.session.snapshot.attachment.status).toBe('none');
      installed = true;
      h.session.bind({ ...SESSION, agent: { id: 'pi', source: 'host' } });
      await h.session.prompt('again');
      expect(h.opened).toStrictEqual([BUNDLED]);
    });

    await it('does not restart the process for a second session on the same copy', async () => {
      const h = harness({ bind: false, resolveAgent: found });
      h.session.bind({ ...SESSION, agent: { id: 'opencode', source: 'bundled' } });
      await h.session.prompt('one');
      h.session.bind({ id: 'ses_other', cwd: '/synthetic', agent: { id: 'opencode', source: 'bundled' } });
      await h.session.prompt('two');
      expect(h.opened.length).toBe(1);
    });

    await it('replaces the process for a session held by the other copy', async () => {
      const h = harness({
        bind: false,
        failAfterFirstOpen: true,
        resolveAgent: async (_id, source) =>
          source === 'bundled'
            ? found()
            : { agent: { command: OPENCODE_COMMAND, source: 'host', version: null, isolation: null } },
      });
      h.session.bind({ ...SESSION, agent: { id: 'opencode', source: 'host' } });
      await h.session.prompt('one');
      expect(h.opened).toStrictEqual([OPENCODE_COMMAND]);
      h.session.bind({ id: 'ses_other', cwd: '/synthetic', agent: { id: 'opencode', source: 'bundled' } });
      expect(h.closed()).toBe(0);
      // The fixture has one transport, so the second process is refused; what is asserted is the
      // decision: the old process is ended and one for the other command is asked for.
      await h.session.prompt('two');
      expect(h.closed()).toBe(1);
      expect(h.opened).toStrictEqual([OPENCODE_COMMAND, BUNDLED]);
      expect(h.agent.calls('session/prompt').length).toBe(1);
    });
  });

  await describe('agent-session — turn context', async () => {
    await it("sends the context in front of the prompt, and records the person's words without it", async () => {
      const h = harness({ turnContext: () => 'SPOKEN-STYLE' });
      await h.session.prompt('wie spät ist es?');
      const call = h.agent.calls('session/prompt')[0]!.params as { prompt: { text: string }[] };
      expect(call.prompt[0]!.text).toBe('SPOKEN-STYLE\n\nwie spät ist es?');
      expect(h.entries.filter((e) => e.kind === 'user')[0]!.text).toBe('wie spät ist es?');
    });

    await it('keeps the words of an answer without the expression tags, and what the voice gets beside them', async () => {
      const h = harness({
        turnContext: () => voiceTurnContext(ELEVENLABS_TAGS),
        chunks: ['[lau', 'ghs] Gut. Siehe ', '[1] und [si'],
      });
      await h.session.prompt('und?');
      for (const lines of [h.entries, h.persisted.flatMap((write) => write.entries)]) {
        const said = lines.filter((e) => e.kind === 'agent');
        expect(said.map((e) => e.text).join('')).toBe('Gut. Siehe [1] und [si');
        expect(said.map((e) => e.spoken ?? e.text).join('')).toBe('[laughs] Gut. Siehe [1] und [si');
      }
    });

    await it('goes on taking them out when the voice has changed, and touches no other answer', async () => {
      let context: string | null = voiceTurnContext(ELEVENLABS_TAGS);
      const told = harness({ turnContext: () => context, chunks: ['[sighs] Ja.'] });
      await told.session.prompt('eins');
      context = null;
      await told.session.prompt('zwei');
      expect(told.entries.filter((e) => e.kind === 'agent').map((e) => e.text)).toStrictEqual(['Ja.', 'Ja.']);
      const typed = harness({ turnContext: () => voiceTurnContext(null), chunks: ['[sighs] Ja.'] });
      await typed.session.prompt('eins');
      expect(typed.entries.filter((e) => e.kind === 'agent').map((e) => e.text)).toStrictEqual([
        '[sighs] Ja.',
      ]);
    });

    await it('sends a slash command without the context, so the agent still sees a command', async () => {
      // ACP runs a command only when the prompt starts with `/name`; hands-free sets a context.
      const h = harness({ turnContext: () => 'SPOKEN-STYLE' });
      await h.session.prompt('/compact');
      const call = h.agent.calls('session/prompt')[0]!.params as { prompt: { text: string }[] };
      expect(call.prompt[0]!.text).toBe('/compact');
    });

    await it("sends a message's own note after the context, and records neither", async () => {
      const h = harness({ turnContext: () => 'SPOKEN-STYLE' });
      await h.session.prompt('wie spät ist es?', [], 'DICTATED');
      await h.session.prompt('und jetzt?');
      const calls = h.agent
        .calls('session/prompt')
        .map((c) => (c.params as { prompt: { text: string }[] }).prompt[0]!.text);
      expect(calls[0]).toBe('SPOKEN-STYLE\n\nDICTATED\n\nwie spät ist es?');
      // The note belongs to one message: the next one goes without it.
      expect(calls[1]).toBe('SPOKEN-STYLE\n\nund jetzt?');
      const shown = h.entries.filter((e) => e.kind === 'user').map((e) => e.text);
      // `FixtureAgent` echoes what it was sent, context and note included: that echo is no second bubble.
      expect(shown).toStrictEqual(['wie spät ist es?', 'und jetzt?']);
      expect(shown.some((text) => text.includes('DICTATED') || text.includes('SPOKEN-STYLE'))).toBe(false);
    });

    await it('sends a note alone when there is no context, and none in front of a command', async () => {
      const h = harness();
      await h.session.prompt('hallo', [], 'DICTATED');
      await h.session.prompt('/compact', [], 'DICTATED');
      const calls = h.agent
        .calls('session/prompt')
        .map((c) => (c.params as { prompt: { text: string }[] }).prompt[0]!.text);
      expect(calls).toStrictEqual(['DICTATED\n\nhallo', '/compact']);
    });

    await it('adds nothing when the context is null', async () => {
      const h = harness({ turnContext: () => null });
      await h.session.prompt('hallo');
      const call = h.agent.calls('session/prompt')[0]!.params as { prompt: { text: string }[] };
      expect(call.prompt[0]!.text).toBe('hallo');
    });
  });

  await describe('agent-session — the stream', async () => {
    await it("records the person's own prompt before anything is sent", async () => {
      // It has to be on screen while the handshake is still running; a prompt that appeared only after
      // `session/prompt` was accepted would look lost for the seconds a cold agent takes.
      const h = harness();
      const sent = h.session.prompt('why is this slow?');
      await h.flush();
      expect(h.entries[0]).toStrictEqual({
        kind: 'user',
        text: 'why is this slow?',
        at: h.entries[0]?.at,
        sessionId: SESSION.id,
        // One whole message: it never merges into the user line before it.
        prompt: true,
      });
      await sent;
    });

    await it("streams the agent's chunks in arrival order, one batch at a time", async () => {
      const h = harness({ chunks: ['first ', 'answer'] });
      await h.session.prompt('hello');
      const texts = h.entries.filter((e) => e.kind === 'agent').map((e) => e.text);
      expect(texts).toStrictEqual(['first ', 'answer']);
      // Two notifications, two batches: batching would hold the first token the person is waiting for.
      const batches = h.persisted.filter((batch) => batch.entries.some((entry) => entry.kind === 'agent'));
      expect(batches.length).toBe(2);
    });

    await it("drops the agent's echo of our prompt, and keeps anything else", async () => {
      const h = harness();
      await h.session.prompt('why is this slow?');
      // `FixtureAgent` echoes the prompt as `user_message_chunk`, exactly like opencode does.
      const users = h.entries.filter((entry) => entry.kind === 'user');
      expect(users.length).toBe(1);
      expect(users[0]?.text).toBe('why is this slow?');
    });

    await it('ignores an update that belongs to another session', async () => {
      // opencode announces child sessions on the same connection; filing one in this record would make
      // the file disagree with the agent.
      const h = harness();
      await h.session.prompt('hello');
      const before = h.entries.length;
      h.agent.calls('session/prompt');
      // Push an update for a different session straight down the fixture's transport.
      const listener = h.agent.transport as unknown as { write: (data: string) => void };
      listener.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 9999,
          method: 'session/prompt',
          params: { sessionId: 'ses_other', prompt: [{ type: 'text', text: 'child' }] },
        }),
      );
      await h.flush();
      expect(h.entries.length).toBe(before);
    });

    await it('persists every batch to the session it belongs to', async () => {
      const h = harness({ chunks: ['one', 'two'] });
      await h.session.prompt('hello');
      expect(h.persisted.length).toBeGreaterThan(0);
      // **One assertion, not one per batch.** The claim is "every batch belongs to this session", and
      // how many batches a turn produced is a property of how the stream arrived — so a loop here makes
      // the *assertion count* of the whole suite depend on batching, which is how a run can print a
      // different number of assertions than the run before it on the same code. Comparing the distinct
      // session ids says the same thing and always costs one.
      expect([...new Set(h.persisted.map((batch) => batch.sessionId))]).toStrictEqual([SESSION.id]);
    });

    await it('records the history an agent replays on load exactly once, not twice', async () => {
      // `FixtureAgent.loadSession` replays its chunks as `session/update`, and it uses the same
      // `chunks` list for the prompt turn. So one `load` plus one turn would be **two** occurrences of
      // the word if lotsman recorded the replay — and lotsman already has that conversation on disk, so
      // writing it again is a duplication in the store, not a detail.
      //
      // `reattach` runs before `runTurn` subscribes, which is what makes this one. Measured here rather
      // than reasoned about, because the ordering is the whole claim.
      const h = harness({ chunks: ['replayed'] });
      await h.session.prompt('hello');
      expect(h.agent.calls('session/load').length).toBe(1);
      const occurrences = h.entries.filter((entry) => entry.text === 'replayed');
      expect(occurrences.length).toBe(1);
    });
  });

  await describe('agent-session — the host’s MCP servers', async () => {
    const SERVERS: McpServer[] = [
      { name: 'steuer', command: '/app/bin/steuer', args: ['mcp'], env: [{ name: 'A', value: 'b' }] },
      { type: 'http', name: 'remote', url: 'https://example.invalid/mcp', headers: [] },
    ];

    await it('sends [] in session/new and nothing extra in session/load by default', async () => {
      const fresh = harness({ bind: false });
      fresh.session.startConversation('/synthetic/project');
      await fresh.session.prompt('hello');
      const created = fresh.agent.calls('session/new')[0]?.params as { mcpServers: unknown };
      expect(created.mcpServers).toStrictEqual([]);
      // Said on the record too: without the field it would mean every server (ADR 0052).
      expect(fresh.created[0]?.mcp).toStrictEqual([]);

      const stored = harness();
      await stored.session.prompt('hello');
      const loaded = stored.agent.calls('session/load')[0]?.params as { mcpServers: unknown };
      expect(loaded.mcpServers).toStrictEqual([]);
    });

    await it('passes the list unchanged to session/new', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS });
      h.session.startConversation('/synthetic/project');
      await h.session.prompt('hello');
      const params = h.agent.calls('session/new')[0]?.params as { mcpServers: unknown };
      expect(params.mcpServers).toStrictEqual(SERVERS);
    });

    await it('passes the list unchanged to the reattach of a stored session', async () => {
      const h = harness({ mcpServers: SERVERS });
      await h.session.prompt('hello');
      const params = h.agent.calls('session/load')[0]?.params as { mcpServers: unknown };
      expect(params.mcpServers).toStrictEqual(SERVERS);
    });
  });

  await describe('agent-session — MCP server toggles', async () => {
    const SERVERS: McpServer[] = [
      { name: 'steuer', command: '/app/bin/steuer', args: ['mcp'], env: [] },
      { type: 'http', name: 'remote', url: 'https://example.invalid/mcp', headers: [] },
    ];
    const resumes = (h: Harness) => h.agent.calls('session/resume');

    const listOf = (params: unknown): string[] =>
      ((params as { mcpServers?: McpServer[] } | undefined)?.mcpServers ?? []).map((s) => s.name);
    const named = (h: Harness, method: string, at = 0): string[] => listOf(h.agent.calls(method)[at]?.params);
    const shown = (h: Harness) => h.session.mcpToggles.toggles.map((t) => t.on);

    await it('starts a new conversation with the defaults, and its record says which (ADR 0052)', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, mcpDefaults: ['steuer'] });
      h.session.startConversation('/synthetic/project');
      expect(shown(h)).toStrictEqual([true, false]);
      await h.session.prompt('hello');
      expect(named(h, 'session/new')).toStrictEqual(['steuer']);
      expect(h.created[0]?.mcp).toStrictEqual(['steuer']);
      // The next new chat is on the defaults again, not on what this one had.
      h.session.setMcpServer('remote', true);
      h.session.startConversation('/synthetic/project');
      expect(shown(h)).toStrictEqual([true, false]);
    });

    await it('switches on, with the next message, a server that was off from the start', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, mcpDefaults: ['steuer'] });
      h.session.startConversation('/synthetic/project');
      await h.session.prompt('one');
      const id = h.created[0]!.id;
      expect(h.session.mcpToggles.selectable).toBe(true);
      h.session.setMcpServer('remote', true);
      expect(h.savedMcp).toStrictEqual([{ id, names: ['steuer', 'remote'] }]);
      expect(resumes(h).length).toBe(0);
      await h.session.prompt('two');
      expect(named(h, 'session/resume')).toStrictEqual(['steuer', 'remote']);
      await h.session.prompt('three');
      expect(resumes(h).length).toBe(1);
      h.session.setMcpServer('remote', false);
      await h.session.prompt('four');
      expect(named(h, 'session/resume', 1)).toStrictEqual(['steuer']);
    });

    await it('gives a stored session the servers on its record, whatever is on by default now', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, mcpDefaults: ['steuer'] });
      h.session.bind({ ...SESSION, mcp: ['remote', 'removed-since'] });
      expect(shown(h)).toStrictEqual([false, true]);
      await h.session.prompt('hello');
      expect(named(h, 'session/load')).toStrictEqual(['remote']);
      // Switching another one on keeps the name that has no server right now.
      h.session.setMcpServer('steuer', true);
      expect(h.savedMcp).toStrictEqual([{ id: SESSION.id, names: ['remote', 'removed-since', 'steuer'] }]);
    });

    await it('a session from before the field keeps every server; one with none keeps none', async () => {
      const old = harness({ mcpServers: SERVERS, mcpDefaults: ['steuer'] });
      await old.session.prompt('hello');
      expect(named(old, 'session/load')).toStrictEqual(['steuer', 'remote']);
      const none = harness({ bind: false, mcpServers: SERVERS });
      none.session.bind({ ...SESSION, mcp: [] });
      await none.session.prompt('hello');
      expect(named(none, 'session/load')).toStrictEqual([]);
    });

    await it('has the same servers after its agent died and started again', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, mcpDefaults: ['steuer'], respawn: {} });
      h.session.bind({ ...SESSION, mcp: ['remote'] });
      await h.session.prompt('one');
      h.session.setMcpServer('steuer', true);
      h.agent.vanish();
      await h.session.prompt('two');
      expect(h.agents.length).toBe(2);
      expect(listOf(h.agents[1]!.calls('session/load')[0]?.params)).toStrictEqual(['steuer', 'remote']);
    });

    await it('starts with exactly the servers a start names, once', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, mcpDefaults: ['steuer'] });
      h.session.startConversation('/synthetic/project');
      h.session.chooseNewChatServers(['remote']);
      await h.session.prompt('hello');
      expect(named(h, 'session/new')).toStrictEqual(['remote']);
      h.session.chooseNewChatServers(['steuer']);
      expect(shown(h)).toStrictEqual([false, true]);
    });

    await it('holds a change back while work runs in the background, and says so', async () => {
      const h = harness({ mcpServers: SERVERS });
      await h.session.prompt('start the tests in the background');
      const task = { asyncTaskId: 'task_fixture' };
      h.agent.pushUpdate(SESSION.id, {
        ...task,
        sessionUpdate: 'async_task_spawned',
        name: 'run the suite',
        taskType: 'bash',
      });
      await h.flush();
      h.session.setMcpServer('remote', false);
      expect(h.session.mcpToggles.toggles[0]?.tooltip.startsWith('Work runs in the background.')).toBe(true);
      await h.session.prompt('two');
      expect(resumes(h).length).toBe(0);
      h.agent.pushUpdate(SESSION.id, {
        ...task,
        sessionUpdate: 'async_task_state_update',
        state: 'completed',
      });
      await h.flush();
      await h.session.prompt('three');
      expect(named(h, 'session/resume')).toStrictEqual(['steuer']);
    });

    await it('Pi gets a changed list as a new process that loads the session again (ADR 0026)', async () => {
      const pi = { capabilities: { sessionCapabilities: {} } };
      const h = harness({ ...pi, bind: false, command: PI_COMMAND, mcpServers: SERVERS, respawn: pi });
      h.session.bind({ ...SESSION, mcp: ['steuer'] });
      const names = (at: number) =>
        (JSON.parse(h.opened[at]!.env!['LOTSMAN_MCP_SERVERS']!) as { name: string }[]).map((s) => s.name);
      await h.session.prompt('one');
      expect(names(0)).toStrictEqual(['steuer']);
      expect(h.session.mcpToggles.selectable).toBe(true);
      h.session.setMcpServer('remote', true);
      await h.session.prompt('two');
      expect(names(1)).toStrictEqual(['steuer', 'remote']);
      expect(h.agents[1]!.calls('session/load').length).toBe(1);
      expect(h.agents[1]!.calls('session/new').length).toBe(0);
      await h.session.prompt('three');
      expect(h.opened.length).toBe(2);
    });

    await it('no switch for an agent that starts its own servers whatever it is told', async () => {
      const of = (unheld: boolean) => {
        const h = harness({ bind: false, command: PI_COMMAND, ownNames: ['files'], mcpDefaults: [], unheld });
        h.session.startConversation('/synthetic/project');
        return h.session.mcpToggles;
      };
      expect(of(false).toggles.map(({ name, on }) => [name, on])).toStrictEqual([['@pi', false]]);
      expect(of(true).toggles.length).toBe(0);
      // It has them all the same, and a session that takes over is told so.
      expect(of(true).alsoOn).toStrictEqual(['@pi']);
    });

    await it('Claude is told which servers of its files stay off, in every session call', async () => {
      const KNOWN = [
        { name: 'steuer', offered: true },
        { name: 'remote', offered: true },
        { name: 'gone-for-good', offered: false },
      ];
      const claude = {
        command: CLAUDE_COMMAND,
        mcpServers: SERVERS,
        mcpKnown: KNOWN,
        ownNames: ['files', 'steuer'],
      };
      const sdk = (h: Harness, method: string, at = 0) =>
        (h.agent.calls(method)[at]?.params as { _meta?: { claudeCode?: { options?: unknown } } } | undefined)
          ?._meta?.claudeCode?.options;
      const denied = (...names: string[]) => ({
        settings: { deniedMcpServers: names.map((serverName) => ({ serverName })) },
      });
      const only = { strictMcpConfig: true, settings: { disableClaudeAiConnectors: true } };

      const h = harness({ ...claude, bind: false, mcpDefaults: ['steuer', '@claude', '@pi'] });
      h.session.startConversation('/synthetic/project');
      const own = h.session.mcpToggles.toggles[2]!;
      expect([own.name, own.on, own.detail]).toStrictEqual(['@claude', true, 'files']);
      await h.session.prompt('one');
      expect(sdk(h, 'session/new')).toStrictEqual(denied('remote', 'gone-for-good'));
      // The mark of another agent is not this session's business.
      expect(h.created[0]?.mcp).toStrictEqual(['steuer', '@claude']);
      h.session.setMcpServer('@claude', false);
      await h.session.prompt('two');
      expect(sdk(h, 'session/resume')).toStrictEqual(only);
      expect(named(h, 'session/resume')).toStrictEqual(['steuer']);
      expect(h.savedMcp[0]?.names).toStrictEqual(['steuer']);
      await h.session.prompt('three');
      expect(resumes(h).length).toBe(1);

      const stored = harness({ ...claude, bind: false, mcpDefaults: ['steuer', '@claude'] });
      stored.session.bind({ ...SESSION, agent: { id: 'claude', source: 'host' }, mcp: ['remote'] });
      await stored.session.prompt('hello');
      expect(sdk(stored, 'session/load')).toStrictEqual(only);

      // From before the field: everything as it was, but for what the person switched off for good.
      const old = harness({ ...claude, bind: false });
      old.session.bind({ ...SESSION, agent: { id: 'claude', source: 'host' } });
      await old.session.prompt('hello');
      expect(sdk(old, 'session/load')).toStrictEqual(denied('gone-for-good'));
    });

    await it('says what is on where the agent’s files name nothing, and sends nothing without the switch', async () => {
      const h = harness({ command: CLAUDE_COMMAND, bind: false, mcpDefaults: ['@claude'], ownNames: [] });
      h.session.startConversation('/synthetic/project');
      expect(h.session.mcpToggles.visible).toBe(false);
      expect(h.session.mcpToggles.alsoOn).toStrictEqual(['@claude']);
      const plain = harness({ command: CLAUDE_COMMAND, bind: false, mcpDefaults: [] });
      plain.session.startConversation('/synthetic/project');
      await plain.session.prompt('hello');
      expect('_meta' in (plain.agent.calls('session/new')[0]!.params as object)).toBe(false);
    });

    await it('opencode gets its own servers switched as a new process, its list with a resume', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS, ownNames: ['files'], respawn: {} });
      h.session.bind({ ...SESSION, mcp: ['steuer', '@opencode'] });
      const layer = (at: number) =>
        JSON.parse(h.opened[at]!.env!['OPENCODE_CONFIG_CONTENT']!) as {
          mcp: Record<string, { enabled: boolean }>;
          policies?: unknown[];
        };
      await h.session.prompt('one');
      expect(Object.keys(layer(0).mcp)).toStrictEqual(['steuer', 'remote']);
      expect(layer(0).policies).toBeUndefined();
      h.session.setMcpServer('remote', true);
      await h.session.prompt('two');
      expect(h.opened.length).toBe(1);
      h.session.setMcpServer('@opencode', false);
      await h.session.prompt('three');
      expect(h.opened.length).toBe(2);
      expect(layer(1).mcp['files']?.enabled).toBe(false);
      expect(layer(1).policies?.length).toBe(3);
      expect(listOf(h.agents[1]!.calls('session/load')[0]?.params)).toStrictEqual(['steuer', 'remote']);
    });

    await it('offers no toggles for a host without servers', async () => {
      const h = harness();
      expect(h.session.mcpToggles.visible).toBe(false);
    });

    await it('disables the toggles and never resumes when the agent offers no session/resume', async () => {
      const h = harness({ mcpServers: SERVERS, capabilities: { sessionCapabilities: {} } });
      await h.session.prompt('one');
      expect(h.session.mcpToggles.selectable).toBe(false);
      h.session.setMcpServer('remote', false);
      expect(h.session.mcpToggles.toggles.map((t) => t.on)).toEqualArray([true, true]);
      await h.session.prompt('two');
      expect(resumes(h).length).toBe(0);
      expect(h.agent.calls('session/new').length).toBe(0);
    });

    await it('sends a list chosen before the first prompt with session/new', async () => {
      const h = harness({ bind: false, mcpServers: SERVERS });
      h.session.startConversation('/synthetic/project');
      h.session.setMcpServer('steuer', false);
      await h.session.prompt('hello');
      const params = h.agent.calls('session/new')[0]?.params as { mcpServers: McpServer[] };
      expect(params.mcpServers.map((s) => s.name)).toEqualArray(['remote']);
      expect(h.session.mcpToggles.toggles.map((t) => t.on)).toEqualArray([false, true]);
    });
  });

  await describe('agent-session — the gate, with no surface that can ask', async () => {
    const PERMISSION = [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    ];

    await it('refuses a permission request rather than allowing it', async () => {
      // Guardrail 2, still true where there is nobody to ask: the CLI and any surface that does not
      // implement `onPermission` get `cancelled`, and "no dialog" must never become "allowed".
      const h = harness({ permissionOptions: PERMISSION });
      await h.session.prompt('do a thing');
      expect(h.agent.permissionAsked.length).toBe(1);
      expect(h.agent.permissionOutcomes[0]?.outcome.outcome).toBe('cancelled');
    });

    await it('answers with no option id, because no decision was made', async () => {
      const h = harness({ permissionOptions: PERMISSION });
      await h.session.prompt('do a thing');
      const outcome = h.agent.permissionOutcomes[0]?.outcome;
      // `null` is the one answer any gate may give, and it is `cancelled` — not `reject`, because lotsman
      // did not pick one of the agent's options on a person's behalf.
      expect(outcome).toStrictEqual({ outcome: 'cancelled' });
    });

    await it('writes the decision into the transcript, so it is not a silent denial', async () => {
      const h = harness({ permissionOptions: PERMISSION });
      await h.session.prompt('do a thing');
      const line = h.entries.find((entry) => entry.text.startsWith('not answered:'));
      expect(line?.text).toContain('write a file');
    });

    await it('does not hang the turn — the agent is answered while its request is fresh', async () => {
      const h = harness({ permissionOptions: PERMISSION });
      await h.session.prompt('do a thing');
      // The turn settled rather than waiting for a dialog nobody will show.
      expect(h.session.turnRunning).toBe(false);
      expect(h.snapshots[h.snapshots.length - 1]?.state).toBe('idle');
    });
  });

  await describe('agent-session — a read outside the working folder', async () => {
    const place = (): { cwd: string; outside: string; inside: string } => {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-read-'));
      const cwd = join(root, 'project');
      const memory = join(root, 'memory');
      mkdirSync(cwd);
      mkdirSync(memory);
      writeFileSync(join(memory, 'MEMORY.md'), 'remember this\n');
      writeFileSync(join(cwd, 'inside.txt'), 'in the folder\n');
      return { cwd, outside: join(memory, 'MEMORY.md'), inside: join(cwd, 'inside.txt') };
    };

    await it('asks, and serves the file only after a yes; the question is in the transcript', async () => {
      const where = place();
      const asked: string[] = [];
      const h = harness({
        cwd: where.cwd,
        requestFileSystem: 'read',
        fileSystemPath: where.outside,
        onPermission: async (question) => {
          asked.push(question.view.locations[0] ?? '');
          return 'allow-once';
        },
      });
      await h.session.prompt('read it');
      await h.waitUntil(() => h.agent.fileSystemAnswers.length > 0);
      expect(asked.length).toBe(1);
      expect(h.agent.fileSystemAnswers[0]?.result).toStrictEqual({ content: 'remember this\n' });
      expect(h.entries.some((entry) => entry.text.startsWith('allowed once:'))).toBe(true);
    });

    await it('asks in auto mode too — a mode never waves a file outside the folder through', async () => {
      const where = place();
      let asked = 0;
      const h = harness({
        cwd: where.cwd,
        permissionMode: 'auto',
        requestFileSystem: 'read',
        fileSystemPath: where.outside,
        onPermission: async () => {
          asked += 1;
          return 'reject-once';
        },
      });
      await h.session.prompt('read it');
      await h.waitUntil(() => h.agent.fileSystemAnswers.length > 0);
      expect(asked).toBe(1);
      expect(h.agent.fileSystemAnswers[0]?.error).toBeTruthy();
    });

    await it('refuses with nobody to ask, and for a path inside the folder, as before', async () => {
      const where = place();
      const nobody = harness({ cwd: where.cwd, requestFileSystem: 'read', fileSystemPath: where.outside });
      await nobody.session.prompt('read it');
      await nobody.waitUntil(() => nobody.agent.fileSystemAnswers.length > 0);
      expect(nobody.agent.fileSystemAnswers[0]?.error).toBeTruthy();

      let asked = 0;
      const inside = harness({
        cwd: where.cwd,
        requestFileSystem: 'read',
        fileSystemPath: where.inside,
        onPermission: async () => {
          asked += 1;
          return 'allow-once';
        },
      });
      await inside.session.prompt('read it');
      await inside.waitUntil(() => inside.agent.fileSystemAnswers.length > 0);
      expect(asked).toBe(0);
      expect(inside.agent.fileSystemAnswers[0]?.error).toBeTruthy();
    });

    await it('"always in this chat" covers that directory only, and only for this chat', async () => {
      const where = place();
      let asked = 0;
      const h = harness({
        cwd: where.cwd,
        requestFileSystem: 'read',
        fileSystemPath: where.outside,
        onPermission: async () => {
          asked += 1;
          return 'allow-always';
        },
      });
      await h.session.prompt('first');
      await h.session.prompt('second');
      await h.waitUntil(() => h.agent.fileSystemAnswers.length > 1);
      expect(asked).toBe(1);
      expect(h.agent.fileSystemAnswers.map((answer) => answer.result !== undefined)).toStrictEqual([
        true,
        true,
      ]);
      expect(JSON.stringify(h.persisted)).not.toContain('allow-always"],');
    });

    await it('writes outside the folder stay refused, whatever was allowed', async () => {
      const where = place();
      const h = harness({
        cwd: where.cwd,
        requestFileSystem: 'write',
        fileSystemPath: where.outside,
        onPermission: async () => 'allow-always',
      });
      await h.session.prompt('write it');
      await h.waitUntil(() => h.agent.fileSystemAnswers.length > 0);
      expect(h.agent.fileSystemAnswers[0]?.error).toBeTruthy();
    });
  });

  await describe('agent-session — auto permission mode', async () => {
    const PERMISSION = [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    ];

    await it('answers allow_once itself, never an *_always, and writes it into the transcript', async () => {
      let asked = 0;
      const h = harness({
        permissionOptions: PERMISSION,
        permissionMode: 'auto',
        onPermission: async () => {
          asked += 1;
          return null;
        },
      });
      await h.session.prompt('do a thing');
      expect(asked).toBe(0);
      expect(h.agent.permissionOutcomes[0]).toStrictEqual({
        outcome: { outcome: 'selected', optionId: 'allow' },
      });
      expect(h.entries.some((entry) => entry.text.startsWith('allowed automatically'))).toBe(true);
    });

    await it('stays manual by default: with nobody to ask the answer is still cancelled', async () => {
      const h = harness({ permissionOptions: PERMISSION });
      await h.session.prompt('do a thing');
      expect(h.agent.permissionOutcomes[0]?.outcome.outcome).toBe('cancelled');
    });

    await it('the mode is not in the session record (guardrail 1)', async () => {
      const h = harness({ permissionOptions: PERMISSION, permissionMode: 'auto' });
      await h.session.prompt('do a thing');
      expect(JSON.stringify(h.persisted)).not.toContain('permissionMode');
    });

    await it('a mode proposed for a new chat is that chat’s only, never the default (ADR 0021)', async () => {
      const h = harness({ permissionOptions: PERMISSION });
      h.session.chooseNewChatMode('auto');
      expect(h.session.permissionMode).toBe('manual');
      h.session.startConversation('/synthetic/project');
      h.session.chooseNewChatMode('auto');
      expect(h.session.permissionMode).toBe('auto');
      await h.session.prompt('do a thing');
      expect(h.agent.permissionOutcomes[0]?.outcome.outcome).toBe('selected');
      h.session.startConversation('/synthetic/project');
      expect(h.session.permissionMode).toBe('manual');
    });

    await it('a continued session starts in Manual although the default is Auto (ADR 0045)', async () => {
      const h = harness({ permissionOptions: PERMISSION, permissionMode: 'auto' });
      expect(h.session.permissionMode).toBe('auto');
      h.session.setSessionMode('manual');
      expect(h.session.permissionMode).toBe('manual');
      await h.session.prompt('do a thing');
      expect(h.agent.permissionOutcomes[0]?.outcome.outcome).toBe('cancelled');
      // The memory watchdog ends idle agents (`restIdle`): the next one is asked in the same mode.
      expect(await h.session.restartAgent({ keepLimits: true })).toBe(true);
      expect(h.session.permissionMode).toBe('manual');
      // That session only: the default of the next chat is untouched.
      h.session.startConversation('/synthetic/project');
      expect(h.session.permissionMode).toBe('auto');
    });
  });

  await describe('agent-session — the gate, with a surface that asks', async () => {
    const PERMISSION = [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    ];

    await it('asks the surface, and answers the agent with the option that was pressed', async () => {
      const asked: string[] = [];
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: async (question) => {
          asked.push(question.view.tool);
          return 'allow';
        },
      });
      await h.session.prompt('do a thing');
      expect(asked.length).toBe(1);
      expect(asked[0]).toContain('write a file');
      expect(h.agent.permissionOutcomes[0]?.outcome).toStrictEqual({
        outcome: 'selected',
        optionId: 'allow',
      });
    });

    await it('a surface that never offered that id cannot get it allowed', async () => {
      // The fail-closed rule, end to end and over the wire: a dialog resolving with `"close"` — its
      // dismissal id — must not come back as an allow. This is the assertion that would break first if
      // `decideFromView` ever mapped an unknown id to `allowed`.
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: async () => 'close',
      });
      await h.session.prompt('do a thing');
      expect(h.agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'cancelled' });
    });

    await it('a dismissing surface is recorded as "not answered", not as a refusal', async () => {
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: async () => 'close',
      });
      await h.session.prompt('do a thing');
      const line = h.entries.find((entry) => entry.text.startsWith('not answered:'));
      expect(line?.text).toContain('dismissed');
    });

    await it('the turn goes into waiting-for-you while the question is up', async () => {
      // `composer-state.ts` already renders this state; the dialog is what makes it reachable, so
      // without this the state would still be dead code with a widget pointing at it.
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: async () => {
          expect(h.session.snapshot.state).toBe('waiting-for-you');
          return 'reject';
        },
      });
      await h.session.prompt('do a thing');
      // …and leaves it when the answer arrives.
      expect(h.snapshots.map((snapshot) => snapshot.state)).toContain('waiting-for-you');
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('a second request while one is up waits its turn instead of stacking', async () => {
      // **What this measures, precisely.** The fixture's burst asks twice without waiting, which is
      // how an agent doing parallel tool calls behaves — but the serialisation that makes them arrive
      // one at a time happens in `AcpClient.#enqueuePermission` (`packages/acp/src/client.ts`), not in
      // this controller, and `permission-queue.test.ts` measures that layer's concurrency peak. So this
      // is an end-to-end test, not a desk test: it says the whole chain (fixture → client queue →
      // controller gate → desk → surface) shows the person two questions, in order, and answers both.
      // The desk's own queue is tested directly in `permission.test.ts`, where nothing upstream can
      // make it pass by luck.
      const shown: string[] = [];
      const h = harness({
        permissionOptions: PERMISSION,
        permissionBurst: 2,
        onPermission: async (question) => {
          shown.push(question.id);
          return 'reject';
        },
      });
      await h.session.prompt('do a thing');
      expect(shown.length).toBe(2);
      expect(new Set(shown).size).toBe(2);
      // Both answered, both refused, and the turn ended rather than hanging.
      expect(h.agent.permissionOutcomes.length).toBe(2);
      expect(h.agent.permissionOutcomes.every((outcome) => outcome?.outcome.outcome === 'selected')).toBe(
        true,
      );
      expect(h.session.turnRunning).toBe(false);
    });

    await it('Stop with a dialog up answers it cancelled rather than leaving the turn waiting', async () => {
      // The surface never answers, which is what a dialog a person walked away from looks like from
      // here. Stop has to settle it — otherwise the turn is waiting on a question nobody will ever see.
      const states: string[] = [];
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: () => {
          states.push(h.session.snapshot.state);
          return new Promise<string | null>(() => {});
        },
      });
      const turn = h.session.prompt('do a thing');
      await h.waitUntil(() => states.length > 0);
      // The state is read from inside the hook, which is the moment the question is actually up: a
      // fixed number of microtask ticks is only an approximation of when the fixture got there.
      expect(states).toStrictEqual(['waiting-for-you']);
      h.session.stop();
      await turn;
      // `cancelled` and not `refusal`: the request was answered, and the answer was that nobody
      // chose. The fixture's own turn then ends, which is what makes `await turn` return.
      expect(h.agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'cancelled' });
      expect(h.session.turnRunning).toBe(false);
    });

    await it('an answer that arrives after the Stop cannot turn cancelled into an allow', async () => {
      // The dialog's promise resolves *after* the Stop, with the allowing id. A surface that does that
      // is not misbehaving — GTK settles a dialog in either order while it is being torn down — so the
      // question is whether the answer lotsman already gave can still be an allow. It cannot: the desk
      // holds no open question, so the late id lands on nothing and the outcome is already `cancelled`.
      let release: (id: string) => void = () => {};
      const asked = new Promise<void>((resolve) => {
        release = () => resolve();
      });
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: () =>
          new Promise<string>((resolve) => {
            void asked.then(() => resolve('allow'));
          }),
      });
      const turn = h.session.prompt('do a thing');
      await h.waitUntil(() => h.snapshots.some((snapshot) => snapshot.state === 'waiting-for-you'));
      h.session.stop();
      // Only now, with the turn already over, does the surface offer the allowing id.
      release('allow');
      await turn;
      expect(h.agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'cancelled' });
      // And only one answer ever reached the wire: the late one had nothing to attach to.
      expect(h.agent.permissionOutcomes.length).toBe(1);
    });

    await it('an agent that dies mid-question settles it, and says why', async () => {
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: () => new Promise<string | null>(() => {}),
      });
      const turn = h.session.prompt('do a thing');
      await h.flush();
      // The transport ends with the question still up: `#reportFailure` is the path that settles it.
      h.agent.vanish();
      await turn;
      // Nothing goes back over a dead wire — the agent is gone — so the assertion is on lotsman's own
      // record: the question is settled, and the line says `agent-gone` rather than claiming a person
      // refused anything.
      expect(h.session.snapshot.attachment.status).toBe('gone');
      const line = h.entries.find((entry) => entry.text.startsWith('not answered:'));
      expect(line?.text).toContain('agent-gone');
    });

    await it('the staged request for LOTSMAN_APP_PERMISSION goes through the same gate', async () => {
      // Not a dialog built for a screenshot: the real ask, with all four option kinds on the wire, so
      // what a screenshot shows is the gate's behaviour rather than a fixture's convenience. All four
      // reach the surface, in `orderOptions`' order — the `*_always` kinds are relayed, not filtered.
      const shown: string[] = [];
      const h = harness({
        onPermission: async (question) => {
          shown.push(...question.view.options.map((option) => option.optionId));
          return 'reject-once';
        },
      });
      const answer = await h.session.stagePermissionRequest();
      expect(shown).toStrictEqual(['reject-once', 'allow-once', 'allow-always', 'reject-always']);
      expect(answer).toStrictEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
    });

    await it('an "always allow" pressed on the staged request goes back with that exact id', async () => {
      // The pass-through end to end, through the controller and over the wire: lotsman relays the agent's
      // own option id and adds nothing. The agent is what remembers the decision, so this is not a
      // promise lotsman made.
      const h = harness({
        onPermission: async () => 'allow-always',
      });
      const answer = await h.session.stagePermissionRequest();
      expect(answer).toStrictEqual({ outcome: { outcome: 'selected', optionId: 'allow-always' } });
    });

    await it('the staged request records nothing — a question no agent asked is not history', async () => {
      // The staged request is a fixture, and `AGENTS.md` is explicit that the transcript is a *record
      // of what happened*. Writing "declined: Write src/hello.ts" into a real session file because a dev
      // hook was set would put a decision nobody made into somebody's conversation history — and it
      // would land in whichever session happens to be open.
      const h = harness({ bind: false });
      h.session.bind(SESSION);
      h.session.dismissPermission('dismissed');
      await h.session.stagePermissionRequest();
      expect(h.entries.filter((entry) => entry.text.includes('src/hello.ts'))).toStrictEqual([]);
      expect(h.persisted).toStrictEqual([]);
    });

    await it('the window can name its own ending, so a Stop and a close read differently', async () => {
      // Both are `cancelled` over the wire and they are not the same sentence: `dismissPermission`
      // is how the surface says *which* one, and without it every window-closed question would be
      // recorded as the vaguer `dismissed` that the dialog's own close produces.
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: () => new Promise<string | null>(() => {}),
      });
      const turn = h.session.prompt('do a thing');
      await h.waitUntil(() => h.snapshots.some((snapshot) => snapshot.state === 'waiting-for-you'));
      h.session.dismissPermission('window-closed');
      await turn;
      expect(h.agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'cancelled' });
      const line = h.entries.find((entry) => entry.text.startsWith('not answered:'));
      expect(line?.text).toContain('window-closed');
      // A second call is a no-op rather than an error: the window's close handler and
      // `shutdown()` both ask, and only the first has a question to settle.
      expect(() => h.session.dismissPermission('turn-cancelled')).not.toThrow();
    });

    await it('a Stop names turn-cancelled rather than the vaguer dismissed', async () => {
      const h = harness({
        permissionOptions: PERMISSION,
        onPermission: () => new Promise<string | null>(() => {}),
      });
      const turn = h.session.prompt('do a thing');
      await h.waitUntil(() => h.snapshots.some((snapshot) => snapshot.state === 'waiting-for-you'));
      h.session.stop();
      await turn;
      const line = h.entries.find((entry) => entry.text.startsWith('not answered:'));
      expect(line?.text).toContain('turn-cancelled');
    });
  });

  await describe('agent-session — stopping', async () => {
    await it('sends session/cancel and stays in thinking until the turn has answered', async () => {
      // `holdTurn` parks the fixture's turn, so the cancel lands *inside* it — the shape a real agent has
      // while it works. Asserted in that order deliberately: a controller that left `thinking` on the
      // click rather than on the answer would pass the second assertion and fail the first.
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('a long question');
      await h.flush();
      expect(h.session.snapshot.state).toBe('thinking');

      h.session.stop();
      // The cancel has gone out and the turn has not answered yet.
      expect(h.agent.calls('session/cancel').length).toBe(1);
      expect(h.session.snapshot.state).toBe('thinking');

      await sent;
      expect(h.session.snapshot.state).toBe('stopped');
    });

    await it('does not kill anything — Stop is a notification, and the process stays', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.session.stop();
      // The connection is untouched: Stop is `session/cancel`, never a kill of the subprocess (the same
      // rule the CLI's Ctrl-C obeys).
      expect(h.session.agentRunning).toBe(true);
      expect(h.agent.closed).toBe(false);
      await sent;
    });

    await it('is a no-op with no turn running', async () => {
      const h = harness();
      h.session.stop();
      expect(h.agent.calls('session/cancel').length).toBe(0);
    });

    await it('a turn that ends by itself is idle, not stopped', async () => {
      // Nobody pressed Stop, so "Stopped" would put a word in the person's mouth. `releaseTurn` is the
      // fixture's way of ending a held turn without a cancel.
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.releaseTurn();
      await sent;
      expect(h.agent.calls('session/cancel').length).toBe(0);
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('a stop during the handshake sends no prompt and no cancel', async () => {
      // Nothing is in flight yet: there is no turn to cancel, and no `session/prompt` to cancel it with.
      const h = harness({ failWith: new Error('handshake never finished') });
      h.session.stop();
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      expect(h.agent.calls('session/cancel').length).toBe(0);
    });

    await it('a stop while the history is still loading sends no prompt either', async () => {
      // The window the handshake test above cannot reach, and where the defect lived. `session/load`
      // replays a cold session's whole history, and prompting is what causes the load — so this is the
      // first prompt of every session, not an edge case. A Stop here arrives with no turn in flight,
      // and the one that mattered was dropped: the prompt went out anyway, the agent answered in full,
      // and the surface sat in `thinking` after the person had pressed Stop.
      const h = harness({ holdLoad: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      // The load is parked, so the turn is between "handshake done" and "prompt sent" right now.
      h.session.stop();
      h.agent.releaseLoad();
      await sent;
      expect(h.agent.calls('session/prompt').length).toBe(0);
      // And the surface must have left `thinking` rather than waiting for an answer that is not coming.
      expect(h.session.snapshot.state).not.toBe('thinking');
      expect(h.session.snapshot.state).toBe('stopped');
    });
  });

  // New chat and a sidebar row are the person leaving a chat. A turn that belongs to it is stopped the way
  // the Stop button stops it, and nothing it says afterwards reaches the pane they went to.
  await describe('agent-session — leaving a running turn', async () => {
    const NEW_CWD = '/synthetic/project';
    const OTHER = { id: 'ses_fixture_0002', cwd: '/fixture' };

    await it('New chat stops the turn through session/cancel, and keeps late text off the empty pane', async () => {
      const h = harness({ holdTurn: true, chunks: ['first words'] });
      const sent = h.session.prompt('a long question');
      await h.flush();
      expect(h.entries.some((entry) => entry.text === 'first words')).toBe(true);
      const drawn = h.entries.length;

      h.session.startConversation(NEW_CWD);
      expect(h.agent.calls('session/cancel').length).toBe(1);
      // The turn is still settling, and says more before it does.
      h.agent.say(SESSION.id, 'late words');
      await h.flush();
      await sent;

      expect(h.entries.length).toBe(drawn);
      expect(h.entries.some((entry) => entry.text === 'late words')).toBe(false);
      // …but the conversation it belonged to keeps it: the record is the truth.
      const kept = h.persisted.filter((batch) => batch.sessionId === SESSION.id).flatMap((b) => b.entries);
      expect(kept.some((entry) => entry.text === 'late words')).toBe(true);
    });

    await it('ends idle on the new chat, with Send and not Stop, and no "Stopped."', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('a long question');
      await h.flush();
      h.session.startConversation(NEW_CWD);
      await sent;
      const snapshot = h.session.snapshot;
      expect(snapshot.state).toBe('idle');
      expect(snapshot.startsConversation).toBe(true);
      const view = composerView({ ...snapshot, agent: h.session.agent });
      expect(view.action).toBe('send');
      expect(view.buttonEnabled).toBe(true);
      expect(view.status).toBe('');
    });

    await it('settles an open permission cancelled, naming turn-cancelled, like Stop', async () => {
      const h = harness({
        permissionOptions: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Decline', kind: 'reject_once' },
        ],
        onPermission: () => new Promise<string | null>(() => {}),
      });
      const turn = h.session.prompt('do a thing');
      await h.waitUntil(() => h.snapshots.some((snapshot) => snapshot.state === 'waiting-for-you'));
      h.session.startConversation(NEW_CWD);
      await turn;
      expect(h.agent.permissionOutcomes[0]?.outcome.outcome).toBe('cancelled');
      const recorded = h.persisted.flatMap((batch) => batch.entries);
      expect(recorded.find((entry) => entry.text.startsWith('not answered:'))?.text).toContain(
        'turn-cancelled',
      );
      // …and the question's line is in the record of the chat it was about, not on the new pane.
      expect(h.entries.some((entry) => entry.text.startsWith('not answered:'))).toBe(false);
    });

    await it('opening another session mid-turn does the same; the same session does not stop it', async () => {
      const same = harness({ holdTurn: true });
      const stays = same.session.prompt('hello');
      await same.flush();
      same.session.bind(SESSION);
      expect(same.agent.calls('session/cancel').length).toBe(0);
      same.agent.releaseTurn();
      await stays;

      const h = harness({ holdTurn: true, chunks: ['one'] });
      const sent = h.session.prompt('hello');
      await h.flush();
      const drawn = h.entries.length;
      h.session.bind(OTHER);
      expect(h.agent.calls('session/cancel').length).toBe(1);
      h.agent.say(SESSION.id, 'late words');
      await sent;
      expect(h.entries.length).toBe(drawn);
      expect(h.session.snapshot.sessionId).toBe(OTHER.id);
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('a Stop already pressed is not sent twice, and still ends idle on the other chat', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.session.stop();
      h.session.startConversation(NEW_CWD);
      expect(h.agent.calls('session/cancel').length).toBe(1);
      await sent;
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('New chat during the handshake: stopped, and the session is listed but not opened', async () => {
      const h = harness({ bind: false });
      h.session.startConversation(NEW_CWD);
      const sent = h.session.prompt('hello');
      h.session.startConversation(NEW_CWD);
      await sent;
      expect(h.agent.sent.map((entry) => entry.method)).not.toContain('session/prompt');
      expect(h.session.snapshot.sessionId).toBe(null);
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('with nothing running, New chat and bind cancel nothing', async () => {
      const h = harness();
      await h.session.prompt('hello');
      h.session.startConversation(NEW_CWD);
      h.session.bind(OTHER);
      expect(h.agent.calls('session/cancel').length).toBe(0);
    });
  });

  await describe('agent-session — New chat after the agent exited', async () => {
    const NEW_CWD = '/synthetic/project';

    async function exited(options: HarnessOptions = {}): Promise<Harness> {
      const h = harness({ holdTurn: true, ...options });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.vanish('the agent process ended with code 1');
      await sent;
      expect(h.session.snapshot.state).toBe('gone');
      return h;
    }

    await it('keeps the composer usable: the next prompt restarts the agent', async () => {
      const h = await exited();
      const view = composerView({ ...h.session.snapshot, agent: h.session.agent });
      expect(view.buttonEnabled).toBe(true);
      expect(view.entryEditable).toBe(true);
      expect(h.session.agent.attached).toBe(true);
    });

    await it('retires the dead handle and offers a usable composer', async () => {
      const h = await exited();
      h.session.startConversation(NEW_CWD);
      expect(h.closed()).toBe(1);
      expect(h.session.agentRunning).toBe(false);
      const snapshot = h.session.snapshot;
      expect(snapshot.state).toBe('idle');
      expect(snapshot.attachment.status).toBe('none');
      const view = composerView({ ...snapshot, agent: h.session.agent });
      expect(view.action).toBe('send');
      expect(view.buttonEnabled).toBe(true);
      expect(view.entryEditable).toBe(true);
    });

    await it('the next prompt starts a fresh agent, not the dead one', async () => {
      const h = await exited({ failAfterFirstOpen: true });
      h.session.startConversation(NEW_CWD);
      await h.session.prompt('again');
      // A second process was started; the fixture refuses it, which is how the test sees the attempt.
      expect(h.opened.length).toBe(2);
      expect(h.agent.calls('session/new').length).toBe(0);
    });

    await it('waits for the old process to end before it spawns the replacement', async () => {
      const h = await exited({ slowClose: true, failAfterFirstOpen: true });
      h.session.startConversation(NEW_CWD);
      const next = h.session.prompt('again');
      await h.flush();
      expect(h.closed()).toBe(1);
      expect(h.opened.length).toBe(1);
      h.finishClose();
      await next;
      expect(h.opened.length).toBe(2);
    });
  });

  await describe('agent-session — a prompt after the agent exited mid-turn (issue #274)', async () => {
    async function exited(options: HarnessOptions): Promise<Harness> {
      const h = harness({ holdTurn: true, ...options });
      const sent = h.session.prompt('first');
      await h.flush();
      h.agent.vanish('the agent process ended with code 1');
      await sent;
      expect(h.session.snapshot.state).toBe('gone');
      return h;
    }

    await it('restarts the agent, reattaches with session/load, then sends the prompt', async () => {
      const h = await exited({ respawn: {} });
      await h.session.prompt('second');
      const second = h.agents[1];
      expect(h.opened.length).toBe(2);
      expect(h.closed()).toBe(1);
      const methods = second?.sent.map((entry) => entry.method) ?? [];
      expect(methods).toContain('session/load');
      expect(methods).not.toContain('session/new');
      expect(methods.indexOf('session/load')).toBeLessThan(methods.indexOf('session/prompt'));
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.snapshot.sessionId).toBe(SESSION.id);
      expect(h.session.snapshot.attachment.status).toBe('attached');
    });

    await it('falls back to session/resume when the agent cannot load', async () => {
      const h = await exited({ respawn: { omitLoadSession: true } });
      await h.session.prompt('second');
      const methods = h.agents[1]?.sent.map((entry) => entry.method) ?? [];
      expect(methods).toContain('session/resume');
      expect(methods).not.toContain('session/load');
      expect(methods).toContain('session/prompt');
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('with neither: unsupported, nothing sent, and the reason is on screen', async () => {
      const h = await exited({
        respawn: { omitLoadSession: true, capabilities: { sessionCapabilities: {} } },
      });
      await h.session.prompt('second');
      const methods = h.agents[1]?.sent.map((entry) => entry.method) ?? [];
      expect(methods).not.toContain('session/prompt');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('unsupported');
      expect(h.session.snapshot.state).toBe('idle');
      expect(composerView({ ...h.session.snapshot, agent: h.session.agent }).reason.length).toBeGreaterThan(
        0,
      );
      const notice = failureToShow(attachment, null);
      expect(notice?.body).toContain('Start a new chat');
    });
  });

  await describe('agent-session — a turn that ended without an answer', async () => {
    await it('says so when nothing came at all', async () => {
      const h = harness({ chunks: [] });
      await h.session.prompt('hello');
      expect(h.entries.at(-1)?.failure?.kind).toBe('empty');
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('stays quiet for an answer, a slash command and a Stop', async () => {
      const answered = harness({});
      await answered.session.prompt('hello');
      expect(answered.entries.some((entry) => entry.failure)).toBe(false);
      const command = harness({ chunks: [] });
      await command.session.prompt('/compact');
      expect(command.entries.some((entry) => entry.failure)).toBe(false);
      const stopped = harness({ chunks: [], holdTurn: true });
      const sent = stopped.session.prompt('hello');
      await stopped.flush();
      stopped.session.stop();
      await sent;
      expect(stopped.entries.some((entry) => entry.failure)).toBe(false);
    });
  });

  await describe('agent-session — a declined turn and a model fallback', async () => {
    const chunk = {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: EXPLANATION },
    };
    const told = { sessionUpdate: 'notice', severity: 'warning', title: 'Switched', description: 'Why.' };
    const moved = (value: string) => ({
      sessionUpdate: 'config_option_update',
      configOptions: opencodeConfigOptions().map((option) =>
        option.id === 'model' ? { ...option, currentValue: value } : option,
      ),
    });

    await it('puts a declined turn on record with its explanation, and shows a banner', async () => {
      const h = harness({ chunks: [], rawUpdates: [chunk], stopReason: 'refusal' });
      await h.session.prompt('hello');
      expect(h.entries.at(-1)?.failure).toStrictEqual({ kind: 'refusal', reason: EXPLANATION });
      expect(h.session.snapshot.limitNotice?.kind).toBe('refusal');
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.agent.attached).toBe(true);
    });

    await it('leaves an answer without a messageId in the conversation', async () => {
      const h = harness({ chunks: ['No.'], stopReason: 'refusal' });
      await h.session.prompt('hello');
      expect(h.entries.at(-1)?.failure).toStrictEqual({ kind: 'refusal' });
      const silent = harness({ chunks: [], stopReason: 'refusal' });
      await silent.session.prompt('hello');
      expect(silent.entries.at(-1)?.failure?.kind).toBe('refusal');
    });

    await it('takes the banner away when the person picks another model', async () => {
      const h = harness({ chunks: [], rawUpdates: [chunk], stopReason: 'refusal' });
      await h.session.prompt('hello');
      const other = 'github-copilot/gpt-5.5-codex';
      await h.session.setConfigOption('model', other);
      expect(h.session.snapshot.limitNotice).toBe(null);
      // The person's own pick is no news to them.
      expect(h.entries.some((entry) => entry.notice)).toBe(false);
    });

    await it('says what the agent moved to, and the row above the composer follows', async () => {
      const other = 'github-copilot/gpt-5.5-codex';
      const h = harness({ chunks: [], rawUpdates: [told, moved(other), chunk] });
      await h.session.prompt('hello');
      const notices = h.entries.filter((entry) => entry.notice);
      expect(notices.map((entry) => entry.notice?.model !== undefined)).toStrictEqual([false, true]);
      const model = h.session.configRow.controls.find((c) => c.category === 'model');
      expect(model?.values[model.selected]?.value).toBe(other);
      expect(h.entries.some((entry) => entry.failure)).toBe(false);
    });

    await it('says nothing when the update names the model already in use', async () => {
      const h = harness({ rawUpdates: [moved(String(opencodeConfigOptions()[0]?.currentValue))] });
      await h.session.prompt('hello');
      expect(h.entries.some((entry) => entry.notice)).toBe(false);
    });
  });

  await describe('agent-session — a provider rate limit', async () => {
    const limit = (data: unknown) => ({ promptError: { code: -32_603, message: 'x', data } });

    await it('is classified by type, keeps the agent, and says when it ends from retry_after', async () => {
      const h = harness(limit({ type: 'rate_limit_error', retry_after: 13_320 }));
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('rate-limit');
      expect(attachment.status === 'failed' && attachment.message).toContain('3 h 42 min');
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.agent.attached).toBe(true);
      const view = composerView({ ...h.session.snapshot, agent: h.session.agent });
      expect(view.buttonEnabled).toBe(true);
    });

    await it('is a banner with the end time, not a dialog', async () => {
      const h = harness(limit({ status: 429, retry_after: 600 }));
      await h.session.prompt('hello');
      expect(failureToShow(h.session.snapshot.attachment, null)).toBe(null);
      const notice = h.session.snapshot.limitNotice;
      expect(notice?.kind).toBe('rate-limit');
      expect(notice?.body).toContain('10 min');
      expect(notice?.until !== null && notice?.until !== undefined).toBe(true);
    });

    await it('puts a used-up limit on record in the first turn of a new chat, with the agent’s reason', async () => {
      const h = harness({ promptError: goLimit, bind: false });
      h.session.startConversation('/synthetic/project');
      await h.session.prompt('hello');
      const line = h.persisted.at(-1)?.entries.at(-1);
      expect(line?.failure?.kind).toBe('usage-limit');
      expect(line?.failure?.reason).toContain('monthly usage limit reached');
      expect(line?.text).toContain('monthly usage limit reached');
      expect(line?.failure?.until === undefined).toBe(false);
      expect(h.entries.at(-1)?.failure?.kind).toBe('usage-limit');
      expect(h.entries.at(-1)?.at).toBe(h.session.snapshot.limitNotice?.at);
      expect(h.session.snapshot.limitNotice?.heading).toBe('Usage limit reached');
    });

    await it('puts a model the account may not use on record, in the agent’s words', async () => {
      const h = harness({
        promptError: {
          code: -32_603,
          message: 'Internal error: This model is not available in your region.',
          data: { errorName: 'provider.invalid-request', status: 400 },
        },
      });
      await h.session.prompt('hello');
      const failure = h.entries.at(-1)?.failure;
      expect(failure?.kind).toBe('error');
      expect(failure?.reason).toBe('This model is not available in your region.');
    });

    await it('stays one banner per session: a repeat updates it', async () => {
      const h = harness(limit({ status: 429, retry_after: 600 }));
      await h.session.prompt('hello');
      const first = h.session.snapshot.limitNotice;
      await h.session.prompt('again');
      const second = h.session.snapshot.limitNotice;
      expect(second?.kind).toBe('rate-limit');
      expect(second?.at !== first?.at).toBe(true);
    });

    await it('outlives the next prompt until a turn ends normally', async () => {
      const h = harness({ ...limit({ status: 429 }), promptErrorOnce: true, holdTurn: true });
      await h.session.prompt('hello');
      expect(h.session.snapshot.limitNotice?.kind).toBe('rate-limit');
      const sent = h.session.prompt('again');
      await h.flush();
      expect(h.session.snapshot.limitNotice?.kind).toBe('rate-limit');
      h.agent.releaseTurn();
      await sent;
      expect(h.session.snapshot.limitNotice).toBe(null);
    });

    await it('goes when the person picks another model', async () => {
      const h = harness(limit({ status: 429 }));
      await h.session.prompt('hello');
      expect(h.session.snapshot.limitNotice).not.toBe(null);
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.snapshot.limitNotice).toBe(null);
    });

    await it('a model refusal is a banner too', async () => {
      const h = harness({ promptError: { code: -32_000, message: 'refused' } });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('model');
      expect(failureToShow(attachment, null)).toBe(null);
      expect(h.session.snapshot.limitNotice?.kind).toBe('model');
    });

    await it('without retry_after still classifies, and says no time was named', async () => {
      const h = harness(limit({ errorName: 'rate_limit_error' }));
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('rate-limit');
    });

    await it('belongs to its turn: the next prompt that goes through clears it', async () => {
      const h = harness({ ...limit({ status: 429 }), promptErrorOnce: true });
      await h.session.prompt('hello');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      await h.session.prompt('again');
      expect(h.session.snapshot.attachment.status).toBe('attached');
      expect(failureToShow(h.session.snapshot.attachment, null)).toBe(null);
    });

    await it('goes away when the person picks another model', async () => {
      const h = harness({ ...limit({ status: 429 }), promptErrorOnce: true });
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.snapshot.attachment.status).toBe('attached');
    });

    await it('is not guessed from wording', async () => {
      const h = harness({
        promptError: { code: -32_603, message: 'rate limit exceeded, too many requests' },
      });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).not.toBe('rate-limit');
    });
  });

  await describe('agent-session — a history being compacted', async () => {
    const compaction = (value: unknown) => ({
      sessionUpdate: 'session_info_update',
      _meta: { 'opencode/compaction': value },
    });

    await it('is shown while it runs and gone when it completes', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.pushUpdate(SESSION.id, compaction({ status: 'started', reason: 'auto' }));
      await h.flush();
      expect(h.session.snapshot.compaction).toStrictEqual({ state: 'running' });
      h.agent.pushUpdate(SESSION.id, compaction({ status: 'completed', reason: 'auto' }));
      await h.flush();
      expect(h.session.snapshot.compaction).toBe(null);
      h.agent.releaseTurn();
      await sent;
    });

    await it('a failure says why and lasts until the next prompt', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.pushUpdate(SESSION.id, compaction({ status: 'started' }));
      h.agent.pushUpdate(
        SESSION.id,
        compaction({
          status: 'failed',
          error: { type: 'compaction.interrupted', message: 'Compaction was interrupted' },
        }),
      );
      h.agent.releaseTurn();
      await sent;
      expect(h.session.snapshot.compaction).toStrictEqual({
        state: 'failed',
        reason: 'Compaction was interrupted',
      });
      const again = h.session.prompt('again');
      expect(h.session.snapshot.compaction).toBe(null);
      await h.flush();
      h.agent.releaseTurn();
      await again;
    });

    await it('one the agent never closed does not outlive its turn', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.pushUpdate(SESSION.id, compaction({ status: 'started' }));
      await h.flush();
      h.agent.releaseTurn();
      await sent;
      expect(h.session.snapshot.compaction).toBe(null);
    });

    await it('ignores another session’s compaction', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.pushUpdate('ses_child', compaction({ status: 'started' }));
      await h.flush();
      expect(h.session.snapshot.compaction).toBe(null);
      h.agent.releaseTurn();
      await sent;
    });

    await it('a /compact command is a compaction from its first moment (pi says nothing typed)', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('/compact');
      await h.flush();
      expect(h.session.snapshot.compaction).toStrictEqual({ state: 'running' });
      h.agent.releaseTurn();
      await sent;
      expect(h.session.snapshot.compaction).toBe(null);
    });
  });

  await describe('agent-session — a prompt the living agent answers with an error', async () => {
    // Measured on pi-acp 0.0.36: `/compact` on a short session is answered with JSON-RPC `-32603
    // "pi compact failed: Nothing to compact (session too small)"`. The process is alive and answered;
    // treating that as an exit retired it and left a window promising a restart it never did.
    const refused = () =>
      harness({
        promptError: { code: -32_603, message: 'Internal error', data: { details: 'Nothing to compact' } },
      });

    await it('ends the turn and keeps the agent attached', async () => {
      const h = refused();
      await h.session.prompt('/compact');
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.snapshot.attachment.status).toBe('attached');
      expect(h.session.agentRunning).toBe(true);
    });

    await it('writes the refusal to the transcript, not an exit', async () => {
      const h = refused();
      await h.session.prompt('/compact');
      const texts = h.entries.map((entry) => entry.text);
      expect(texts.some((text) => text.includes('exited during this turn'))).toBe(false);
      const line = h.entries.find((entry) => entry.kind === 'system');
      expect(line?.text).toContain(AGENT_REFUSED_PREFIX);
      expect(line?.text).toContain('Internal error');
    });

    await it('sends the next message to the same process', async () => {
      const h = refused();
      await h.session.prompt('/compact');
      const starts = h.snapshots.filter((s) => s.attachment.status === 'attaching').length;
      await h.session.prompt('hello');
      expect(h.snapshots.filter((s) => s.attachment.status === 'attaching').length).toBe(starts);
    });
  });

  await describe('agent-session — a record that cannot be saved', async () => {
    const NEW_CWD = '/synthetic/project';

    await it('says the conversation was not saved, and why', async () => {
      const h = harness({ bind: false, createFails: new Error('EACCES: cannot write the session file') });
      h.session.startConversation(NEW_CWD);
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.message).toBe(
        unsavedMessage('EACCES: cannot write the session file'),
      );
      expect(h.session.agent.note).toContain('not saved');
      expect(h.session.agent.note).toContain('EACCES');
      expect(h.session.agent.note).toContain('New chat');
    });

    await it('leaves New chat working: the composer is usable again afterwards', async () => {
      const h = harness({ bind: false, createFails: new Error('disk full') });
      h.session.startConversation(NEW_CWD);
      await h.session.prompt('hello');
      expect(composerView({ ...h.session.snapshot, agent: h.session.agent }).buttonEnabled).toBe(false);
      h.session.startConversation(NEW_CWD);
      const view = composerView({ ...h.session.snapshot, agent: h.session.agent });
      expect(view.buttonEnabled).toBe(true);
      expect(h.session.snapshot.startsConversation).toBe(true);
    });
  });

  await describe('agent-session — an agent that dies', async () => {
    await it('is gone, with no stopReason and the plan §6 line in the transcript', async () => {
      // The agent vanishes mid-turn: the transport ends, `session/prompt` rejects, and nothing answered.
      // Inventing an `end_turn` here is the fabrication §6 forbids.
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.vanish('the agent process ended');
      await sent;
      expect(h.session.snapshot.state).toBe('gone');
      const line = h.entries.find((entry) => entry.text.includes('the agent exited during this turn'));
      expect(line?.kind).toBe('system');
    });

    await it('reports the exit reason, so the state says why', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.vanish('the agent process ended with code 1');
      await sent;
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('gone');
      if (attachment.status === 'gone') {
        expect(attachment.reason).toContain('code 1');
        expect(attachment.forMemory).toBe(undefined);
      }
    });

    await it('says that memory ran out, with the amount, and starts again on the next message', async () => {
      const h = harness({ holdTurn: true, respawn: {} });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.vanish(new AgentOutOfMemoryError('fake-agent', 14 * 1024 ** 3));
      await sent;
      expect(h.session.snapshot.state).toBe('gone');
      const line = h.entries.find((entry) => entry.failure !== undefined);
      expect(line?.failure).toStrictEqual({ kind: 'memory', bytes: 14 * 1024 ** 3 });
      // Read by the record of interrupted sessions (ADR 0045): this one is not continued by itself.
      expect((h.session.snapshot.attachment as { forMemory?: true }).forMemory).toBe(true);
      expect(h.entries.some((entry) => entry.text.includes('exited during this turn'))).toBe(false);
      await h.flush();
      expect(h.opened.length).toBe(1);
      await h.session.prompt('second');
      expect(h.opened.length).toBe(2);
    });

    await it('says it between turns as well, where no prompt would report it', async () => {
      const h = harness({ respawn: {} });
      await h.session.prompt('hello');
      h.agent.vanish(new AgentOutOfMemoryError('fake-agent', null));
      await h.flush();
      expect(h.entries.at(-1)?.failure).toStrictEqual({ kind: 'memory' });
      await h.session.prompt('second');
      expect(h.opened.length).toBe(2);
    });

    const script = {
      sessionUpdate: 'async_task_spawned',
      asyncTaskId: 'task_fixture',
      name: 'run the suite',
      taskType: 'bash',
    };

    await it('is gone when only background work ran, and no look in between finds it finished', async () => {
      const h = harness({ respawn: {} });
      await h.session.prompt('start the tests in the background');
      h.agent.pushUpdate(SESSION.id, script);
      await h.flush();
      const before = h.snapshots.length;
      h.agent.vanish('the agent process ended with code 1');
      await h.flush();
      const after = h.snapshots.slice(before).map(({ attachment }) => attachment.status);
      expect(after.length > 0 && after.every((status) => status === 'gone')).toBe(true);
      expect(h.session.tasksRunning).toBe(false);
      const { attachment } = h.session.snapshot;
      expect(attachment.status === 'gone' && attachment.reason).toContain('code 1');
      await h.session.prompt('second');
      expect(h.opened.length).toBe(2);
      expect(h.agents[1]!.calls('session/prompt').length).toBe(1);
      expect(h.session.snapshot.attachment.status).toBe('attached');
    });

    await it('at rest, or with its work done, it leaves nothing behind', async () => {
      const h = harness();
      await h.session.prompt('start the tests in the background');
      h.agent.pushUpdate(SESSION.id, script);
      h.agent.pushUpdate(SESSION.id, {
        sessionUpdate: 'async_task_state_update',
        asyncTaskId: 'task_fixture',
        state: 'completed',
      });
      await h.flush();
      h.agent.vanish('the agent process ended with code 1');
      await h.flush();
      expect(h.session.snapshot.attachment.status).toBe('none');
    });

    await it('memory that ran out under background work does not count as gone', async () => {
      const h = harness();
      await h.session.prompt('start the tests in the background');
      h.agent.pushUpdate(SESSION.id, script);
      await h.flush();
      h.agent.vanish(new AgentOutOfMemoryError('fake-agent', null));
      await h.flush();
      expect(h.session.snapshot.attachment.status).toBe('none');
      expect(h.entries.some((entry) => entry.failure?.kind === 'memory')).toBe(true);
    });

    await it('has no fabricated completion in the transcript', async () => {
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      h.agent.vanish();
      await sent;
      const texts = h.entries.map((entry) => entry.text);
      expect(texts.some((text) => text.includes('end_turn'))).toBe(false);
    });
  });

  await describe('agent-session — failing to start', async () => {
    await it('is a sentence on the surface, not an exception', async () => {
      // A bad command, a handshake timeout and a protocol mismatch all land here, and a person must be
      // able to read what to do rather than watch a spinner that will never resolve.
      const h = harness({ failWith: new Error('spawn opencode ENOENT') });
      await h.session.prompt('hello');
      expect(h.session.snapshot.attachment.status).toBe('failed');
      // `idle`, not `thinking`: a turn that never started must not leave the window looking busy, and
      // `thinking` would show a Stop button that has nothing to stop.
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('leaves no turn state behind, because no turn ran', async () => {
      const h = harness({ failWith: new Error('handshake failed') });
      await h.session.prompt('hello');
      // The *final* state, not "thinking never appeared": the controller does pass through `thinking`
      // when the prompt is recorded, which is right — the turn was announced before it could fail. What
      // must not survive is a window still looking busy afterwards, because `thinking` shows a Stop
      // button with nothing to stop.
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.turnRunning).toBe(false);
    });

    await it('reports the auth hint through the attachment, which is where the composer shows it', async () => {
      const h = harness({ requireAuth: true });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      // `session/load` was refused, so no prompt was ever sent: this is a failure to start, not a turn
      // that went wrong half way through.
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') {
        // `withAuthHint`'s sentence, which names `lotsman auth` — the remedy a window has no terminal
        // for (plan §6, trap 1).
        expect(attachment.message).toContain('lotsman auth');
        // **And the kind, which is what lets a surface tell this from a bad command.** The message
        // alone cannot: both reach the composer as one caption, and only one of them has a command to
        // run elsewhere. `core/failure.ts` decides the rest from this.
        expect(attachment.kind).toBe('auth');
      }
    });

    await it('a bad command is a failure to start, and gets no kind that has a dialog', async () => {
      // The other half of the split: if ENOENT also came out as `auth`, every missing binary would
      // put a modal naming `lotsman auth` on screen, which is a remedy for a problem the person does
      // not have.
      const h = harness({ failWith: new Error('spawn opencode ENOENT') });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') expect(attachment.kind).toBe('start');
    });

    await it('an agent that can neither load nor resume is a refusal, not a start failure', async () => {
      // Trap 2 through the real path. The fixture advertises `loadSession: false` *and* no `resume`
      // capability, so `AcpClient.reattach` rejects with `UnsupportedCapabilityError` — and plan §6
      // asks for that to be shown as a refusal rather than as an empty transcript.
      const h = harness({ capabilities: { loadSession: false, sessionCapabilities: {} } });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') {
        expect(attachment.kind).toBe('unsupported');
        expect(failureNotice(attachment.kind)).not.toBe(null);
        expect(failureNotice(attachment.kind)?.command).toBe(null);
      }
    });

    await it('records no transcript line for a refusal — no turn ran, so nothing happened to record', async () => {
      // The transcript is a record of what happened (`AGENTS.md` § Privacy). A failure to start is not
      // an event in the conversation, and a line here would be the fabricated-history rule again.
      const h = harness({ capabilities: { loadSession: false, sessionCapabilities: {} } });
      await h.session.prompt('hello');
      expect(h.entries.map((entry) => entry.text)).not.toContain(
        'this agent can neither load nor resume a session, so an existing one cannot be reattached',
      );
    });

    await it("keeps the person's own prompt, which was recorded before the failure", async () => {
      const h = harness({ failWith: new Error('spawn ENOENT') });
      await h.session.prompt('a question worth keeping');
      expect(h.entries[0]?.text).toBe('a question worth keeping');
    });
  });

  // Issue #2. The same `-32000` as the login trap, but the agent handshook, loaded the session and
  // answered the turn — with a refusal. Nothing on the wire separates it from trap 1 except the prompt
  // that went out first, and lotsman used to show the login dialog here, naming a command that does not
  // help. See `core/failure.ts`.
  await describe('agent-session — the provider refused the turn', async () => {
    await it('is the `model` kind, not the auth trap, and it earns a dialog', async () => {
      const h = harness({ promptAuth: true });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') {
        expect(attachment.kind).toBe('model');
        // The dialog a window will put up: a sentence and a button, and **no** `lotsman auth` command
        // line — the `command` field is what `FailureDialog` renders as "Run this in a terminal".
        const notice = failureNotice(attachment.kind);
        expect(notice).not.toBe(null);
        expect(notice?.command).toBe(null);
        expect(notice?.action).toBe('choose-model');
      }
    });

    await it('leaves the agent attached and the turn over, so a person can pick another model and retry', async () => {
      const h = harness({ promptAuth: true });
      await h.session.prompt('hello');
      // `idle`, not `gone`: the agent answered, it did not exit. And `attached: true`, because a
      // Send disabled behind a dialog whose only button is "Choose another model" would be the control
      // that points at nothing.
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.agent.attached).toBe(true);
      expect(h.session.agentRunning).toBe(true);
    });

    await it('keeps the config row, because the dialog’s button opens it', async () => {
      // The `gone` path clears the row and its cache, and rightly: live dropdowns over a dead process
      // are controls pointing at nothing. Here the process is alive, so clearing them would make the
      // button open nothing — the same defect pointed the other way.
      const h = harness({ promptAuth: true });
      await h.session.prompt('hello');
      const row = h.session.configRow;
      expect(row.visible).toBe(true);
      expect(row.controls.some((control) => control.id === 'model')).toBe(true);
      // And the row the surface last drew was not emptied either — that is what the button reads.
      const drawn = h.configViews.at(-1);
      expect(drawn?.visible).toBe(true);
    });

    await it('records no transcript line claiming the agent exited, because it did not', async () => {
      // `agentExitedEntry`'s sentence is "the agent exited during this turn — the turn was never
      // answered", and here the turn *was* answered. A line saying so would be a fabricated event, and
      // the file would contradict the dialog on screen.
      const h = harness({ promptAuth: true });
      await h.session.prompt('hello');
      const texts = h.entries.map((entry) => entry.text);
      expect(texts.some((text) => text.includes('exited during this turn'))).toBe(false);
      // The person's own prompt, then what the agent answered: a refusal, on record.
      expect(texts[0]).toBe('hello');
      expect(texts.length).toBe(2);
      expect(h.entries.at(-1)?.failure?.kind).toBe('model');
    });

    await it('still classifies the login trap as `auth`, with the same fixture agent and no prompt sent', async () => {
      // The other half, and the reason the split is worth having: the two paths differ only in whether
      // a prompt went out, so a client that lost the distinction would put one dialog on both.
      const h = harness({ requireAuth: true });
      await h.session.prompt('hello');
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') {
        expect(attachment.kind).toBe('auth');
        expect(failureNotice(attachment.kind, OPENCODE_COMMAND)?.command).toBe('opencode auth login');
      }
    });
  });

  // The host's own rule, wired end to end: `model-policy.ts` holds the decisions and is tested on its
  // own; what can only be measured here is that the controller **consults** it before the wire. A
  // policy nothing asks is the one failure a fail-closed seam must not have.
  await describe('agent-session — the host’s model policy', async () => {
    /** Deny the model the fixture says is in use, and allow its other two. */
    const denySol: ModelPolicy = (model) => (model === 'openrouter/openai/gpt-6.1-sol' ? 'deny' : 'allow');

    await it('sends no prompt, and says which refusal it was', async () => {
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status).toBe('failed');
      if (attachment.status === 'failed') expect(attachment.kind).toBe('denied');
    });

    await it('leaves the agent attached and the turn over, so another model can be picked', async () => {
      // It never reached the wire, so nothing about the agent failed. `attached: false` here would
      // leave Send disabled with no next attach coming to re-enable it.
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      expect(h.session.snapshot.state).toBe('idle');
      expect(h.session.agent.attached).toBe(true);
      expect(h.session.agentRunning).toBe(true);
    });

    await it('keeps the row, with the denied value gone from the model dropdown', async () => {
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      const model = h.session.configRow.controls.find((control) => control.id === 'model');
      expect(model?.values.map((value) => value.value)).toEqualArray([
        'openrouter/anthropic/claude-sonnet-5.5',
        'github-copilot/gpt-5.5-codex',
      ]);
      // Nothing is selected, because what is in use is the value that was removed — and the composer
      // is where that is said in words.
      expect(model?.selected).toBe(-1);
    });

    await it('blocks the composer through the snapshot, which is what a surface renders from', async () => {
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      const snapshot = h.session.snapshot;
      expect(snapshot.modelBlock?.cause).toBe('denied');
      const view = composerView({
        state: snapshot.state,
        agent: h.session.agent,
        sessionId: snapshot.sessionId,
        modelBlock: snapshot.modelBlock,
      });
      expect(view.buttonEnabled).toBe(false);
      expect(view.reason).toBe(snapshot.modelBlock?.reason);
    });

    await it('records the person’s own line and that it was not delivered, nothing else', async () => {
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      expect(h.entries.map((entry) => entry.delivery?.state ?? entry.text)).toEqualArray(['hello', 'missed']);
    });

    await it('refuses when the agent reported no model control at all', async () => {
      // The `'unknown'` cause, and the gate the composer deliberately does not have: the agent
      // answered, it named no model, so lotsman cannot verify where this prompt would go.
      const h = harness({ modelPolicy: denySol, configOptions: [] });
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      const attachment = h.session.snapshot.attachment;
      expect(attachment.status === 'failed' && attachment.kind).toBe('denied');
      expect(h.session.snapshot.modelBlock?.cause).toBe('unknown');
    });

    await it('lets the prompt through once an allowed model is in use', async () => {
      // The remedy actually works, which is the whole claim the composer's sentence makes.
      const h = harness({ modelPolicy: denySol });
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.snapshot.modelBlock).toBe(null);
      await h.session.prompt('again');
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(h.session.snapshot.state).toBe('idle');
    });

    await it('changes nothing for a window that set no policy', async () => {
      // The default path, asserted here rather than assumed: the same fixture, the same model, and a
      // prompt that goes out.
      const h = harness();
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(h.session.snapshot.modelBlock).toBe(null);
      expect(h.session.snapshot.attachment.status).toBe('attached');
    });

    await it('refuses rather than sending when the host’s policy throws', async () => {
      const h = harness({
        modelPolicy: () => {
          throw new Error('the host policy is broken');
        },
      });
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      expect(h.session.snapshot.modelBlock?.cause).toBe('denied');
    });
  });

  // opencode without a login takes a free hosted model by itself, which does not answer under limits. A person
  // with a model server on their own computer has others, and must not begin with a refusal.
  await describe('agent-session — the model a chat under limits starts on', async () => {
    const FREE = 'opencode/example-free';
    const OWN = ['ollama/example-small', 'ollama/example-large'];
    const offer = (...values: string[]): SessionConfigOption[] => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: values[0]!,
        options: values.map((value) => ({ value, name: value })),
      },
    ];
    const offered = offer(FREE, ...OWN);
    const limits = { tools: 'host-only', dir: '/synthetic' } as const;
    const chat = (known: SessionConfigOption[] | null, more: HarnessOptions = {}): Harness => {
      const configCache = { read: () => known, write: () => undefined };
      const h = harness({ limits, configOptions: offered, configCache, bind: false, ...more });
      h.session.startConversation('/fixture');
      return h;
    };
    const shown = (h: Harness): string | undefined => {
      const row = h.session.configRow.controls.find(({ id }) => id === 'model');
      return row?.values[row.selected]?.value;
    };

    await it('is one the limits allow: on the card, and for the first message', async () => {
      const h = chat(offered);
      expect(shown(h)).toBe(OWN[0]);
      expect(h.session.snapshot.modelBlock).toBe(null);
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([{ configId: 'model', value: OWN[0] }]);
      expect(h.agent.calls('session/prompt').length).toBe(1);
      // Nobody picked it, so it is on no record as a pick.
      expect(h.created[0]?.wanted).toBe(undefined);
    });

    await it('also when the agent had not said before what it offers', async () => {
      const h = chat(null);
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(shown(h)).toBe(OWN[0]);
    });

    await it('is the person’s own earlier choice where there is one', async () => {
      const h = chat(offered);
      h.session.chooseNewChatOptions({ model: OWN[1]! });
      expect(shown(h)).toBe(OWN[1]);
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([{ configId: 'model', value: OWN[1] }]);
      expect(h.created[0]?.wanted).toStrictEqual({ model: OWN[1] });
    });

    await it('is what the chat ran on before, when a new process takes it up', async () => {
      const h = harness({ limits, configOptions: offered, bind: false });
      h.session.bind({ ...SESSION, hostOnly: true, reported: { model: OWN[1]! } });
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([{ configId: 'model', value: OWN[1] }]);
      expect(h.agent.calls('session/prompt').length).toBe(1);
    });

    await it('is none when all are free ones: then a provider is asked for', async () => {
      const h = chat(offer(FREE, 'opencode/other-free'));
      expect(h.session.snapshot.modelBlock?.needsProvider).toBe(true);
    });

    await it('stays the agent’s own without limits', async () => {
      const h = harness({ configOptions: offered, bind: false });
      h.session.startConversation('/fixture');
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([]);
    });
  });

  // What the free-model warning reads. The decision is `free-models.ts`'s; what is measured here is
  // that the snapshot carries the model in use, and follows a model change.
  await describe('agent-session — the free model in use', async () => {
    await it('names no free model while a paid one is in use', async () => {
      const h = harness();
      await h.session.prompt('hello');
      expect(h.session.snapshot.freeModel).toBe(null);
    });

    await it('names the free model once one is picked, and forgets it when a paid one is', async () => {
      const options: SessionConfigOption[] = [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'opencode/big-pickle',
          options: [
            { value: 'opencode/big-pickle', name: 'Big Pickle' },
            { value: 'github-copilot/gpt-5.5-codex', name: 'Codex' },
          ],
        },
      ];
      const h = harness({ configOptions: options });
      await h.session.prompt('hello');
      expect(h.session.snapshot.freeModel).toBe('opencode/big-pickle');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.snapshot.freeModel).toBe(null);
    });

    // Measured with opencode 2.1.4: what a free model that is gone answers. A paid one with the same error stays
    // "an error" ("puts a model the account may not use on record").
    await it('says what to do when a free model does not answer', async () => {
      const model = { value: 'opencode/gone-free', name: 'Gone' };
      const h = harness({
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: model.value,
            options: [model],
          },
        ],
        promptError: {
          code: -32_603,
          message: 'Internal error: Upstream request failed: Model is unavailable.',
          data: { service: 'session', errorName: 'provider.invalid-request' },
        },
      });
      await h.session.prompt('hello');
      const { limitNotice } = h.session.snapshot;
      expect(limitNotice?.free).toBe(true);
      expect(limitNotice?.kind).toBe('model');
      const failure = h.entries.at(-1)?.failure;
      expect(failure?.kind).toBe('free-model');
      expect(failure?.reason).toContain('Model is unavailable');
    });
  });

  await describe('agent-session — closing the window', async () => {
    await it('cancels, waits for the turn, and only then ends the process', async () => {
      // Plan §6's ordering, and the one that is not interchangeable: terminating first SIGTERMs the agent
      // out of the turn it is in the middle of, which loses whatever it had not flushed.
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.flush();
      expect(h.session.turnRunning).toBe(true);

      await h.session.shutdown();
      // The turn answered `cancelled` *before* the connection ended, so its settlement is the record.
      expect(h.session.snapshot.state).toBe('stopped');
      expect(h.agent.calls('session/cancel').length).toBe(1);
      expect(h.agent.closed).toBe(true);
      await sent;
    });

    await it('resolves rather than hanging when no turn is running', async () => {
      const h = harness();
      await h.session.prompt('hello');
      await h.session.shutdown();
      expect(h.agent.closed).toBe(true);
    });

    await it('ends a process that exists with no turn — the handshake window', async () => {
      // The orphan `onSpawn` exists to prevent: a close between spawn and the first answer must not leave
      // an agent running behind the window. `agentRunning` is what the window's close-request reads, so it
      // has to become false here or the close path would not know there was anything to end.
      const h = harness();
      await h.session.prompt('hello');
      await h.session.shutdown();
      expect(h.session.agentRunning).toBe(false);
    });

    await it('is idempotent, because the window calls it and its closer afterwards', async () => {
      const h = harness();
      await h.session.prompt('hello');
      await h.session.shutdown();
      await h.session.shutdown();
      expect(h.agent.closed).toBe(true);
    });
  });

  await describe('agent-session — the prompts themselves', async () => {
    await it('ignores an empty prompt: there is no turn to run and nothing to record', async () => {
      const h = harness();
      await h.session.prompt('   ');
      expect(h.entries.length).toBe(0);
      expect(h.agent.calls('session/prompt').length).toBe(0);
    });

    await it('ignores a prompt with no session open — nowhere to send it', async () => {
      const h = harness();
      h.session.bind(null);
      await h.session.prompt('hello');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      expect(h.entries.length).toBe(0);
      // The binding is what the composer reads to decide Send is even enabled, so it has to be null here
      // — not merely unused.
      expect(h.session.snapshot.sessionId).toBe(null);
    });

    await it('trims the prompt, so a stray newline is not part of the question', async () => {
      const h = harness();
      await h.session.prompt('  hello\n');
      expect(h.entries[0]?.text).toBe('hello');
    });
  });

  // The config row over the real wire. Everything here goes through `FixtureAgent`, so "the agent's
  // answer is the truth" is a measurement of a peer rather than of a local array — the same reason the
  // gate's tests are: a mock that agreed with the client would prove nothing about either.
  await describe('agent-session — the config row', async () => {
    await it('has no row before the agent has answered, because the agent starts on the first prompt', async () => {
      const h = harness();
      // Decision 2: with no agent there is nothing to configure, and a row of controls that point at
      // no agent is the control-this-window-forbids. Selecting a session must not invent one.
      expect(h.session.configRow.visible).toBe(false);
      expect(h.session.configOptions).toBe(null);
    });

    await it('shows what session/load reported, on the first prompt', async () => {
      const h = harness();
      await h.session.prompt('hello');
      const view = h.session.configRow;
      expect(view.visible).toBe(true);
      expect(view.controls.map((control) => control.id)).toEqualArray(['model', 'effort', 'mode']);
      expect(view.controls[0]?.selected).toBe(0);
    });

    await it('an agent that reports no options draws no row, and that is not an error', async () => {
      const h = harness({ configOptions: [] });
      await h.session.prompt('hello');
      expect(h.session.configRow.visible).toBe(false);
      expect(h.snapshots[h.snapshots.length - 1]?.state).toBe('idle');
    });

    await it('sends the value id and takes the agent’s list as the truth', async () => {
      const h = harness();
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.agent.configSets).toStrictEqual([
        { configId: 'model', value: 'github-copilot/gpt-5.5-codex' },
      ]);
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
    });

    await it('re-selecting the value that is already current sends nothing', async () => {
      const h = harness();
      await h.session.prompt('hello');
      // The row is rebuilt on every answer and `notify::selected` fires on that rebuild. Without the
      // guard this call — and every rebuild the surface makes — would put the displayed value back on
      // the wire, in a loop.
      await h.session.setConfigOption('model', 'openrouter/openai/gpt-6.1-sol');
      expect(h.agent.configSets.length).toBe(0);
      expect(h.agent.calls('session/set_config_option').length).toBe(0);
    });

    await it('never sends a value the agent did not offer', async () => {
      const h = harness();
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'openrouter/openai/gpt-9-imaginary');
      expect(h.agent.calls('session/set_config_option').length).toBe(0);
    });

    await it('never sends a config option the agent no longer reports', async () => {
      const h = harness();
      await h.session.prompt('hello');
      // The row shows `effort`; an id for a control the agent has dropped is not a request, it is a
      // guess. (The person cannot produce this from the row — that is the point.)
      await h.session.setConfigOption('web', 'true');
      expect(h.agent.calls('session/set_config_option').length).toBe(0);
    });

    await it('a second pick while one is in flight waits for it — never two at once, never dropped', async () => {
      const h = harness({ holdConfigAnswer: true });
      await h.session.prompt('hello');
      const first = h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      const second = h.session.setConfigOption('effort', 'high');
      await h.waitUntil(() => h.agent.configSets.length === 1);
      expect(h.session.configRow.busy).toBe(true);
      h.agent.releaseConfigAnswer();
      await h.waitUntil(() => h.agent.configSets.length === 2);
      h.agent.releaseConfigAnswer();
      await Promise.all([first, second]);
      expect(h.agent.configSets).toStrictEqual([
        { configId: 'model', value: 'github-copilot/gpt-5.5-codex' },
        { configId: 'effort', value: 'high' },
      ]);
      expect(h.session.configRow.busy).toBe(false);
    });

    await it('a refused set leaves the agent’s last answered state and says so', async () => {
      const h = harness({ refuseConfigOptions: ['model'] });
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      const view = h.session.configRow;
      // The controls are the agent's, untouched: the person clicked, the agent said no, and a dropdown
      // still showing the click would be a lie about what the agent is doing.
      expect(view.controls.map((control) => control.id)).toEqualArray(['model', 'effort', 'mode']);
      expect(view.controls[0]?.selected).toBe(0);
      expect(view.error).toBe('The agent did not change this. Its previous value is still in use.');
      expect(view.busy).toBe(false);
      // …and the agent's own words go to the log, where a dev run can read them.
      expect(h.notices.some((line) => line.includes('refused'))).toBe(true);
    });

    await it('recovers on the next set: the refusal sentence is gone', async () => {
      const h = harness({ refuseConfigOptions: ['model'] });
      await h.session.prompt('hello');
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      await h.session.setConfigOption('effort', 'high');
      expect(h.session.configRow.error).toBe(null);
      expect(h.session.configRow.controls[1]?.selected).toBe(2);
    });

    await it('a config_option_update arriving mid-turn moves the row', async () => {
      // The other door. opencode pushes one when the *model* changes and answers with the list for the
      // rest, so a row that only read set answers would be stale on every agent-side change. The turn
      // is held open so the push lands inside it, which is where the notification listener lives.
      const h = harness({ holdTurn: true });
      const running = h.session.prompt('hello');
      // On the row being visible, not on `turnRunning`: a turn is "running" from the moment the prompt
      // is sent, which is *before* the handshake and the `session/load` that answer with the options.
      await h.waitUntil(() => h.session.configRow.visible);
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      h.session.stop();
      await running;
    });

    await it('an update for another session does not move this session’s row', async () => {
      // opencode announces child sessions, and an update naming one is another conversation’s
      // configuration. Applying it would put a model picker showing somebody else’s model over this one.
      const h = harness({ holdTurn: true });
      const running = h.session.prompt('hello');
      await h.waitUntil(() => h.session.configRow.visible);
      // **Own session first, and waited for.** Proving that an update *for this session* moves the row is
      // the positive half, and it has to come first: it establishes that notifications are not being
      // dropped wholesale, which is the only other explanation for the second half.
      h.agent.pushConfigOptionUpdate(SESSION.id, 'model', 'openrouter/anthropic/claude-sonnet-5.5');
      await h.waitUntil(() => h.session.configRow.controls[0]?.selected === 1);
      // Then the one that must be ignored. **A negative needs a real wait, not `flush`**: `flush` counts
      // microtask ticks, and "the notification for another session never arrives" is not something a tick
      // count can prove — the row would look unchanged whether the update was dropped or merely late. Five
      // milliseconds is orders of magnitude more than an in-process transport needs, and it is the direction
      // that fails loudly rather than quietly.
      h.agent.pushConfigOptionUpdate('ses_other_0003', 'model', 'openrouter/anthropic/claude-sonnet-5.5');
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(h.session.configRow.controls[0]?.selected).toBe(1);
      h.session.stop();
      await running;
    });

    await it('drops the row when the window switches to another session', async () => {
      const h = harness();
      await h.session.prompt('hello');
      expect(h.session.configRow.visible).toBe(true);
      // The options in hand came from *this agent's* answer about the session it holds; the window may
      // be pointing at another row before the agent has reattached to it.
      const emitted = h.configViews.length;
      h.session.bind({ id: 'ses_fixture_0002', cwd: '/fixture' });
      expect(h.session.configRow.visible).toBe(false);
      // **And it says so.** The row redraws only when `onConfig` fires, so a switch that merely cleared
      // the controller's state would leave the model picker on screen over the other session's
      // conversation — a control pointing at nothing, which is the one thing this window forbids.
      expect(h.configViews.length).toBe(emitted + 1);
      expect(h.configViews[h.configViews.length - 1]?.visible).toBe(false);
    });

    await it('setConfigOption with no agent behind it sends nothing', async () => {
      const h = harness({ bind: false });
      h.session.bind(SESSION);
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      // No agent, and `#agentSession === null` — so there is no session to name, and a request without
      // one is not a request.
      expect(h.agent.calls('session/set_config_option').length).toBe(0);
    });

    await it('stageConfigOption sends the prompt that starts the agent, then sets through the real path', async () => {
      // `LOTSMAN_APP_CONFIG` goes through this, because the process starts on the first prompt (plan §6) and
      // an option cannot be set on an agent that does not exist yet.
      const h = harness();
      await h.session.stageConfigOption('mode', 'plan', 'hi');
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(h.agent.configSets).toStrictEqual([{ configId: 'mode', value: 'plan' }]);
      expect(h.session.configRow.controls[2]?.selected).toBe(1);
    });

    await it('stageConfigOption with no session open reports it instead of throwing', async () => {
      const h = harness({ bind: false });
      await h.session.stageConfigOption('mode', 'plan');
      expect(h.agent.calls('session/prompt').length).toBe(0);
      expect(h.notices.some((line) => line.includes('no session is open'))).toBe(true);
    });

    await it('a set answer that lands after the window moved on is cached, not drawn', async () => {
      // The race the plan does not mention and every round trip has: `session/set_config_option` is in
      // the air and the person clicks another session. The answer is about session A; the row is now
      // about B. Writing it would put A's model picker over B's conversation.
      const h = harness({ holdConfigAnswer: true });
      await h.session.prompt('hello');
      const setting = h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      expect(h.session.configRow.busy).toBe(true);
      h.session.bind({ id: 'ses_fixture_0002', cwd: '/fixture' });
      // **And the row is usable at once.** Leaving the new session insensitive until an answer about the
      // *old* one arrives would lock the controls for as long as that agent takes — or for ever.
      expect(h.session.configRow.visible).toBe(false);
      expect(h.session.configRow.busy).toBe(false);
      h.agent.releaseConfigAnswer();
      await setting;
      // Nothing about A reached the screen for B…
      expect(h.session.configRow.visible).toBe(false);
      // …and nothing about it was thrown away either: the agent's answer about A is still true about A.
      h.session.bind(SESSION);
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      expect(h.session.configRow.busy).toBe(false);
    });

    await it('bind(A) → bind(B) → bind(A) with no prompt leaves the row as the agent last answered it', async () => {
      // Selecting a session starts nothing (plan §6), so the agent never leaves A and there is no
      // `session/load` to re-ask. Emptying the row on the way to B and having nothing to restore it on
      // the way back leaves A's model picker gone for the rest of the window's life.
      const h = harness();
      await h.session.prompt('hello');
      await h.session.setConfigOption('effort', 'high');
      h.session.bind({ id: 'ses_fixture_0002', cwd: '/fixture' });
      expect(h.session.configRow.visible).toBe(false);
      h.session.bind(SESSION);
      const view = h.session.configRow;
      expect(view.visible).toBe(true);
      expect(view.controls.map((control) => control.id)).toEqualArray(['model', 'effort', 'mode']);
      expect(view.controls[1]?.selected).toBe(2);
    });

    await it('a notification that lands during a set is superseded by the answer', async () => {
      // Both carry the options; the answer is the state *after* the change, so it is the later word.
      // Applying the notification first would move the row twice for one click — and the held answer
      // snapshots its list on arrival, so the two really do disagree here.
      const h = harness({ holdTurn: true, holdConfigAnswer: true });
      const running = h.session.prompt('hello');
      await h.waitUntil(() => h.session.configRow.visible);
      const setting = h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      // The agent changes something else of its own accord while the set is in the air.
      h.agent.pushConfigOptionUpdate(SESSION.id, 'effort', 'high');
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(h.session.configRow.controls[1]?.selected).toBe(5);
      h.agent.releaseConfigAnswer();
      await setting;
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      // The answer wins outright, so the effort level it carried is what is shown — not the update's.
      expect(h.session.configRow.controls[1]?.selected).toBe(5);
      h.session.stop();
      await running;
    });

    await it('an agent that dies takes the config row with it', async () => {
      // Live dropdowns over a process that has exited are controls pointing at nothing: a person picks a
      // model, the row accepts it, and the request goes into a connection that is closed.
      const h = harness({ holdTurn: true });
      const sent = h.session.prompt('hello');
      await h.waitUntil(() => h.session.configRow.visible);
      h.agent.vanish('the agent process ended');
      await sent;
      expect(h.session.snapshot.state).toBe('gone');
      expect(h.session.configRow.visible).toBe(false);
      expect(h.session.configRow.busy).toBe(false);
      // And the cache went with it: a `bind` afterwards must not put those controls back on screen.
      h.session.bind(SESSION);
      expect(h.session.configRow.visible).toBe(false);
    });
  });

  await describe('agent-session — host entries (#43)', async () => {
    await it('files a host entry in the bound session and hands it to the surface', async () => {
      const h = harness();
      const entry = h.session.appendHostEntry({ type: 'order', text: 'Order placed', data: { id: 7 } });
      expect(entry.kind).toBe('host');
      expect(entry.host).toStrictEqual({ type: 'order', data: { id: 7 } });
      expect(h.persisted).toStrictEqual([{ sessionId: SESSION.id, entries: [entry] }]);
      expect(h.entries).toStrictEqual([entry]);
    });

    await it('throws rather than drop it when there is no session to file it in', async () => {
      const h = harness({ bind: false });
      expect(() => h.session.appendHostEntry({ type: 'order', text: 'Order placed' })).toThrow(/no session/);
      h.session.startConversation('/synthetic/project');
      expect(() => h.session.appendHostEntry({ type: 'order', text: 'Order placed' })).toThrow(/no session/);
      expect(h.persisted).toStrictEqual([]);
    });

    await it('throws when no append was configured, instead of drawing a line nothing stores', async () => {
      const h = harness({ noAppend: true });
      expect(() => h.session.appendHostEntry({ type: 'order', text: 'Order placed' })).toThrow(/appendTurns/);
      expect(h.entries).toStrictEqual([]);
    });

    await it('refuses data over the cap and data that is not JSON', async () => {
      const h = harness();
      const add = (data: unknown) => () => h.session.appendHostEntry({ type: 'x', text: 'y', data });
      expect(add({ blob: 'x'.repeat(9000) })).toThrow(/too large/);
      expect(add({ run: () => 1 })).toThrow(/JSON/);
      expect(add({ gone: undefined })).toThrow(/JSON/);
      expect(add(new Map())).toThrow(/JSON/);
      expect(add({ n: 1n })).toThrow(/JSON/);
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      expect(add(cycle)).toThrow(/JSON/);
      expect(h.persisted).toStrictEqual([]);
      expect(add({ ok: [1, 'a', null, { b: true }] })).not.toThrow();
    });

    await it('refuses an entry no surface could show', async () => {
      const h = harness();
      expect(() => h.session.appendHostEntry({ type: '', text: 'x' })).toThrow(/type/);
      expect(() => h.session.appendHostEntry({ type: 'x', text: '  ' })).toThrow(/text/);
      expect(h.persisted).toStrictEqual([]);
    });
  });

  await describe('agent-session — confirming an outward action (ADR 0011)', async () => {
    const ACTION = {
      kind: 'run-command',
      summary: 'Run a command',
      details: [{ label: 'Command', value: 'echo hi' }],
    };

    await it('records a card line and runs the action only after a yes', async () => {
      const h = harness();
      let ran = 0;
      const done = h.session.confirm(ACTION, () => ++ran);
      const pending = h.session.confirmations.pendingIn('window');
      expect(pending === null).toBe(false);
      expect(h.entries[0]!.host?.type).toBe('confirmation');
      expect(ran).toBe(0);
      h.session.confirmations.answer(pending!.id, true);
      expect((await done).type).toBe('ran');
      expect(ran).toBe(1);
    });

    await it('never runs an unapproved action: a no, a new message, Stop or a closed window', async () => {
      const closers: Array<(h: Harness, id: string) => void> = [
        (h, id) => void h.session.confirmations.answer(id, false),
        (h) => void h.session.prompt('something else'),
        (h) => h.session.stop(),
        (h) => void h.session.shutdown(0),
      ];
      for (const close of closers) {
        const h = harness();
        let ran = 0;
        const done = h.session.confirm(ACTION, () => ++ran);
        close(h, h.session.confirmations.pendingIn('window')!.id);
        const result = await done;
        expect(result.type).toBe('not-run');
        expect(ran).toBe(0);
      }
    });

    await it('stages a fixture card that runs only after a yes', async () => {
      const h = harness();
      expect(h.session.confirmationReady).toBe(true);
      const { id, done } = h.session.stageConfirmation(ACTION);
      expect(h.session.confirmations.get(id)?.status).toBe('pending');
      h.session.confirmations.answer(id, true);
      const result = await done;
      expect(result.type === 'ran' && result.value).toBe('ran');
    });

    await it('fails closed with no session to show the card in', async () => {
      const h = harness({ bind: false });
      let ran = 0;
      const result = await h.session.confirm(ACTION, () => ++ran);
      expect(result.type).toBe('not-run');
      expect(ran).toBe(0);
    });
  });

  await describe('agent-session — the options cache of a new chat', async () => {
    const NEW_CWD = '/synthetic/project';
    const memory = (): ConfigCache & { stored: Map<string, readonly SessionConfigOption[]> } => {
      const stored = new Map<string, readonly SessionConfigOption[]>();
      return {
        stored,
        read: (id) => (stored.get(id) as SessionConfigOption[] | undefined) ?? null,
        write: (id, options) => void stored.set(id, options),
      };
    };
    /** A first chat that starts with `session/new`, the only answer the cache keeps. */
    const warmUp = async (configCache: ConfigCache): Promise<void> => {
      const h = harness({ configCache, bind: false });
      h.session.startConversation(NEW_CWD);
      await h.session.prompt('warm');
    };

    await it('stores what the agent offered, per agent id', async () => {
      const configCache = memory();
      await warmUp(configCache);
      expect(configCache.stored.get('opencode')?.map((option) => option.id)).toEqualArray([
        'model',
        'effort',
        'mode',
      ]);
    });

    await it('shows the cached row in a new chat before any agent exists', async () => {
      const first = memory();
      await warmUp(first);
      const h = harness({ configCache: first, bind: false });
      h.session.startConversation(NEW_CWD);
      expect(h.session.configRow.visible).toBe(true);
      expect(h.session.configRow.controls.map((control) => control.id)).toEqualArray([
        'model',
        'effort',
        'mode',
      ]);
      expect(h.agent.calls('session/set_config_option').length).toBe(0);
    });

    await it('holds a pick made before the first message and sends it after session/new', async () => {
      const first = memory();
      await warmUp(first);
      const h = harness({ configCache: first, bind: false });
      h.session.startConversation(NEW_CWD);
      await h.session.setConfigOption('model', 'github-copilot/gpt-5.5-codex');
      // Shown at once, sent to no one: there is no agent to ask yet.
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      expect(h.agent.configSets).toStrictEqual([]);
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([
        { configId: 'model', value: 'github-copilot/gpt-5.5-codex' },
      ]);
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      // The cache keeps what a new session starts with, not the pick: an untouched cached row must
      // show the value the next session really gets, because only a pick is sent.
      const cachedModel = first.stored.get('opencode')?.find((option) => option.id === 'model')?.currentValue;
      expect(cachedModel).not.toBe('github-copilot/gpt-5.5-codex');
    });

    await it('drops a pick the agent no longer offers and shows the agent’s own value', async () => {
      const first = memory();
      await warmUp(first);
      const h = harness({
        configCache: first,
        bind: false,
        configOptions: opencodeConfigOptions().filter((option) => option.id !== 'effort'),
      });
      h.session.startConversation(NEW_CWD);
      await h.session.setConfigOption('effort', 'high');
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([]);
      expect(h.session.configRow.controls.map((control) => control.id)).toEqualArray(['model', 'mode']);
    });

    await it('does not cache what a loaded chat ended on', async () => {
      const configCache = memory();
      await harness({ configCache }).session.prompt('hello');
      expect(configCache.stored.size).toBe(0);
    });

    await it('shows nothing for a corrupt cache entry, and does not throw', async () => {
      const configCache: ConfigCache = { read: () => null, write: () => {} };
      const h = harness({ configCache, bind: false });
      h.session.startConversation(NEW_CWD);
      expect(h.session.configRow.visible).toBe(false);
    });

    await it('shows a remembered model on the cached row and sends it after session/new', async () => {
      const first = memory();
      await warmUp(first);
      const h = harness({ configCache: first, bind: false });
      h.session.startConversation(NEW_CWD);
      h.session.chooseNewChatOptions({ model: 'github-copilot/gpt-5.5-codex', effort: 'high' });
      expect(h.session.configRow.controls[0]?.selected).toBe(2);
      expect(h.agent.configSets).toStrictEqual([]);
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([
        { configId: 'model', value: 'github-copilot/gpt-5.5-codex' },
        { configId: 'effort', value: 'high' },
      ]);
      expect(h.session.startedWith).toStrictEqual({ model: 'github-copilot/gpt-5.5-codex', effort: 'high' });
    });

    await it('applies a remembered model without a cache, once the agent has answered', async () => {
      const h = harness({ bind: false });
      h.session.startConversation(NEW_CWD);
      h.session.chooseNewChatOptions({ model: 'github-copilot/gpt-5.5-codex' });
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([
        { configId: 'model', value: 'github-copilot/gpt-5.5-codex' },
      ]);
    });

    await it('says so on the row when the agent does not offer a remembered model', async () => {
      const h = harness({ bind: false });
      h.session.startConversation(NEW_CWD);
      h.session.chooseNewChatOptions({ model: 'synthetic/gone' });
      await h.session.prompt('hello');
      expect(h.agent.configSets).toStrictEqual([]);
      expect(h.session.configRow.error?.includes('synthetic/gone')).toBe(true);
      expect(h.session.startedWith).toStrictEqual({});
    });

    await it('a pick on the row wins over the remembered value, and another agent forgets both', async () => {
      const first = memory();
      await warmUp(first);
      const h = harness({ configCache: first, bind: false });
      h.session.startConversation(NEW_CWD);
      h.session.chooseNewChatOptions({ model: 'github-copilot/gpt-5.5-codex' });
      await h.session.setConfigOption('model', 'openrouter/anthropic/claude-sonnet-5.5');
      expect(h.session.configRow.controls[0]?.selected).toBe(1);
      h.session.chooseNewChatAgent({ id: 'opencode', source: 'host' });
      expect(h.session.configRow.controls[0]?.selected).not.toBe(1);
    });
  });

  await describe('agent-session — usage indicator (ADR 0017)', async () => {
    const limit = {
      sessionUpdate: 'usage_update',
      used: 80_000,
      size: 200_000,
      _meta: {
        '_claude/rateLimit': { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.85 },
      },
    };

    await it('shows context and a limit reported after the turn, and keeps the limit across a switch', async () => {
      const h = harness();
      await h.session.prompt('hello');
      expect(h.session.usage.visible).toBe(false);
      h.agent.pushUpdate(SESSION.id, limit);
      await h.flush();
      expect(h.usageViews.at(-1)?.context).toBe('60 % free');
      expect(h.usageViews.at(-1)?.limitSeverity).toBe('warning');
      // A limit is the account's: another conversation on the same agent still shows it, without the
      // first one's context.
      h.session.bind({ id: 'ses_fixture_other', cwd: '/fixture' });
      expect(h.usageViews.at(-1)?.context).toBe(null);
      expect(h.usageViews.at(-1)?.limit).toBe('5 h: 85 %');
    });

    await it('shows a limit heard in one chat in every chat on that agent, until a login replaces it', async () => {
      // Each chat runs its own process (ADR 0015); the limit is the account's.
      const limitMemory = new LimitMemory();
      const a = harness({ limitMemory });
      const b = harness({ limitMemory });
      await a.session.prompt('hello');
      a.agent.pushUpdate(SESSION.id, limit);
      await a.flush();
      expect(b.usageViews.at(-1)?.limit).toBe('5 h: 85 %');
      expect(b.session.usage.context).toBe(null);
      // A login restarts the agent: the old login's limits may be another account's.
      await a.session.restartAgent();
      expect(b.usageViews.at(-1)?.limit).toBe(null);
    });

    await it('tells what may be remembered: a snapshot, a used-up plan, and its end (ADR 0046)', async () => {
      const heard: QuotaNews[] = [];
      const limitMemory = new LimitMemory((news) => heard.push(news));
      const h = harness({ limitMemory, promptError: goLimit });
      await h.session.prompt('hello');
      const refused = heard.at(-1);
      expect(refused?.kind === 'report' && refused.report.source).toBe('refusal');
      expect(refused?.kind === 'report' && refused.report.agent).toBe('opencode');
      h.agent.notify('quota/status_update', { pools: [{ poolId: 'plan', state: 'exhausted', meters: [] }] });
      await h.flush();
      const status = heard.at(-1);
      expect(status?.kind === 'report' && status.report.windows[0]?.state).toBe('used-up');
      const fine = harness({ limitMemory });
      await fine.session.prompt('hello');
      expect(heard.at(-1)?.kind).toBe('answered');
    });

    await it('a login forgets the limits also when no agent runs here (ADR 0046)', async () => {
      const heard: QuotaNews[] = [];
      const h = harness({ limitMemory: new LimitMemory((news) => heard.push(news)) });
      await h.session.restartAgent();
      expect(heard).toStrictEqual([]);
      expect(await h.session.restartAgent({ loginOf: 'claude' })).toBe(true);
      expect(heard).toStrictEqual([{ kind: 'forget', agent: 'claude' }]);
    });

    await it("ignores another session's usage", async () => {
      const h = harness();
      await h.session.prompt('hello');
      h.agent.pushUpdate('ses_fixture_other', limit);
      await h.flush();
      expect(h.session.usage.visible).toBe(false);
    });
  });

  await describe('agent-session — context limit (ADR 0020)', async () => {
    await it('starts Claude Code with the limit and measures free context to it', async () => {
      let limit: number | null = 400_000;
      const h = harness({ command: CLAUDE_COMMAND, contextLimit: () => limit });
      await h.session.prompt('hello');
      expect(h.opened[0]?.env?.[CLAUDE_AUTO_COMPACT_ENV]).toBe('400000');
      h.agent.pushUpdate(SESSION.id, { sessionUpdate: 'usage_update', used: 100_000, size: 1_000_000 });
      await h.flush();
      expect(h.usageViews.at(-1)?.context).toBe('75 % free');
      // A changed setting does not restart the running process: the next turn keeps it and its limit.
      limit = null;
      await h.session.prompt('again');
      expect(h.opened.length).toBe(1);
      expect(h.session.usage.compactAt).toBe(400_000);
    });

    await it('applies a changed limit when the agent is restarted', async () => {
      let limit: number | null = 400_000;
      // The fixture has one transport, so the second process only gets as far as its command.
      const h = harness({ command: CLAUDE_COMMAND, contextLimit: () => limit, failAfterFirstOpen: true });
      await h.session.prompt('hello');
      limit = 200_000;
      expect(await h.session.restartAgent()).toBe(true);
      await h.session.prompt('again');
      expect(h.opened.length).toBe(2);
      expect(h.opened[1]?.env?.[CLAUDE_AUTO_COMPACT_ENV]).toBe('200000');
    });

    await it('passes no variable to an agent without the knob', async () => {
      const h = harness({ contextLimit: () => 400_000 });
      await h.session.prompt('hello');
      expect(h.opened[0]?.env).toBe(OPENCODE_COMMAND.env);
    });
  });

  await describe('agent-session — running tasks (ADR 0016)', async () => {
    const spawned = {
      sessionUpdate: 'async_task_spawned',
      asyncTaskId: 'task_fixture',
      name: 'run the suite',
      taskType: 'bash',
    };
    const finished = {
      sessionUpdate: 'async_task_state_update',
      asyncTaskId: 'task_fixture',
      state: 'completed',
    };

    await it('shows a background job after the turn has ended, and hides it when the job ends', async () => {
      // The key case: the prompt answered, the work did not stop.
      const h = harness();
      await h.session.prompt('start the tests in the background');
      expect(h.session.turnRunning).toBe(false);
      h.agent.pushUpdate(SESSION.id, spawned);
      await h.flush();
      expect(h.session.tasks.visible).toBe(true);
      expect(h.taskViews.at(-1)?.summary).toBe('Script running: run the suite');
      h.agent.pushUpdate(SESSION.id, finished);
      await h.flush();
      expect(h.taskViews.at(-1)?.visible).toBe(false);
    });

    await it("keeps another session's tasks off the screen until that session is bound", async () => {
      const h = harness();
      await h.session.prompt('hello');
      h.agent.pushUpdate('ses_fixture_other', spawned);
      await h.flush();
      expect(h.session.tasks.visible).toBe(false);
      h.session.bind({ id: 'ses_fixture_other', cwd: '/fixture' });
      expect(h.taskViews.at(-1)?.visible).toBe(true);
    });

    await it('stops every task when the agent goes away', async () => {
      const h = harness();
      await h.session.prompt('hello');
      h.agent.pushUpdate(SESSION.id, spawned);
      await h.flush();
      expect(h.session.tasks.visible).toBe(true);
      h.agent.vanish();
      expect(h.session.tasks.visible).toBe(false);
    });

    await it('shows a background subagent after the turn, with its steps, until its state update', async () => {
      // AIR's nativeSubagentSessions + backgroundSubagents: the turn answered, the child works on.
      const h = harness();
      await h.session.prompt('look into it in the background');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      await h.flush();
      expect(h.session.tasks.running.map((task) => task.title)).toStrictEqual(['Explore']);
      expect(h.session.tasksRunning).toBe(true);
      h.agent.pushUpdate(CHILD, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_c1',
        title: 'Read src/a.ts',
        kind: 'read',
      });
      await h.flush();
      expect(h.session.tasks.running[0]?.lastStep).toBe('Read src/a.ts');
      h.agent.pushUpdate(SESSION.id, {
        sessionUpdate: 'subagent_state_update',
        subagentSessionId: CHILD,
        state: 'completed',
      });
      await h.flush();
      expect(h.session.tasks.visible).toBe(false);
      expect(h.session.tasksRunning).toBe(false);
    });

    await it("leaves a background subagent running when the parent's turn ends", async () => {
      const h = harness({ holdTurn: true });
      const turn = h.session.prompt('delegate and finish');
      await h.waitUntil(() => h.agent.turnRunning);
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      await h.flush();
      h.agent.releaseTurn();
      await turn;
      expect(h.session.turnRunning).toBe(false);
      expect(h.session.tasks.running.map((task) => task.state)).toStrictEqual(['running']);
    });

    await it("records and draws the held session's updates that arrive after the turn", async () => {
      // backgroundSubagents: the agent's follow-up to a subagent's report comes outside any turn.
      const h = harness();
      await h.session.prompt('delegate in the background');
      h.agent.pushUpdate(SESSION.id, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'the subagent found it' },
      });
      await h.flush();
      expect(h.entries.some((entry) => entry.text.includes('the subagent found it'))).toBe(true);
      const recorded = h.persisted.flatMap((batch) => (batch.sessionId === SESSION.id ? batch.entries : []));
      expect(recorded.some((entry) => entry.text.includes('the subagent found it'))).toBe(true);
    });

    await it("ends a child's row after a switch to another conversation", async () => {
      const h = harness();
      await h.session.prompt('delegate');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      await h.flush();
      h.session.bind({ id: 'ses_fixture_b', cwd: '/fixture' });
      await h.session.prompt('something else');
      h.agent.pushUpdate(SESSION.id, {
        sessionUpdate: 'subagent_state_update',
        subagentSessionId: CHILD,
        state: 'completed',
      });
      await h.flush();
      expect(h.session.tasksRunning).toBe(false);
    });

    await it('keeps a running child across a switch away and back', async () => {
      // AIR never announces a child again after a load.
      const h = harness();
      await h.session.prompt('delegate');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      await h.flush();
      h.session.bind({ id: 'ses_fixture_b', cwd: '/fixture' });
      await h.session.prompt('something else');
      h.session.bind(SESSION);
      await h.session.prompt('back again');
      expect(h.session.tasks.running.map((task) => task.title)).toStrictEqual(['Explore']);
      h.agent.pushUpdate(SESSION.id, {
        sessionUpdate: 'subagent_state_update',
        subagentSessionId: CHILD,
        state: 'completed',
      });
      await h.flush();
      expect(h.session.tasks.visible).toBe(false);
    });

    await it('ignores a subagent announced in a session it does not hold', async () => {
      const h = harness();
      await h.session.prompt('hello');
      h.agent.pushUpdate('ses_fixture_stranger', CHILD_SPAWNED);
      await h.flush();
      expect(h.session.tasksRunning).toBe(false);
    });

    await it('writes no transcript line for a task update', async () => {
      const h = harness();
      await h.session.prompt('hello');
      const before = h.entries.length;
      h.agent.pushUpdate(SESSION.id, spawned);
      await h.flush();
      expect(h.entries.length).toBe(before);
    });
  });

  await describe("agent-session — a subagent's permission (ADR 0016, guardrail 2)", async () => {
    const OPTIONS = [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ];
    const childRequest = (sessionId: string) => ({
      sessionId,
      toolCall: { toolCallId: 'call_child_edit', title: 'Edit src/a.ts' },
      options: OPTIONS,
    });

    /** A surface that keeps each question open until the test answers it. */
    function surface(): {
      questions: PermissionQuestion[];
      answer: (id: string | null) => void;
      onPermission: (question: PermissionQuestion) => Promise<string | null>;
    } {
      const questions: PermissionQuestion[] = [];
      const pending: ((id: string | null) => void)[] = [];
      return {
        questions,
        answer: (id) => pending.shift()?.(id),
        onPermission: (question) =>
          new Promise<string | null>((resolve) => {
            questions.push(question);
            pending.push(resolve);
          }),
      };
    }

    await it("asks a known child's request in the parent chat, labelled, after the turn ended", async () => {
      const person = surface();
      // Auto mode too: a subagent's request is still put to the person.
      const h = harness({ onPermission: person.onPermission, permissionMode: 'auto' });
      await h.session.prompt('delegate in the background');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      h.agent.pushUpdate(CHILD, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_child_edit',
        title: 'Edit src/a.ts',
        kind: 'edit',
        locations: [{ path: '/fixture/src/a.ts' }],
        content: [{ type: 'diff', path: '/fixture/src/a.ts', oldText: 'a', newText: 'b' }],
      });
      const outcome = h.agent.requestPermission(childRequest(CHILD));
      await h.waitUntil(() => person.questions.length === 1);
      const view = person.questions[0]!.view;
      expect(view.subagent).toBe('Explore');
      expect(view.kind).toBe('edit');
      expect(view.locations).toStrictEqual(['/fixture/src/a.ts']);
      expect(view.changes?.length).toBe(1);
      // Outside a turn the turn state says nothing; the chat must still count as waiting.
      expect(h.session.turnRunning).toBe(false);
      expect(h.session.permissionWaiting).toBe(true);
      person.answer('yes');
      expect((await outcome).outcome).toStrictEqual({ outcome: 'selected', optionId: 'yes' });
      expect(h.session.permissionWaiting).toBe(false);
      const line = h.persisted
        .flatMap((batch) => (batch.sessionId === SESSION.id ? batch.entries : []))
        .at(-1);
      expect(line?.text).toContain('(subagent: Explore)');
    });

    await it('a card in a turn another session caused names that session (ADR 0035 §4)', async () => {
      const person = surface();
      const h = harness({ onPermission: person.onPermission });
      void h.session.prompt('[From session "Synthetic sender" on this device]\nRead it');
      const outcome = h.agent.requestPermission({
        sessionId: SESSION.id,
        toolCall: { toolCallId: 'call_answering', title: 'Read a file', kind: 'read' },
        options: OPTIONS,
      });
      await h.waitUntil(() => person.questions.length === 1);
      expect(person.questions[0]!.view.answering).toBe('Synthetic sender');
      person.answer('no');
      await outcome;
    });

    await it('asks a request from a session it cannot place, labelled, and Auto does not answer it', async () => {
      // A subagent whose spawn has not arrived: not cancelled, put to the person.
      const person = surface();
      const h = harness({ onPermission: person.onPermission, permissionMode: 'auto' });
      await h.session.prompt('hello');
      const outcome = h.agent.requestPermission({
        sessionId: 'ses_fixture_stranger',
        toolCall: { toolCallId: 'call_stranger', title: 'Read a file', kind: 'read' },
        options: OPTIONS,
      });
      await h.waitUntil(() => person.questions.length === 1);
      expect(person.questions[0]!.view.foreign).toBe(true);
      expect(person.questions[0]!.view.subagent).toBe(undefined);
      person.answer('no');
      expect((await outcome).outcome).toStrictEqual({ outcome: 'selected', optionId: 'no' });
      const line = h.persisted
        .flatMap((batch) => (batch.sessionId === SESSION.id ? batch.entries : []))
        .at(-1);
      expect(line?.text).toContain('another session ses_fixture_stranger');
    });

    await it('marks a subagent edit whose change nobody sent', async () => {
      const person = surface();
      const h = harness({ onPermission: person.onPermission });
      await h.session.prompt('delegate');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      void h.agent.requestPermission({
        sessionId: CHILD,
        toolCall: { toolCallId: 'call_child_bare', title: 'Edit src/b.ts', kind: 'edit' },
        options: OPTIONS,
      });
      await h.waitUntil(() => person.questions.length === 1);
      expect(person.questions[0]!.view.changeNotShown).toBe(true);
      person.answer(null);
    });

    await it("never answers a known child's request when no surface can ask: cancelled, recorded", async () => {
      const h = harness();
      await h.session.prompt('delegate');
      h.agent.pushUpdate(SESSION.id, CHILD_SPAWNED);
      const outcome = await h.agent.requestPermission(childRequest(CHILD));
      expect(outcome.outcome).toStrictEqual({ outcome: 'cancelled' });
    });
  });

  await describe('agent-session — slash commands (ADR 0018)', async () => {
    const announce = (h: Harness, sessionId: string, names: string[]) =>
      h.agent.pushUpdate(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: names.map((name) => ({ name, description: `${name} it` })),
      });

    await it('keeps an announcement that arrives after the turn, outside any turn', async () => {
      // Claude's adapter announces on a timer after the `session/new` or `session/load` answer, so the
      // list lands between turns; dropping it there would leave the composer with nothing to offer.
      const h = harness();
      await h.session.prompt('hello');
      announce(h, SESSION.id, ['compact', 'review']);
      await h.waitUntil(() => h.session.commands.length === 2);
      expect(h.session.commands.map((command) => command.name)).toStrictEqual(['compact', 'review']);
      expect(h.commandViews.at(-1)?.map((command) => command.name)).toStrictEqual(['compact', 'review']);
    });

    await it('shows another session its own list, not the one on screen', async () => {
      const h = harness();
      await h.session.prompt('hello');
      // The other session's first: the transport keeps order, so seeing ours means both arrived.
      announce(h, 'ses_other_0003', ['init']);
      announce(h, SESSION.id, ['compact']);
      await h.waitUntil(() => h.session.commands.length === 1);
      expect(h.session.commands[0]?.name).toBe('compact');
      h.session.bind({ id: 'ses_other_0003', cwd: '/fixture' });
      expect(h.session.commands[0]?.name).toBe('init');
    });

    await it('offers the agent’s last list in a conversation that was only opened', async () => {
      // A long, old conversation is where `/compact` is wanted, and opening one starts no agent.
      const memory = new CommandMemory();
      const first = harness({ commandMemory: memory });
      await first.session.prompt('hello');
      announce(first, SESSION.id, ['compact']);
      await first.waitUntil(() => first.session.commands.length === 1);
      const second = harness({ commandMemory: memory, bind: false });
      second.session.bind({ id: 'ses_fixture_0009', cwd: '/fixture' });
      expect(second.session.commands.map((command) => command.name)).toStrictEqual(['compact']);
      expect(second.opened.length).toBe(0);
      // Another project has other skills: its conversation is not offered this one's list.
      second.session.bind({ id: 'ses_fixture_0010', cwd: '/elsewhere' });
      expect(second.session.commands.length).toBe(0);
    });

    await it('tells the surface nothing when a rebind changes no list', async () => {
      const h = harness({ bind: false });
      h.session.bind({ id: 'ses_fixture_0011', cwd: '/fixture' });
      h.session.bind({ id: 'ses_fixture_0012', cwd: '/fixture' });
      expect(h.commandViews.length).toBe(0);
    });
  });
};
