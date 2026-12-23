/**
 * The window's conversations that are alive at once, and the rules for keeping or retiring them
 * (ADR 0015).
 *
 * **Pure, and generic over the chat.** The window keeps one `LotsmanChat` per conversation it has
 * shown, so switching never cancels a turn; this file decides which of them may go, which one a New
 * chat reuses, and what the sidebar says about each. It reads a chat only through `ChatFacts`, so the
 * rules run under `@gjsify/unit` on Node and GJS without a widget.
 *
 * **Retiring is the memory rule, not a tidy-up.** Every live chat may hold an agent process of
 * several hundred MB, and the phone this runs on has about 3 GB free. A hidden chat with nothing
 * running, nothing asked and nothing queued is shut down; the visible one never is.
 */

/** What the pool needs to know about one chat, read fresh each time. */
export interface ChatFacts {
  /** The conversation it shows, or `null` for a new chat that has no session yet. */
  readonly sessionId: string | null;
  /** A turn is running. */
  readonly running: boolean;
  /** A permission, question or confirmation waits for the person. */
  readonly waiting: boolean;
  /** Messages queued behind the running turn. */
  readonly queued: number;
  /** Unsent text in the entry. */
  readonly draft: boolean;
  /** A new chat is waiting for its first prompt. `false` for a chat never opened at all. */
  readonly started: boolean;
  /** A failure the chat held back while hidden; it is shown when the chat is shown. */
  readonly unseenFailure: boolean;
  /** Its last turn brought no answer (`endsInFailure`). Only a mark: what keeps a chat is `unseenFailure`. */
  readonly failed?: boolean;
  /**
   * Background jobs or subagents still run (ADR 0016). A background subagent outlives its turn and may
   * still ask the person; retiring the chat would end its agent and the work with it.
   */
  readonly tasks: boolean;
  /**
   * Built for one conversation only: the main session's chat (ADR 0021), which carries its role and its
   * token. Never reused for New chat or for opening another conversation. Absent: false.
   */
  readonly reserved?: boolean;
  /**
   * An agent started this chat through `lotsman_session_start` and its session is still on the way
   * (ADR 0023): no session id, no turn, no draft yet, and yet it is not free. A start that failed is
   * not pending: the window settles it, and the chat falls back to the usual rules. Retiring or reusing it
   * answered the agent "did not start" while the agent ran on in `listen` as a session without its
   * parent. Absent: false.
   */
  readonly startPending?: boolean;
}

/**
 * The sidebar's mark for one conversation. `waiting` wins: a question is what needs the person.
 * `background`: no turn, but a script or watcher holds the agent, and with it the memory.
 */
export type RowActivity = 'running' | 'waiting' | 'failed' | 'background';

export function rowActivity(facts: ChatFacts): RowActivity | null {
  if (facts.waiting) return 'waiting';
  if (facts.running) return 'running';
  if (facts.failed) return 'failed';
  return facts.tasks ? 'background' : null;
}

/**
 * Whether the row offers to end the agent: background work keeps it alive and no turn is under way. A
 * watcher can run for ever, and without this only quitting would end it.
 */
export function endable(facts: ChatFacts): boolean {
  return facts.tasks && facts.sessionId !== null && !facts.running && !facts.waiting && facts.queued === 0;
}

/**
 * Whether a hidden chat may be shut down.
 *
 * A conversation's unsent text does not keep it alive — the window keeps the draft and puts it back
 * on the next open. A new chat's draft does, because it has no session to put it back into. A chat
 * never opened at all stays: it owns no process, and the window would only build it again.
 */
export function retires(facts: ChatFacts, visible: boolean): boolean {
  if (
    visible ||
    facts.startPending ||
    facts.running ||
    facts.waiting ||
    facts.tasks ||
    facts.queued > 0 ||
    facts.unseenFailure
  )
    return false;
  if (facts.sessionId !== null) return true;
  return facts.started && !facts.draft;
}

export class ChatPool<T> {
  readonly #facts: (chat: T) => ChatFacts;
  readonly #chats: T[] = [];
  #visible: T | null = null;

  constructor(facts: (chat: T) => ChatFacts) {
    this.#facts = facts;
  }

  get visible(): T | null {
    return this.#visible;
  }

  get all(): readonly T[] {
    return this.#chats;
  }

  add(chat: T): void {
    if (!this.#chats.includes(chat)) this.#chats.push(chat);
  }

  /** Make `chat` the visible one (adding it if new). */
  show(chat: T): void {
    this.add(chat);
    this.#visible = chat;
  }

  /** Nothing in the pool is on screen: the window shows a page of its own. */
  hide(): void {
    this.#visible = null;
  }

  remove(chat: T): void {
    const index = this.#chats.indexOf(chat);
    if (index >= 0) this.#chats.splice(index, 1);
    if (this.#visible === chat) this.#visible = null;
  }

  /** The chat showing this conversation, if one is alive. */
  find(sessionId: string): T | undefined {
    return this.#chats.find((chat) => this.#facts(chat).sessionId === sessionId);
  }

  /**
   * The chat a New chat goes to: one without a session and without a turn, the visible one first —
   * so New chat twice is one chat, and a new chat's draft is found again rather than doubled.
   */
  forNewChat(): T | undefined {
    const free = (chat: T) => {
      const facts = this.#facts(chat);
      return (
        facts.sessionId === null &&
        !facts.reserved &&
        !facts.startPending &&
        !facts.running &&
        !facts.waiting &&
        facts.queued === 0
      );
    };
    if (this.#visible !== null && free(this.#visible)) return this.#visible;
    return this.#chats.find(free);
  }

  /** A chat that was never opened and has nothing in it: the one opening a conversation may reuse. */
  blank(): T | undefined {
    return this.#chats.find((chat) => {
      const facts = this.#facts(chat);
      return (
        facts.sessionId === null &&
        !facts.reserved &&
        !facts.startPending &&
        !facts.started &&
        !facts.draft &&
        !facts.running &&
        !facts.waiting &&
        facts.queued === 0
      );
    });
  }

  /** A hidden chat that waits for the person, for the in-content banner on a collapsed window. */
  waitingHidden(): T | undefined {
    return this.#chats.find((chat) => chat !== this.#visible && this.#facts(chat).waiting);
  }

  /**
   * The chat self-control speaks to (ADR 0014, 0015): the one running a turn when exactly one does —
   * that is the conversation an agent restarting Lotsman is talking through — else the visible one.
   */
  selfControlChat(): T | null {
    const running = this.#chats.filter((chat) => this.#facts(chat).running);
    return running.length === 1 ? (running[0] ?? null) : this.#visible;
  }

  /** The hidden chats that may be shut down now. */
  retirable(): T[] {
    return this.#chats.filter((chat) => retires(this.#facts(chat), chat === this.#visible));
  }

  /** The sidebar's marks, by session id; conversations without one are absent. */
  activity(): Map<string, RowActivity> {
    const marks = new Map<string, RowActivity>();
    for (const chat of this.#chats) {
      const facts = this.#facts(chat);
      const mark = rowActivity(facts);
      if (facts.sessionId !== null && mark !== null) marks.set(facts.sessionId, mark);
    }
    return marks;
  }

  /** The conversations whose row offers to end the agent; see `endable`. */
  endable(): Set<string> {
    return new Set(
      this.#chats
        .map((chat) => this.#facts(chat))
        .filter(endable)
        .flatMap(({ sessionId }) => sessionId ?? []),
    );
  }

  /**
   * The one turn the interrupted-turn marker names: the visible chat's if it runs one, else the first
   * running turn. ADR 0015 says why only one.
   */
  turnSessionId(turnOf: (chat: T) => string | null): string | null {
    const shown = this.#visible === null ? null : turnOf(this.#visible);
    if (shown !== null) return shown;
    for (const chat of this.#chats) {
      const id = turnOf(chat);
      if (id !== null) return id;
    }
    return null;
  }
}
