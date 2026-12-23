/**
 * The session host's map of live sessions (plan session-host 3.3).
 *
 * Every live session is a `HostedSession`, keyed by a slot number from the moment it is built (a new
 * chat has no session id until its first prompt) and found by its session id once it has one. A surface
 * that builds a chat asks the service for a backend (`backend`, a `ChatBackendFactory`); the service
 * builds the controller from the surface's options, keeps it, and hands back the surface's view. So a
 * chat widget that goes away (retired, window closed) detaches and the session keeps running; `end`
 * stops it.
 *
 * No `gi://`, no timers: the host process decides when to look (`retireIdle`).
 */

import { AgentSession, type AgentSessionOptions } from '../agent-session.ts';
import type { SessionOfGroup } from '../memory/look.ts';
import type { ChatBackend, ChatBackendFactory } from './chat-backend.ts';
import { HostedSession, type HostedView } from './hosted-session.ts';

/** What a session tool, a device or a window reads of a live session. */
export type LiveStatus = 'idle' | 'running' | 'waiting' | 'failed';

export interface SessionServiceOptions {
  /** Build the controller. Default: `new AgentSession(options)`; a test passes a fixture-backed one. */
  readonly build?: (options: AgentSessionOptions) => AgentSession | ChatBackend;
  /** A hosted session changed in a way a list shows (status, id, viewers). */
  readonly onChange?: () => void;
}

export class SessionService {
  readonly #build: (options: AgentSessionOptions) => AgentSession | ChatBackend;
  readonly #onChange: () => void;
  readonly #slots = new Map<number, HostedSession>();
  #next = 1;

  constructor(options: SessionServiceOptions = {}) {
    this.#build = options.build ?? ((o) => new AgentSession(o));
    this.#onChange = options.onChange ?? (() => undefined);
  }

  /** A factory for `LotsmanChatOptions.backend`: each chat built with it is a hosted session's viewer. */
  get backend(): ChatBackendFactory {
    return (options) => this.host(options).view;
  }

  /** Build and keep a session from a surface's options; the surface's events become its first viewer. */
  host(options: AgentSessionOptions): { slot: number; hosted: HostedSession; view: HostedView } {
    const slot = this.#next++;
    const { events, ...rest } = options;
    const hosted = new HostedSession(
      (fanOut) =>
        this.#build({
          ...rest,
          events: {
            ...fanOut,
            onSnapshot: (snapshot) => {
              fanOut.onSnapshot(snapshot);
              this.#onChange();
            },
          },
        }),
      rest.mcpServers,
    );
    this.#slots.set(slot, hosted);
    const view = hosted.attach(events);
    return { slot, hosted, view };
  }

  /** End one hosted session, bound or not (a chat retired before its first prompt), and forget it. */
  async release(hosted: HostedSession, graceMs?: number): Promise<void> {
    for (const [slot, held] of this.#slots) {
      if (held !== hosted) continue;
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

  /** End the session `id` (cancel, grace, close) and forget it. `false` when nothing here held it. */
  async end(id: string, graceMs?: number): Promise<boolean> {
    for (const [slot, hosted] of this.#slots) {
      if (hosted.controller.snapshot.sessionId !== id) continue;
      this.#slots.delete(slot);
      await hosted.end(graceMs);
      this.#onChange();
      return true;
    }
    return false;
  }

  /**
   * End every hosted session nobody watches and nothing keeps busy: no viewer, no turn, no open card,
   * no background task. Returns how many ended. The host calls it when a viewer leaves.
   */
  async retireIdle(): Promise<number> {
    const idle = [...this.#slots].filter(([, hosted]) => hosted.viewers === 0 && !busy(hosted));
    for (const [slot] of idle) this.#slots.delete(slot);
    await Promise.all(idle.map(([, hosted]) => hosted.end()));
    if (idle.length) this.#onChange();
    return idle.length;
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

/** Its agent runs and does nothing, so ending it loses no work. */
function canRest(hosted: HostedSession): boolean {
  const { controller } = hosted;
  return (
    !busy(hosted) &&
    controller.agentRunning &&
    !controller.permissionWaiting &&
    controller.snapshot.attachment.status !== 'attaching'
  );
}

function busy(hosted: HostedSession): boolean {
  const c = hosted.controller;
  return c.turnRunning || c.tasksRunning || c.snapshot.rewinding === true || hosted.openCards.length > 0;
}

export function statusOf(hosted: HostedSession): LiveStatus {
  const snapshot = hosted.controller.snapshot;
  if (snapshot.attachment.status === 'failed') return 'failed';
  if (hosted.openCards.length > 0 || snapshot.state === 'waiting-for-you') return 'waiting';
  if (snapshot.state === 'thinking' || snapshot.rewinding) return 'running';
  return 'idle';
}
