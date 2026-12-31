/**
 * The session host's map of live sessions (plan session-host 3.3).
 *
 * Every live session is a `HostedSession`, keyed by a slot number from the moment it is built (a new
 * chat has no session id until its first prompt) and found by its session id once it has one. A surface
 * that builds a chat asks the service for a backend (`backend`, a `ChatBackendFactory`); the service
 * builds the controller from the surface's options, keeps it, and hands back the surface's view. So a
 * chat widget that goes away (retired, window closed) detaches and the session keeps running; `end`
 * stops it, and `restUnwatched` its agent once it has done nothing for a while.
 *
 * No `gi://`, no timers: the host process decides when to look (`restUnwatched`).
 */

import {
  AgentSession,
  type AgentSessionOptions,
  type BoundSession,
  type SubagentSession,
} from '../agent-session.ts';
import type { SessionOfGroup } from '../memory/look.ts';
import type { PermissionQuestion } from '../permission.ts';
import type { ChatBackend, ChatBackendFactory } from './chat-backend.ts';
import { ChildChat, type StoredSubagent } from './child-chat.ts';
import { HostedSession, type HostedView } from './hosted-session.ts';

/** What a session tool, a device or a window reads of a live session. */
export type LiveStatus = 'idle' | 'running' | 'waiting' | 'failed';

/** What became of `SessionService.restart`. `failed`: the old agent ended and the new one did not start. */
export type RestartOutcome = 'restarted' | 'busy' | 'none' | 'failed';

export interface SessionServiceOptions {
  /** Build the controller. Default: `new AgentSession(options)`; a test passes a fixture-backed one. */
  readonly build?: (options: AgentSessionOptions) => AgentSession | ChatBackend;
  /** A hosted session changed in a way a list shows (status, id, viewers). */
  readonly onChange?: () => void;
  /** The stored session `id` when it is a subagent's (`storedSubagent`), so that it can be opened to read. */
  readonly subagent?: (id: string) => StoredSubagent | null;
  /**
   * A stored chat as this host opens one by itself: for a message to a subagent whose chat runs nowhere. Its
   * words are the refusal when it throws. Absent: only a chat that runs can be reached.
   */
  readonly resume?: (
    id: string,
  ) => { readonly options: Omit<AgentSessionOptions, 'events'>; readonly session: BoundSession } | null;
}

export class SessionService {
  readonly #build: (options: AgentSessionOptions) => AgentSession | ChatBackend;
  readonly #onChange: () => void;
  readonly #subagent: NonNullable<SessionServiceOptions['subagent']>;
  readonly #resume: SessionServiceOptions['resume'];
  readonly #slots = new Map<number, HostedSession>();
  /** Since when a session has been seen at rest with nobody watching. Forgotten when it works or is opened. */
  readonly #quiet = new Map<HostedSession, number>();
  #next = 1;

  constructor(options: SessionServiceOptions = {}) {
    this.#build = options.build ?? ((o) => new AgentSession(o));
    this.#onChange = options.onChange ?? (() => undefined);
    this.#subagent = options.subagent ?? (() => null);
    this.#resume = options.resume;
  }

  /** A factory for `LotsmanChatOptions.backend`: each chat built with it is a hosted session's viewer. */
  get backend(): ChatBackendFactory {
    return (options) => this.host(options).view;
  }

  /** Build and keep a session from a surface's options; the surface's events become its first viewer. */
  host(options: AgentSessionOptions): { slot: number; hosted: HostedSession; view: HostedView } {
    const slot = this.#next++;
    const { events, ...rest } = options;
    const hosted: HostedSession = new HostedSession(
      (fanOut) =>
        this.#build({
          ...rest,
          subagents: (child) => this.#pageOf(child, hosted),
          events: {
            ...fanOut,
            onPermission: (question) => this.#ask(hosted, fanOut.onPermission!(question), question),
            onSnapshot: (snapshot) => {
              fanOut.onSnapshot(snapshot);
              // A turn that began and ended between two looks starts the time again.
              if (works(hosted)) this.#quiet.delete(hosted);
              this.#onChange();
            },
          },
        }),
      rest.mcpServers,
      () => this.#quiet.delete(hosted),
    );
    this.#slots.set(slot, hosted);
    const view = hosted.attach(events);
    return { slot, hosted, view };
  }

  /**
   * The hosted session `id` for someone who opens it: the live one, or a subagent's that has ended, which
   * needs no agent to be read. `undefined`: it takes an agent, and that is the caller's to start.
   */
  join(id: string): HostedSession | undefined {
    const live = this.find(id);
    if (live) return live;
    const stored = this.#subagent(id);
    if (!stored) return undefined;
    const hosted = this.#addChild(stored.session);
    // After the caller is its viewer and has drawn the record it read before.
    if (stored.late.length > 0) queueMicrotask(() => (hosted.controller as ChildChat).entries(stored.late));
    return hosted;
  }

  /** The page of a subagent that starts, or runs again while someone reads it. `null`: the id is another's. */
  #pageOf(child: SubagentSession, owner: HostedSession): ChildChat | null {
    const held = this.find(child.id)?.controller;
    if (held && (!(held instanceof ChildChat) || (held.running && held.owner !== owner))) return null;
    const page = held ?? (this.#addChild(child).controller as ChildChat);
    page.owner = owner;
    if (!held) this.#onChange();
    return page;
  }

  #addChild(child: SubagentSession): HostedSession {
    const slot = this.#next++;
    const hosted: HostedSession = new HostedSession(
      (fanOut) =>
        new ChildChat(
          child,
          {
            ...fanOut,
            onSnapshot: (snapshot) => {
              fanOut.onSnapshot(snapshot);
              this.#dropIdleChild(slot);
              this.#onChange();
            },
          },
          async (text, how) => this.#chatOf(child).promptSubagent(child, text, how),
          (answers, text) => this.#chatOf(child).checkAnswer(answers, text, child.id),
        ),
      undefined,
      () => this.#dropIdleChild(slot),
    );
    this.#slots.set(slot, hosted);
    return hosted;
  }

  /** The chat a subagent belongs to. One that runs nowhere is opened; its agent starts with the message. */
  #chatOf(child: SubagentSession): AgentSession {
    let hosted = this.find(child.parent);
    if (!hosted) {
      const stored = this.#resume?.(child.parent) ?? null;
      if (!stored) throw new Error(`session ${child.parent} is not open`);
      const made = this.host({
        ...stored.options,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      made.view.bind(stored.session);
      made.view.detach();
      hosted = made.hosted;
    }
    const { controller } = hosted;
    if (!(controller instanceof AgentSession))
      throw new Error(`session ${child.parent} takes no message for it`);
    return controller;
  }

  /** Whether writing in `hosted` starts an agent that runs nowhere: a subagent's whose chat is not open. */
  wakes(hosted: HostedSession): boolean {
    const { controller } = hosted;
    return controller instanceof ChildChat && this.find(controller.session.parent) === undefined;
  }

  /** A subagent that does not work and that nobody reads costs nothing: its record is all there is. */
  #dropIdleChild(slot: number): void {
    // Later: whoever ended it or left may be about to join it again, or has just made it.
    queueMicrotask(() => {
      const hosted = this.#slots.get(slot);
      if (hosted && hosted.viewers === 0 && !busy(hosted)) this.#slots.delete(slot);
    });
  }

  /**
   * One question in one chat, and in its subagent's page as well when it is one's. The first answer counts,
   * and both cards go with it (ADR 0051).
   */
  async #ask(
    hosted: HostedSession,
    here: Promise<string | null | undefined>,
    question: PermissionQuestion,
  ): Promise<string | null> {
    const id = question.view.childSession;
    const child = id === undefined ? undefined : this.find(id);
    if (!(child?.controller instanceof ChildChat) || child.controller.owner !== hosted)
      return (await here) ?? null;
    const answer = (await Promise.race([here, child.controller.ask(question)])) ?? null;
    child.controller.settle(question.id, answer);
    child.answer(question.id, answer);
    hosted.answer(question.id, answer);
    return answer;
  }

  /** End one hosted session, bound or not (a chat retired before its first prompt), and forget it. */
  async release(hosted: HostedSession, graceMs?: number): Promise<void> {
    for (const [slot, held] of this.#slots) {
      if (held !== hosted) continue;
      // A subagent's page is not its life: its parent runs it, and the slot goes when it has ended.
      if (hosted.controller instanceof ChildChat) return;
      this.#slots.delete(slot);
      await hosted.end(graceMs);
      this.#onChange();
      return;
    }
  }

  /** Every hosted session, oldest first. */
  get all(): readonly HostedSession[] {
    return [...this.#slots.values()];
  }

  /** The hosted session that holds session `id`, if one does. */
  find(id: string): HostedSession | undefined {
    for (const hosted of this.#slots.values()) {
      if (hosted.controller.snapshot.sessionId === id) return hosted;
    }
    return undefined;
  }

  /** What `id` is doing, or `null` when nothing here holds it. */
  status(id: string): LiveStatus | null {
    const hosted = this.find(id);
    return hosted ? statusOf(hosted) : null;
  }

  /** Whether somebody has session `id` open, or its agent holds a reminder it set itself. */
  isAttended(id: string): boolean {
    const hosted = this.find(id);
    return hosted !== undefined && isAttended(hosted);
  }

  /** Whether an agent of its own runs for session `id`, working or not. */
  runsAgent(id: string): boolean {
    const hosted = this.find(id);
    return hosted !== undefined && runsAgent(hosted);
  }

  /** End the session `id` (cancel, grace, close) and forget it. `false` when nothing here held it. */
  async end(id: string, graceMs?: number): Promise<boolean> {
    for (const [slot, hosted] of this.#slots) {
      if (hosted.controller.snapshot.sessionId !== id) continue;
      if (hosted.controller instanceof ChildChat) return true;
      this.#slots.delete(slot);
      await hosted.end(graceMs);
      this.#onChange();
      return true;
    }
    return false;
  }

  /**
   * End the agents of the sessions that do nothing right now, to give their memory back (ADR 0050). The
   * sessions stay, with their viewers: the next message starts the agent again. Returns how many ended.
   * With `only`, that session's agent alone.
   */
  async restIdle(only?: string): Promise<number> {
    const idle = [...this.#slots.values()].filter(
      (hosted) => canRest(hosted) && (only === undefined || hosted.controller.snapshot.sessionId === only),
    );
    const ended = await Promise.all(
      idle.map(({ controller }) => controller.restartAgent({ keepLimits: true })),
    );
    return ended.filter(Boolean).length;
  }

  /**
   * `restIdle` for the sessions nobody has watched and that did nothing for `after` ms, by the looks of this
   * method: the host calls it every now and then. The hidden chats of ADR 0015, where they run in a host of
   * their own: a chat that goes away only detaches there. One whose agent set itself a reminder stays, for
   * the reminder is in its process. Returns how many ended.
   */
  async restUnwatched(after: number, now: number = Date.now()): Promise<number> {
    const live = new Set(this.#slots.values());
    for (const hosted of this.#quiet.keys()) if (!live.has(hosted)) this.#quiet.delete(hosted);
    const due: HostedSession[] = [];
    for (const hosted of live) {
      if (isAttended(hosted) || !canRest(hosted)) {
        this.#quiet.delete(hosted);
        continue;
      }
      const since = this.#quiet.get(hosted);
      if (since === undefined) this.#quiet.set(hosted, now);
      else if (now - since >= after) due.push(hosted);
    }
    for (const hosted of due) this.#quiet.delete(hosted);
    const ended = await Promise.all(
      due.map(({ controller }) => controller.restartAgent({ keepLimits: true })),
    );
    return ended.filter(Boolean).length;
  }

  /**
   * Start the agent of session `id` again and load the session, for *Restart Agent* in a row's menu (#433).
   * The session and its viewers stay. `none`: no agent of its own runs. `busy`: work would be lost and
   * `stop` was not given, or the chat is being reset.
   */
  async restart(id: string, stop = false): Promise<RestartOutcome> {
    const hosted = this.find(id);
    if (!hosted || !runsAgent(hosted)) return 'none';
    const { controller } = hosted;
    if (!stop && works(hosted)) return 'busy';
    if (!(await controller.restartAgent({ reattach: true, stop }))) return 'busy';
    return controller.agentRunning ? 'restarted' : 'failed';
  }

  /** Which session each running agent belongs to, and whether it could be ended now (ADR 0053). */
  agentSessions(): SessionOfGroup[] {
    return [...this.#slots.values()].flatMap((hosted) => {
      const { agentGroup: group } = hosted.controller as { readonly agentGroup?: string | null };
      return group == null
        ? []
        : [{ group, session: hosted.controller.snapshot.sessionId, idle: canRest(hosted) }];
    });
  }

  /** Whether any hosted session still works or waits for the person: what keeps a host process up. */
  get busy(): boolean {
    return [...this.#slots.values()].some(busy);
  }

  /** End everything: the host process ends. */
  async close(graceMs?: number): Promise<void> {
    const all = [...this.#slots.values()];
    this.#slots.clear();
    await Promise.all(all.map((hosted) => hosted.end(graceMs)));
  }
}

/** Whether an agent process of its own runs. A subagent is its parent's work and has none. */
export function runsAgent(hosted: HostedSession): boolean {
  return !(hosted.controller instanceof ChildChat) && hosted.controller.agentRunning;
}

function isAttended(hosted: HostedSession): boolean {
  const { remindersSet } = hosted.controller as { readonly remindersSet?: boolean };
  return hosted.viewers > 0 || remindersSet === true;
}

/** Its agent runs and does nothing, so ending it loses no work. */
function canRest(hosted: HostedSession): boolean {
  const { controller } = hosted;
  return !works(hosted) && controller.agentRunning && controller.snapshot.attachment.status !== 'attaching';
}

/** Whether it works or waits for the person, so putting it away or deleting it would cost something. */
export function works(hosted: HostedSession): boolean {
  return busy(hosted) || hosted.controller.permissionWaiting;
}

function busy(hosted: HostedSession): boolean {
  const c = hosted.controller;
  const { rewinding, changingAccount, changingFolder } = c.snapshot;
  return (
    c.turnRunning ||
    c.tasksRunning ||
    rewinding === true ||
    changingAccount === true ||
    changingFolder === true ||
    hosted.openCards.length > 0
  );
}

export function statusOf(hosted: HostedSession): LiveStatus {
  const snapshot = hosted.controller.snapshot;
  if (snapshot.attachment.status === 'failed') return 'failed';
  if (hosted.openCards.length > 0 || snapshot.state === 'waiting-for-you') return 'waiting';
  if (snapshot.state === 'thinking' || snapshot.rewinding) return 'running';
  return 'idle';
}
