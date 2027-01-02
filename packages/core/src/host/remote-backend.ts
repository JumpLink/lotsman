/**
 * A `ChatBackend` over a link (plan session-host 3.5): what a window drives when another process holds
 * the session host. Commands are `call` frames; the getters read the last `state` frame the host sent
 * (one arrives before every event and after every command); the events are the host's, by name.
 *
 * Only plain values cross. The controller options with functions in them (the store, the agent
 * resolution, the caches) are the host's own (`HostServerOptions.optionsFor`); a viewer sends a
 * {@link HostSessionSpec}. The viewer's `turnContext` is computed here and sent with each prompt.
 *
 * **Not over the link:** the window's run confirmations (`confirm`, `stageConfirmation`). Their `run`
 * is a function of the window's process; a remote viewer fails them closed (`expired`), as a chat with
 * no session does. `confirmations` is an empty book of this viewer's.
 *
 * Until the host answered `open`, the getters are those of a controller that has not started (a
 * fresh `AgentSession` in this process, never started), so a surface built synchronously draws an
 * empty chat and not `undefined`.
 *
 * No `gi://`.
 */

import { Buffer } from 'node:buffer';

import type { PromptImage } from '../prompt-images.ts';
import {
  AgentSession,
  type AgentSessionEvents,
  type AgentSessionOptions,
  type AgentSnapshot,
} from '../agent-session.ts';
import type { AgentCommand } from '../agents/stdio.ts';
import { configRowInput, type ConfigRowView } from '../config-row.ts';
import { ConfirmationBook } from '../confirmation.ts';
import { ownFolderProblemText } from '../disk/own-folder.ts';
import type { ChatBackend, ChatBackendFactory } from './chat-backend.ts';
import type { Frame, LinkCaller } from './local-link.ts';

/** The getters a surface reads; sent as the `state` frame. */
export const CHAT_BACKEND_GETTERS = [
  'acceptsImages',
  'activeMcpServers',
  'agentRunning',
  'commands',
  'configOptions',
  'confirmationReady',
  'mcpToggles',
  'permissionAsked',
  'permissionMode',
  'permissionWaiting',
  'snapshot',
  'startedWith',
  'tasksRunning',
  'turnRunning',
  'turnSessionId',
  'usage',
  'waitingQuestion',
] as const;

/** The commands a remote viewer may send. */
export const CHAT_BACKEND_METHODS = [
  'appendHostEntry',
  'bind',
  'changeAccount',
  'changeFolder',
  'chooseNewChatAgent',
  'chooseNewChatFolder',
  'chooseNewChatMode',
  'chooseNewChatOptions',
  'chooseNewChatOwnFolder',
  'chooseNewChatServers',
  'dismissPermission',
  'prompt',
  'restartAgent',
  'restoreFolder',
  'rewind',
  'rewindTargets',
  'setConfigOption',
  'setConfigSwitch',
  'setMcpServer',
  'setPermissionMode',
  'setSessionMode',
  'stageConfigOption',
  'stagePermissionRequest',
  'startConversation',
  'startNow',
  'steer',
  'stop',
  'stopTask',
  'superviseNewChat',
  'warmUp',
] as const;

/** What a viewer may ask the host to start a session from: plain values only. */
export interface HostSessionSpec {
  readonly command: AgentSessionOptions['command'];
  readonly source?: AgentSessionOptions['source'];
  readonly permissionMode?: AgentSessionOptions['permissionMode'];
  readonly mcpServers?: AgentSessionOptions['mcpServers'];
  readonly supervisedMcpServers?: AgentSessionOptions['supervisedMcpServers'];
  readonly mcpDefaults?: AgentSessionOptions['mcpDefaults'];
}

/** The plain part of a viewer's controller options. */
export function specOf(options: AgentSessionOptions): HostSessionSpec {
  return {
    command: options.command,
    ...(options.source ? { source: options.source } : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
    ...(options.supervisedMcpServers ? { supervisedMcpServers: options.supervisedMcpServers } : {}),
    ...(options.mcpDefaults ? { mcpDefaults: options.mcpDefaults } : {}),
  };
}

/** What a detached viewer reports as off, so a closing window does not wait on a turn it left. */
const DETACHED_IDLE = new Set([
  'agentRunning',
  'turnRunning',
  'tasksRunning',
  'permissionWaiting',
  'permissionAsked',
]);

const NOOP_EVENTS: AgentSessionEvents = { onSnapshot: () => undefined, onEntries: () => undefined };

/** A viewer of a hosted session in another process. */
/**
 * A new session's parent as `start` takes it: on the calling device (`onCaller`), on another paired
 * device (`device`), or on the target itself (neither).
 */
export interface StartParent {
  readonly id: string;
  readonly onCaller?: true;
  readonly device?: string;
}

export class RemoteBackend {
  readonly #caller: LinkCaller;
  readonly #events: AgentSessionEvents;
  readonly #turnContext: (() => string | null) | undefined;
  readonly #upload:
    | ((bytes: Uint8Array, image: { readonly mimeType: string }) => Promise<string>)
    | undefined;
  readonly #book = new ConfirmationBook();
  readonly #ready: Promise<number | null>;
  #state: Record<string, unknown>;
  /** What `onConfig` brought last. Not in the `state` frame: with every model of an agent it is large. */
  #configRow: ConfigRowView = configRowInput({ options: null, busy: false, error: null });
  #sub: number | null = null;
  #detached = false;
  /** Prompts the host has not taken yet. Its last state still says that nothing runs. */
  #sending = 0;
  /** A turn ran at the host since the last prompt went out, so that prompt arrived. */
  #began = false;
  /** The link it was opened on is gone, and its `sub` with it: on a new link that number is another viewer's. */
  #lost = false;
  /** The permission questions on this surface that the host waits for. */
  readonly #asked = new Set<string>();
  #unlisten: () => void = () => undefined;

  /**
   * `target.attach` joins a live session; `target.resume` joins it, or has the host start a stored one
   * (a paired device's session, plan 4.8); `target.start` has a paired device's host start a new one by
   * agent id and folder (plan 4.5). None: a new session from `options`.
   */
  constructor(
    caller: LinkCaller,
    options: AgentSessionOptions,
    target: {
      readonly attach?: string;
      readonly resume?: string;
      readonly start?: {
        readonly agent: string;
        readonly cwd: string;
        /** The new session's parent (ADR 0034 amendment §11), as `start`'s `parent` takes it. */
        readonly parent?: StartParent;
        /** A worktree of its own there (ADR 0060); `null`: that host names the branch. */
        readonly worktree?: { readonly branch: string | null };
      };
      /**
       * Sends one image's bytes ahead as a file (ADR 0036 §4) and gives its transfer id; a device link
       * cannot carry them inline. Absent: images go inline, as to this machine's own host.
       */
      readonly upload?: (bytes: Uint8Array, image: { readonly mimeType: string }) => Promise<string>;
    } = {},
  ) {
    this.#caller = caller;
    this.#events = options.events;
    this.#turnContext = options.turnContext;
    this.#upload = target.upload;
    const blank = new AgentSession({ command: options.command, events: NOOP_EVENTS });
    this.#state = Object.fromEntries(
      CHAT_BACKEND_GETTERS.map((key) => [key, (blank as unknown as Record<string, unknown>)[key] ?? null]),
    );
    const pending: Frame[] = [];
    this.#unlisten = caller.listen((frame) => {
      if (this.#sub === null) pending.push(frame);
      else if (frame['sub'] === this.#sub) this.#frame(frame);
    });
    const opened = target.attach
      ? caller.call('attach', { id: target.attach })
      : target.resume
        ? caller.call('resume', { id: target.resume })
        : target.start
          ? caller.call('start', {
              agent: target.start.agent,
              cwd: target.start.cwd,
              ...(target.start.parent ? { parent: { ...target.start.parent } } : {}),
              ...(target.start.worktree ? { worktree: { ...target.start.worktree } } : {}),
            })
          : caller.call('open', { spec: specOf(options) as unknown as Frame[string] });
    this.#ready = opened.then(
      (value) => {
        const { sub, state, worktree } = value as {
          sub: number;
          state: Record<string, unknown>;
          worktree?: unknown;
        };
        // A host that took the start and said nothing of the worktree would run it in the folder itself.
        if (target.start?.worktree && worktree !== true) {
          void caller.call('detach', { sub }).catch(() => undefined);
          this.#events.onNotice?.(ownFolderProblemText({ why: 'unable' }));
          return null;
        }
        this.#sub = sub;
        this.#state = state;
        for (const frame of pending.splice(0)) if (frame['sub'] === sub) this.#frame(frame);
        if (this.#detached) void caller.call('detach', { sub }).catch(() => undefined);
        return sub;
      },
      (error: unknown) => {
        this.#events.onNotice?.(error instanceof Error ? error.message : String(error));
        return null;
      },
    );
    const forget = caller.link.onClose(() => {
      this.#lost = true;
      this.#unlisten();
      // Nobody is there to take an answer, so no card may go on offering one.
      for (const id of this.#asked) this.#events.onPermissionSettled?.(id, null);
      if (!this.#detached) this.#events.onNotice?.('The session host went away.');
    });
    // The link outlives every chat on it, so what a chat leaves there keeps that chat in memory.
    const unlisten = this.#unlisten;
    this.#unlisten = () => {
      unlisten();
      forget();
    };
  }

  /** The id of this viewer on the host, once it answered. */
  get ready(): Promise<number | null> {
    return this.#ready;
  }

  get confirmations(): ConfirmationBook {
    return this.#book;
  }

  get configRow(): ConfigRowView {
    return this.#configRow;
  }

  confirm(): Promise<{
    readonly type: 'not-run';
    readonly outcome: { readonly type: 'expired'; readonly reason: 'session-ended' };
  }> {
    return Promise.resolve({ type: 'not-run', outcome: { type: 'expired', reason: 'session-ended' } });
  }

  stageConfirmation(): { readonly id: string; readonly done: ReturnType<RemoteBackend['confirm']> } {
    return { id: '', done: this.confirm() };
  }

  /** A viewer's shutdown leaves the session running (3.8); the host ends it. */
  async shutdown(): Promise<void> {
    if (this.#detached) return;
    this.#detached = true;
    this.#unlisten();
    const sub = this.#sub;
    if (sub !== null && !this.#lost) await this.#caller.call('detach', { sub }).catch(() => undefined);
  }

  /** A sentence for the chat's notice line, unless this viewer has left. */
  notice(message: string): void {
    if (!this.#detached) this.#events.onNotice?.(message);
  }

  /** What the surface adds to a turn. A failure in it costs the addition, never the person's message. */
  #contextOfTurn(): string | null {
    try {
      return this.#turnContext?.() ?? null;
    } catch (error) {
      console.log(
        `lotsman: a message goes out without its context — ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Send one command; resolves with the host's answer. */
  async command(method: string, args: readonly unknown[]): Promise<unknown> {
    const sub = await this.#ready;
    if (sub === null || this.#detached || this.#lost) throw new Error('not connected to the session host');
    // Only a prompt starts a turn, so only it carries the turn's context.
    const extra = method === 'prompt' ? { context: this.#contextOfTurn() } : {};
    if (
      (method === 'prompt' || method === 'steer') &&
      Array.isArray(args[1]) &&
      args[1].length > 0 &&
      this.#upload
    )
      args = [args[0], await this.#uploaded(args[1] as readonly PromptImage[]), ...args.slice(2)];
    return this.#caller.call('call', { sub, method, args: args as Frame[string], ...extra });
  }

  /**
   * Send a prompt. The turn counts as running from here on, as it does in process: a window puts a hidden chat at
   * rest away, and one put away before the host answered lost its message without a word.
   */
  async prompt(args: readonly unknown[]): Promise<unknown> {
    this.#sending += 1;
    this.#began = false;
    try {
      return await this.command('prompt', args);
    } catch (error) {
      // The link ended before the host said that a turn runs, so the words are the person's again.
      if (this.#lost && !this.#began && !this.#detached)
        this.#events.onNotStarted?.(String(args[0] ?? ''), (args[1] ?? []) as readonly PromptImage[]);
      throw error;
    } finally {
      this.#sending -= 1;
      // The host's state came before its answer. If no turn runs by it, nothing else says that this is over.
      if (!this.#detached && this.#sending === 0 && this.#state['turnRunning'] !== true)
        this.#events.onSnapshot(this.#state['snapshot'] as AgentSnapshot);
    }
  }

  /** Each image's bytes go first; the prompt then names them by transfer id. */
  async #uploaded(images: readonly PromptImage[]): Promise<unknown[]> {
    const sent: unknown[] = [];
    for (const { data, ...rest } of images)
      sent.push({ ...rest, tid: await this.#upload!(new Uint8Array(Buffer.from(data, 'base64')), rest) });
    return sent;
  }

  /**
   * The local effect a surface reads right after a command, before the host's `state` frame arrives:
   * `startConversation` makes a conversation pending at once, as it does in process. The next state
   * frame replaces it with the host's.
   */
  expect(method: string): void {
    if (method !== 'startConversation') return;
    const snapshot = this.#state['snapshot'] as Record<string, unknown> | null;
    if (snapshot) this.#state = { ...this.#state, snapshot: { ...snapshot, startsConversation: true } };
  }

  read(key: string): unknown {
    // A viewer that left runs nothing here: the session goes on in the host, not in this process.
    if (this.#detached && DETACHED_IDLE.has(key)) return false;
    if (key === 'turnRunning' && this.#sending > 0) return true;
    return this.#state[key];
  }

  #frame(frame: Frame): void {
    const event = frame['event'];
    if (event === 'state') {
      this.#state = { ...this.#state, ...(frame['data'] as Record<string, unknown>) };
      if (this.#state['turnRunning'] === true) this.#began = true;
      return;
    }
    if (typeof event !== 'string') return;
    const handler = (this.#events as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>)[
      event
    ];
    const args = Array.isArray(frame['data']) ? (frame['data'] as unknown[]) : [];
    if (event === 'onConfig' && args[0]) this.#configRow = args[0] as ConfigRowView;
    const ask = frame['ask'];
    let result: unknown;
    try {
      result = handler?.(...args);
    } catch (error) {
      result = undefined;
      console.log(`lotsman: a host event failed — ${error instanceof Error ? error.message : String(error)}`);
    }
    if (typeof ask !== 'string') return;
    const question =
      event === 'onPermission' ? (args[0] as { readonly id?: string } | undefined)?.id : undefined;
    if (question !== undefined) this.#asked.add(question);
    void Promise.resolve(result)
      .then(
        (value) =>
          // On a new link `ask` is another host's question.
          this.#lost
            ? undefined
            : this.#caller
                .call('reply', { ask, value: (value ?? null) as Frame[string] })
                .catch(() => undefined),
        () => undefined,
      )
      .finally(() => question !== undefined && this.#asked.delete(question));
  }
}

/**
 * What a surface may ask of a chat and `RemoteBackend` has not. The cast below hides it from the compiler, and the
 * surface then reads `undefined`: a name here does not compile.
 */
type Missing = Exclude<
  keyof ChatBackend,
  | (typeof CHAT_BACKEND_GETTERS)[number]
  | (typeof CHAT_BACKEND_METHODS)[number]
  | keyof RemoteBackend
  // Asked by the host itself, of the chat it has in its own process.
  | 'checkAnswer'
>;
const NOTHING_MISSING: [Missing] extends [never] ? true : Missing = true;
void NOTHING_MISSING;

/** `RemoteBackend` as the `ChatBackend` a surface drives. */
export function asChatBackend(remote: RemoteBackend): ChatBackend {
  const commands = new Set<string>(CHAT_BACKEND_METHODS);
  const getters = new Set<string>(CHAT_BACKEND_GETTERS);
  return new Proxy(remote as unknown as ChatBackend, {
    get(target, key) {
      if (typeof key === 'string' && getters.has(key)) return remote.read(key);
      if (typeof key === 'string' && commands.has(key))
        return (...args: unknown[]) => {
          const sent = key === 'prompt' ? remote.prompt(args) : remote.command(key, args);
          remote.expect(key);
          // A fire-and-forget command's failure is a notice, not an unhandled rejection. A refused
          // prompt (its image refused by the host) is said in the chat: the composer awaits nothing.
          sent.catch((error: unknown) => {
            if (key === 'prompt') remote.notice(error instanceof Error ? error.message : String(error));
          });
          return sent;
        };
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(remote) : value;
    },
  });
}

/** Every chat on the host behind `caller`: a new session for each, or `attach` an id. */
export function remoteBackends(caller: LinkCaller): ChatBackendFactory {
  return (options) => asChatBackend(new RemoteBackend(caller, options));
}

/**
 * Start a session on another device's host and send its first message, without a page on screen
 * (`lotsman_session_start` with `device`, #317). The same `start` call the "Run where?" form makes, so
 * the origin checks `start` (or asks its person, 4.7) exactly as for a person. Resolves with the new
 * session's id once the origin filed it, or `null` when it refused or did not answer in `waitMs`.
 * The viewer then leaves; the session runs on at its origin (3.8).
 */
export async function startOnDevice(
  caller: LinkCaller,
  start: { readonly agent: string; readonly cwd: string; readonly parent?: StartParent },
  prompt: string,
  command: AgentCommand,
  waitMs = 20_000,
): Promise<string | null> {
  let filed: (id: string) => void = () => undefined;
  const id = new Promise<string>((resolve) => (filed = resolve));
  const events: AgentSessionEvents = {
    onSnapshot: () => undefined,
    onEntries: () => undefined,
    onConversation: (record) => filed(record.id),
  };
  const raw = new RemoteBackend(caller, { command, events }, { start });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if ((await raw.ready) === null) return null;
    // Not awaited: it settles when the turn ends, and the session is filed before that.
    void raw.command('prompt', [prompt]).catch(() => undefined);
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
    return await Promise.race([id, late]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await raw.shutdown();
  }
}

const TALK_POLL_MS = 100;

/** What a message to a session on a paired device came to (ADR 0035 §1). */
export type DeviceTalk =
  | { readonly status: 'sent' }
  | { readonly status: 'answered'; readonly answer: string }
  | { readonly status: 'open' };

/**
 * An agent's message to session `id` on the device behind `caller` (ADR 0035 §3): the link first speaks
 * for `from` (`as-agent`), so that host checks its device's rights and its own reach rule and writes the
 * sender line itself. `waitMs` `null` is `send`; a number is `ask`, answered with the reply of the turn
 * it caused, or `open` when that turn has not ended in time. Throws what the host refused.
 */
export async function talkOnDevice(
  caller: LinkCaller,
  from: { readonly session: string; readonly label: string },
  id: string,
  text: string,
  command: AgentCommand,
  waitMs: number | null,
): Promise<DeviceTalk> {
  await caller.call('as-agent', { session: from.session, label: from.label });
  const said: string[] = [];
  let poke: () => void = () => undefined;
  let refused = '';
  const events: AgentSessionEvents = {
    onNotice: (message) => {
      if (refused === '') refused = message;
    },
    onSnapshot: () => poke(),
    onEntries: (entries) => {
      for (const entry of entries) if (entry.kind === 'agent') said.push(entry.text);
      poke();
    },
  };
  const raw = new RemoteBackend(caller, { command, events }, { resume: id });
  try {
    if ((await raw.ready) === null) throw new Error(refused || `session ${id} did not open there`);
    await raw.command('prompt', [text]);
    if (waitMs === null) return { status: 'sent' };
    // Polled as well as poked: a state frame updates the viewer without an event of its own.
    let ran = false;
    const ended = new Promise<boolean>((resolve) => {
      const finish = (done: boolean): void => {
        clearTimeout(timer);
        clearInterval(tick);
        poke = () => undefined;
        resolve(done);
      };
      const timer = setTimeout(() => finish(false), waitMs);
      const tick = setInterval(() => poke(), TALK_POLL_MS);
      poke = () => {
        if (raw.read('turnRunning') === true) ran = true;
        else if (ran || said.length > 0) finish(true);
      };
      poke();
    });
    if (!(await ended)) return { status: 'open' };
    return { status: 'answered', answer: said.join('').trim() };
  } finally {
    await raw.shutdown();
  }
}
