/**
 * A `SessionHost` over the `SessionService`'s hosted sessions, for the session-tool tests and the stand-in probe.
 *
 * **The window's job, without the window.** The real host is the GTK window with its chat pool; this one
 * keeps one hosted session per child, records what `create`/`append` write, and reports a child's status
 * from its snapshot the way the window does. Each child runs on the launcher its spec names, while the
 * controller is built with the main session's command, so a start on another launcher goes through
 * `resolveAgent` exactly as a New chat on another agent does: the cross-provider path.
 *
 * `open` is the seam: a unit test passes a `FixtureAgent` transport per child, the probe passes nothing
 * and a real subprocess (the stand-in) starts.
 */

import {
  SessionService,
  openAgent,
  type ChatBackend,
  type McpOffer,
  type AgentCommand,
  type AgentHandle,
  type NewChatAgent,
  type NewSessionSpec,
  type OpenAgentOptions,
  type QuotaProviderView,
  type SpecContext,
} from '@lotsman/core';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  appendTurns,
  listedOf,
  type ListedSession,
  type SessionRecord,
  type TranscriptEntry,
} from '@lotsman/session';

import type { SessionRoom } from '../../src/core/memory-watch.ts';
import type { OwnFolders } from '../../src/core/own-folders.ts';
import type { DeskDevice, LiveSession, SessionDesk, SessionHost } from '../../src/core/session-desk.ts';
import { carryOverContext } from '../../src/core/session-reset.ts';

/** A start the desk asked the person about: the filled card, waiting for a Start or a dismissal. */
export interface AskedStart {
  readonly spec: NewSessionSpec;
  readonly prompt: string;
  /** The MCP servers the card says the asking session does not have itself. */
  readonly asksFor: readonly string[];
  /** The person starts it (maybe after changing a row): resolves with the new id. */
  confirm(): Promise<string | null>;
  /** The person dismisses the card. */
  decline(): void;
}

export interface TestSessionHostOptions {
  /** Launchers by id. The first is the main session's own. */
  readonly launchers: Readonly<Record<string, AgentCommand>>;
  /** The connection for the `index`-th child; absent: a real subprocess. */
  readonly open?: (
    command: AgentCommand,
    index: number,
  ) => (options: OpenAgentOptions) => Promise<AgentHandle>;
  /** The person's own sessions, already in the store. */
  readonly records?: readonly SessionRecord[];
  readonly defaultCwd: string;
  /** What a start may name; absent: every launcher on its own login. */
  readonly agents?: readonly NewChatAgent[];
  readonly exists?: (path: string) => boolean;
  readonly room?: SessionRoom;
  readonly agentMode?: string | null;
  readonly mainModel?: string | null;
  readonly dataTier?: (id: string) => 'private' | 'public' | null;
  /** The ACP trace of a session, as `SessionHost.trace` answers it; absent: no trace here. */
  readonly trace?: (
    id: string,
    last: number,
    filter?: { method?: string; since?: string },
  ) => string[] | null;
  /** What each agent offered when it last answered, by launcher id; absent: it never answered. */
  readonly offered?: Readonly<Record<string, readonly SessionConfigOption[]>>;
  readonly now?: () => string;
  /** Makes the worktrees children ask for (ADR 0060); absent: none can be made here. */
  readonly ownFolders?: OwnFolders;
  /** The person's MCP servers and their defaults (ADR 0052); absent: none are known here. */
  readonly mcpServers?: readonly McpOffer[];
}

interface Child {
  readonly session: ChatBackend;
  readonly command: AgentCommand;
  readonly spec: NewSessionSpec;
  turn: Promise<void>;
}

export class TestSessionHost implements SessionHost {
  readonly #options: TestSessionHostOptions;
  readonly #records: SessionRecord[];
  readonly #children = new Map<string, Child>();
  readonly asked: AskedStart[] = [];
  /** The command each child's process was opened with, in order. */
  readonly opened: AgentCommand[] = [];
  /** What each start's spec said, by the new session's id. */
  specOf(id: string): NewSessionSpec | undefined {
    return this.#children.get(id)?.spec;
  }
  readonly sent: { id: string; text: string }[] = [];
  /** The parent each start named, by the new session's id (ADR 0023). */
  readonly parents = new Map<string, string | null>();
  /** The resets the desk filed (ADR 0029), in order: carried out by `startOver`, as the window does on idle. */
  readonly resets: { id: string; note: string | null }[] = [];
  desk: SessionDesk | null = null;
  /** The paired devices `sessions_list` names; a test sets it. */
  devices: () => readonly DeskDevice[] = () => [];
  /** What a device answers that is asked for its agents at a start. */
  agentsOn?: SessionHost['agentsOn'];
  /** The starts on another device (#317), in order; `startOn` answers with `remoteId`. */
  readonly remoteStarts: {
    device: string;
    agent: string;
    cwd: string;
    prompt: string;
    parent: string | null;
  }[] = [];
  remoteId: string | null = 'ses_remote_1';
  startOn?: SessionHost['startOn'] = (device, start, prompt, parent) => {
    this.remoteStarts.push({ device, ...start, prompt, parent });
    return Promise.resolve(this.remoteId);
  };
  /** Agent calls to sessions on another device (ADR 0035 §3), in order; `talkOn` answers `talk`. */
  readonly talks: {
    device: string;
    id: string;
    text: string;
    from: { session: string; label: string };
    waitMs: number | null;
  }[] = [];
  talk: Awaited<ReturnType<NonNullable<SessionHost['talkOn']>>> = { status: 'sent' };
  talkOn?: SessionHost['talkOn'] = (device, id, text, from, waitMs) => {
    this.talks.push({ device, id, text, from: { ...from }, waitMs });
    return Promise.resolve(this.talk);
  };
  /** What `listOn`/`readOn` answer for another device. */
  remoteSessions: Awaited<ReturnType<NonNullable<SessionHost['listOn']>>> = [];
  remoteEntries: Awaited<ReturnType<NonNullable<SessionHost['readOn']>>> = [];
  listOn?: SessionHost['listOn'] = () => Promise.resolve(this.remoteSessions);
  readOn?: SessionHost['readOn'] = () => Promise.resolve(this.remoteEntries);
  /** The production host map: every child is a hosted session, as in the window and `listen`. */
  readonly service = new SessionService();
  memory: SessionRoom;
  #started = 0;

  constructor(options: TestSessionHostOptions) {
    this.#options = options;
    this.#records = [...(options.records ?? [])];
    this.memory = options.room ?? { enough: true, available: 4 * 1024 ** 3 };
  }

  /** What the store holds, for a test to look into: the desk is given no such thing. */
  records(): readonly SessionRecord[] {
    return this.#records;
  }

  heads(): readonly ListedSession[] {
    return this.#records.map(listedOf);
  }

  head(id: string): ListedSession | undefined {
    return this.heads().find((head) => head.id === id);
  }

  ending(id: string): readonly TranscriptEntry[] {
    return this.record(id)?.turns ?? [];
  }

  record(id: string): SessionRecord | undefined {
    return this.records().find((record) => record.id === id);
  }

  child(id: string): ChatBackend | undefined {
    return this.#children.get(id)?.session;
  }

  live(id: string): LiveSession | null {
    const child = this.#children.get(id);
    if (!child) return null;
    const snapshot = child.session.snapshot;
    if (snapshot.attachment.status === 'failed')
      return { status: 'failed', failure: snapshot.attachment.kind };
    if (snapshot.state === 'thinking') return { status: 'running' };
    if (snapshot.state === 'waiting-for-you') return { status: 'waiting' };
    return { status: 'idle' };
  }

  get ownFolder(): SessionHost['ownFolder'] {
    return this.#options.ownFolders;
  }

  specContext(): SpecContext {
    return {
      agents:
        this.#options.agents ??
        Object.keys(this.#options.launchers).map((id) => ({ id, source: 'host' as const, label: id })),
      defaultMode: 'manual',
      defaultCwd: this.#options.defaultCwd,
      exists: this.#options.exists ?? (() => true),
      ...(this.#options.mcpServers ? { mcpServers: this.#options.mcpServers } : {}),
    };
  }

  start(
    spec: NewSessionSpec,
    prompt: string,
    ask: boolean,
    parent: string | null = null,
    root = false,
    asksFor: readonly string[] = [],
  ): Promise<string | null> {
    if (root) parent = null;
    if (!ask)
      return this.#open(spec, prompt).then((id) => {
        if (id !== null) this.parents.set(id, parent);
        return id;
      });
    return new Promise((resolve) => {
      this.asked.push({
        spec,
        prompt,
        asksFor,
        confirm: async () => {
          const id = await this.#open(spec, prompt);
          if (id !== null) this.parents.set(id, parent);
          resolve(id);
          return id;
        },
        decline: () => resolve(null),
      });
    });
  }

  async #open(spec: NewSessionSpec, prompt: string): Promise<string | null> {
    const launchers = this.#options.launchers;
    const main = Object.values(launchers)[0]!;
    const command = launchers[spec.agent.id];
    if (!command) return null;
    const index = this.#started++;
    const open = this.#options.open?.(command, index);
    let id: string | null = null;
    const { view: session } = this.service.host({
      // Built with the main session's command, like the window's chat: the child's launcher comes in
      // through `resolveAgent`, so a start on another launcher is the New-chat path, not a second one.
      command: main,
      now: this.#options.now ?? (() => new Date().toISOString()),
      permissionMode: spec.mode,
      events: {
        onSnapshot: (snapshot) => {
          if (snapshot.sessionId !== null) id = snapshot.sessionId;
          if (id !== null) this.desk?.observe(id);
        },
        onEntries: () => {},
        onNotice: () => {},
      },
      create: (record) => {
        this.#records.push(record);
      },
      append: (sessionId, entries) => {
        const at = this.#records.findIndex((record) => record.id === sessionId);
        if (at >= 0) this.#records[at] = appendTurns(this.#records[at]!, entries);
      },
      resolveAgent: async (agentId, _source, account) => {
        const launcher = launchers[agentId];
        const resolved = launcher && account !== undefined ? { ...launcher, account } : launcher;
        return resolved
          ? { agent: { command: resolved, source: 'host', version: null, isolation: null } }
          : { problem: `no launcher ${agentId}` };
      },
      ...(this.#options.ownFolders
        ? {
            makeOwnFolder: (cwd, wish, signal) => this.#options.ownFolders!.make(cwd, wish, signal),
          }
        : {}),
      open: async (options) => {
        this.opened.push(options.command);
        return open ? open(options) : openAgent(options);
      },
    });
    session.startConversation(spec.cwd);
    session.chooseNewChatAgent({ ...spec.agent, source: 'host' });
    // As the window's `proposeNewChat` does: the spec's model and effort are the new chat's wishes.
    session.chooseNewChatOptions({
      ...(spec.model !== undefined ? { model: spec.model } : {}),
      ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
    });
    if (spec.worktree) session.chooseNewChatOwnFolder(spec.worktree);
    const turn = session.prompt(prompt);
    for (let i = 0; i < 5_000 && session.snapshot.sessionId === null; i += 1) {
      if (session.snapshot.attachment.status === 'failed') return null;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const started = session.snapshot.sessionId;
    if (started === null) return null;
    this.#children.set(started, { session, command, spec, turn });
    return started;
  }

  send(id: string, text: string, interrupt = false): 'sent' | 'queued' | 'interrupting' {
    const child = this.#children.get(id);
    if (!child) throw new Error(`no live chat for ${id}`);
    this.sent.push({ id, text });
    if (child.session.snapshot.state === 'thinking') {
      child.turn = child.turn.then(() => child.session.prompt(text));
      // As the chat's "Send now": the cancelled turn's end is what sends the message.
      if (interrupt) child.session.stop();
      return interrupt ? 'interrupting' : 'queued';
    }
    child.turn = child.session.prompt(text);
    return 'sent';
  }

  cancel(id: string): boolean {
    const child = this.#children.get(id);
    if (!child || child.session.snapshot.state !== 'thinking') return false;
    child.session.stop();
    return true;
  }

  async end(id: string): Promise<void> {
    const child = this.#children.get(id);
    if (!child) return;
    await this.service.end(id, 50);
    this.#children.delete(id);
  }

  reset(id: string, note: string | null): void {
    this.resets.push({ id, note });
  }

  /**
   * Carry the oldest filed reset out, as the window does once the turn has ended: the old agent is shut
   * down, a fresh session starts with the same settings and `prompt` as its first message, the note in
   * front as context, and the desk is told the new id. Resolves with it, or `null` when nothing was filed.
   */
  async startOver(prompt: string): Promise<string | null> {
    const filed = this.resets.shift();
    const child = filed ? this.#children.get(filed.id) : undefined;
    if (!filed || !child) return null;
    await child.turn;
    await this.service.end(filed.id, 50);
    this.#children.delete(filed.id);
    const body = filed.note === null ? prompt : `${carryOverContext(filed.note)}\n\n${prompt}`;
    const fresh = await this.#open(child.spec, body);
    if (fresh === null) return null;
    this.parents.set(fresh, this.parents.get(filed.id) ?? null);
    this.desk?.moved(filed.id, fresh);
    return fresh;
  }

  /** Let a child's running turn settle. */
  async settle(id: string): Promise<void> {
    await this.#children.get(id)?.turn;
  }

  /** Set by a test whose starts wait for the processor (ADR 0063). */
  holdStart?: SessionHost['holdStart'];
  dropStart?: SessionHost['dropStart'];

  room(): SessionRoom {
    return this.memory;
  }

  agentMode(): string | null {
    return this.#options.agentMode === undefined ? 'build' : this.#options.agentMode;
  }

  mainModel(): string | null {
    return this.#options.mainModel ?? null;
  }

  dataTier(id: string): 'private' | 'public' | null {
    return this.#options.dataTier?.(id) ?? null;
  }

  trace(id: string, last: number, filter?: { method?: string; since?: string }): string[] | null {
    return this.#options.trace?.(id, last, filter) ?? null;
  }

  /** What is remembered of the allowances (ADR 0046); a test sets it. */
  quota: () => readonly QuotaProviderView[] = () => [];

  offered(agentId: string): readonly SessionConfigOption[] | null {
    return this.#options.offered?.[agentId] ?? null;
  }

  rename(id: string, title: string): void {
    const at = this.#records.findIndex((record) => record.id === id);
    if (at < 0) throw new Error(`no session ${id}`);
    this.#records[at] = { ...this.#records[at]!, title };
  }
}
