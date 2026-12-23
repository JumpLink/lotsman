/**
 * One live session in the session host, and every surface that watches it (plan session-host 3.2).
 *
 * The host builds the controller once, with its own events; each viewer (a window chat, later a proxy for
 * another process or device) `attach`es and gets a `ChatBackend` of its own. Commands go straight to the
 * controller; events fan out to every viewer. What a viewer joining late needs to draw the same chat
 * (snapshot, config row, permission mode, MCP toggles, tasks, usage, commands, the conversation and the
 * cards still open) is kept and replayed on `attach`. Transcript lines are not replayed: they are in the
 * store, and a viewer reads them when it opens the record.
 *
 * **A permission card is answered once (guardrail 2).** Every viewer shows it; the first viewer that
 * answers decides, the others hear `onPermissionSettled` and take their card down. A viewer that detaches
 * takes nothing with it: its cards stop counting, the question waits for another viewer, and there is no
 * timeout. Only the host ending answers it, `cancelled`, through the controller's own close path.
 *
 * **A viewer's `shutdown` is a detach.** Closing a window must not end the session; the host ends it with
 * `end()`.
 *
 * No `gi://`.
 */

import type {
  AgentSession,
  AgentSessionEvents,
  AgentSessionOptions,
  AgentSnapshot,
} from '../agent-session.ts';
import type { PermissionQuestion } from '../permission.ts';
import type { ChatBackend } from './chat-backend.ts';

/** What a viewer hears: the controller's events, `onPermissionSettled` included. */
export type ViewerEvents = AgentSessionEvents;

/** A viewer's handle: the controller as a `ChatBackend`, plus `detach`. */
export interface HostedView extends ChatBackend {
  detach(): void;
}

type Cached = {
  snapshot?: AgentSnapshot;
  config?: Parameters<NonNullable<AgentSessionEvents['onConfig']>>[0];
  mode?: Parameters<NonNullable<AgentSessionEvents['onPermissionMode']>>[0];
  mcp?: Parameters<NonNullable<AgentSessionEvents['onMcpToggles']>>[0];
  tasks?: Parameters<NonNullable<AgentSessionEvents['onTasks']>>[0];
  usage?: Parameters<NonNullable<AgentSessionEvents['onUsage']>>[0];
  commands?: Parameters<NonNullable<AgentSessionEvents['onCommands']>>[0];
  conversation?: Parameters<NonNullable<AgentSessionEvents['onConversation']>>;
};

interface OpenCard {
  readonly question: PermissionQuestion;
  readonly answer: (optionId: string | null) => void;
}

export class HostedSession {
  readonly #controller: ChatBackend;
  readonly #viewers = new Set<ViewerEvents>();
  readonly #cache: Cached = {};
  readonly #cards = new Map<string, OpenCard>();
  readonly #onDetach: () => void;
  #closer: (() => void) | null = null;
  #ended = false;

  /**
   * The MCP servers its agent was started with, as given. Read only by the host's `vouch` (a window
   * that restarted learns which session proves a token); never sent over a link.
   */
  readonly mcpServers: AgentSessionOptions['mcpServers'];

  /** `create` builds the controller with the events it is given (`new AgentSession({ ...options, events })`). */
  constructor(
    create: (events: AgentSessionEvents) => AgentSession | ChatBackend,
    mcpServers?: AgentSessionOptions['mcpServers'],
    /** A viewer left. */
    onDetach: () => void = () => undefined,
  ) {
    this.#onDetach = onDetach;
    this.#controller = create(this.#events());
    this.mcpServers = mcpServers;
  }

  /** The controller itself, for the host's own calls (desk, device). */
  get controller(): ChatBackend {
    return this.#controller;
  }

  get viewers(): number {
    return this.#viewers.size;
  }

  /** Ids of the permission questions nobody has answered yet. */
  get openCards(): readonly string[] {
    return [...this.#cards.keys()];
  }

  /** What its agent runs in the background, by the name the chat shows. */
  get runningTasks(): readonly string[] {
    return (this.#cache.tasks?.running ?? []).map((task) => task.title);
  }

  /** The permission question still open with this id, or `null`. */
  card(questionId: string): PermissionQuestion | null {
    return this.#cards.get(questionId)?.question ?? null;
  }

  /**
   * Answer an open card from a host call (a device, ADR 0030), as a viewer's card would. `false` when it
   * is no longer open: the first answer won elsewhere. Who may answer is the caller's check
   * (`host-calls.ts`), not this one's.
   */
  answer(questionId: string, optionId: string | null): boolean {
    const card = this.#cards.get(questionId);
    if (!card) return false;
    card.answer(optionId);
    return true;
  }

  attach(events: ViewerEvents): HostedView {
    if (this.#ended) throw new Error('the session has ended');
    this.#viewers.add(events);
    // **After the caller has its view, not inside `attach`.** A chat widget attaches from its own
    // constructor, before its composer and transcript exist; a replay there would draw into nothing.
    // The cache is read when the replay runs, so it is the latest state, not the state at attach.
    queueMicrotask(() => {
      if (!this.#viewers.has(events)) return;
      const c = this.#cache;
      if (c.snapshot) events.onSnapshot(c.snapshot);
      if (c.config) events.onConfig?.(c.config);
      if (c.mode !== undefined) events.onPermissionMode?.(c.mode, false);
      if (c.mcp) events.onMcpToggles?.(c.mcp);
      if (c.tasks) events.onTasks?.(c.tasks);
      if (c.usage) events.onUsage?.(c.usage);
      if (c.commands) events.onCommands?.(c.commands);
      if (c.conversation) events.onConversation?.(...c.conversation);
      for (const card of this.#cards.values()) this.#show(events, card);
    });
    return this.#view(events);
  }

  /** End the session: cancel what runs and shut the agent down. Every open card ends `cancelled`. */
  async end(graceMs?: number): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    this.#viewers.clear();
    await this.#controller.shutdown(graceMs);
    this.#closer?.();
    for (const card of [...this.#cards.values()]) card.answer(null);
  }

  #view(events: ViewerEvents): HostedView {
    const controller = this.#controller;
    const viewers = this.#viewers;
    const detach = (): void => {
      if (viewers.delete(events)) this.#onDetach();
    };
    // A viewer that opens the session the controller already holds re-binds nothing: a `bind` would
    // expire the session's confirmations and re-emit under a running turn another viewer started.
    const bind = (session: Parameters<ChatBackend['bind']>[0]): void => {
      if (session !== null && session.id === controller.snapshot.sessionId) return;
      controller.bind(session);
    };
    return new Proxy(controller as HostedView, {
      get(target, key) {
        if (key === 'detach') return detach;
        if (key === 'shutdown') return async () => detach();
        if (key === 'bind') return bind;
        // A viewer that has left decides nothing: its close path must not settle a card another viewer shows.
        if (key === 'dismissPermission' && !viewers.has(events)) return () => undefined;
        // A window closing is this viewer leaving, not an answer: the card waits for another viewer.
        if (key === 'dismissPermission')
          return (reason: Parameters<ChatBackend['dismissPermission']>[0]) => {
            if (reason !== 'window-closed') controller.dismissPermission(reason);
          };
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  #each(call: (viewer: ViewerEvents) => void): void {
    for (const viewer of [...this.#viewers]) {
      try {
        call(viewer);
      } catch {
        // One viewer's throw must not keep the others from hearing it.
      }
    }
  }

  #show(viewer: ViewerEvents, card: OpenCard): void {
    const asked = viewer.onPermission?.(card.question);
    if (!asked) return;
    void asked.then(
      (optionId) => {
        if (this.#viewers.has(viewer)) card.answer(optionId ?? null);
      },
      () => undefined,
    );
  }

  #events(): AgentSessionEvents {
    const c = this.#cache;
    return {
      onSnapshot: (snapshot) => {
        c.snapshot = snapshot;
        this.#each((v) => v.onSnapshot(snapshot));
      },
      onEntries: (entries) => this.#each((v) => v.onEntries(entries)),
      onNotice: (message) => this.#each((v) => v.onNotice?.(message)),
      onImagesRefused: (text, images) => this.#each((v) => v.onImagesRefused?.(text, images)),
      onNotStarted: (text, images) => this.#each((v) => v.onNotStarted?.(text, images)),
      onCloser: (close) => {
        this.#closer = close;
      },
      onConfig: (view) => {
        c.config = view;
        this.#each((v) => v.onConfig?.(view));
      },
      onPermissionMode: (mode, chosen) => {
        c.mode = mode;
        this.#each((v) => v.onPermissionMode?.(mode, chosen));
      },
      onMcpToggles: (view) => {
        c.mcp = view;
        this.#each((v) => v.onMcpToggles?.(view));
      },
      onTasks: (view) => {
        c.tasks = view;
        this.#each((v) => v.onTasks?.(view));
      },
      onUsage: (view) => {
        c.usage = view;
        this.#each((v) => v.onUsage?.(view));
      },
      onCommands: (commands) => {
        c.commands = commands;
        this.#each((v) => v.onCommands?.(commands));
      },
      onConversation: (record, current) => {
        c.conversation = [record, current];
        this.#each((v) => v.onConversation?.(record, current));
      },
      onRewound: (sessionId, result) => this.#each((v) => v.onRewound?.(sessionId, result)),
      onFolder: (sessionId, cwd) => this.#each((v) => v.onFolder?.(sessionId, cwd)),
      onAccount: (sessionId, account) => this.#each((v) => v.onAccount?.(sessionId, account)),
      onPermission: (question) =>
        new Promise<string | null>((resolve) => {
          const card: OpenCard = {
            question,
            answer: (optionId) => {
              if (this.#cards.get(question.id) !== card) return;
              this.#cards.delete(question.id);
              resolve(optionId);
              this.#each((v) => v.onPermissionSettled?.(question.id, optionId));
            },
          };
          this.#cards.set(question.id, card);
          for (const viewer of [...this.#viewers]) this.#show(viewer, card);
        }),
      onHostConfirm: async (question) => {
        for (const viewer of this.#viewers) {
          if (viewer.onHostConfirm) return viewer.onHostConfirm(question);
        }
        return false;
      },
    };
  }
}
