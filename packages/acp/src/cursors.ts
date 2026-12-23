/**
 * Session cursors and the rewind they name (ADR 0044): a position before one user message, which the
 * agent announces and a rewind takes.
 *
 * Neither the updates (`cursor_update`, `session_rewound`) nor the methods are in the v1 schema, so they
 * live here and not in `types.ts`/`methods.ts`, which mirror it exactly (`scripts/check-schema.mjs`). The
 * updates carry their fields at the top level, so reading them reads no `_meta` (guardrail 4).
 *
 * **The capability is on the cursor, not in `initialize`.** Measured on `claude-agent-acp` 0.117.1 and
 * 0.119.2: `initialize` lists no `rewind`, and each cursor says for itself whether a rewind can act there
 * (`capabilities.rewind`). One before a compaction does not.
 */

import type { SessionId } from './types.ts';

/** The rewind methods, both extensions of v1. */
export const REWIND_METHODS = {
  /** The session rewind RFD: stops this session's own work first, then rewinds. */
  standard: 'session/rewind',
  /** AIR's, all that adapters before 0.118 have: refuses while the session works. */
  air: '_session/rewind',
} as const;

/** What a rewind came to. A refusal left the conversation as it was. */
export type RewindOutcome =
  | { readonly rewound: true }
  /** `busy` or `backgroundWork` from AIR's method; any other word is the agent's own. */
  | { readonly rewound: false; readonly reason: string };

export interface CursorUpdate {
  readonly sessionId: SessionId;
  readonly cursorId: string;
  /** The agent accepts a rewind to this cursor. */
  readonly rewindable: boolean;
  /**
   * The user message the cursor lies before, when the agent named it (a replay). `null` for the cursor of
   * a prompt this client just sent: the agent places that one after the entity before it.
   */
  readonly messageId: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function updateOf(params: unknown): { sessionId: string; update: Record<string, unknown> } | null {
  const outer = record(params);
  const update = record(outer?.['update']);
  const sessionId = outer?.['sessionId'];
  return update !== null && typeof sessionId === 'string' ? { sessionId, update } : null;
}

/** A wire `session/update` params object as a cursor, or `null` for anything else. Never an error. */
export function narrowCursorUpdate(params: unknown): CursorUpdate | null {
  const found = updateOf(params);
  if (found === null || found.update['sessionUpdate'] !== 'cursor_update') return null;
  const cursorId = found.update['cursorId'];
  if (typeof cursorId !== 'string' || cursorId === '') return null;
  const rewind = record(found.update['capabilities'])?.['rewind'];
  const anchor = record(found.update['anchor']);
  const named = anchor?.['type'] === 'user_message' && anchor['position'] === 'before';
  const messageId = anchor?.['messageId'];
  return {
    sessionId: found.sessionId,
    cursorId,
    rewindable: rewind !== undefined && rewind !== null,
    messageId: named && typeof messageId === 'string' ? messageId : null,
  };
}

/** One user message of the session as the agent knows it, in order. */
export interface UserMessage {
  /** The text as sent or replayed, with whatever context went in front of the person's words. */
  readonly text: string;
  /** The cursor before it, once announced. The first message of a conversation never gets one. */
  readonly cursorId: string | null;
  readonly rewindable: boolean;
}

interface Tracked {
  text: string;
  messageId: string | null;
  cursorId: string | null;
  rewindable: boolean;
}

/**
 * The user messages of each session on this connection with their cursors, from what was sent and what a
 * `session/load` replayed. The agent is the authority: nothing here is stored, a load rebuilds it.
 */
export class SessionCursors {
  readonly #sessions = new Map<SessionId, Tracked[]>();

  #of(sessionId: SessionId): Tracked[] {
    let list = this.#sessions.get(sessionId);
    if (!list) this.#sessions.set(sessionId, (list = []));
    return list;
  }

  /** The agent is about to announce the session anew (a load), or no longer holds it. */
  forget(sessionId: SessionId): void {
    this.#sessions.delete(sessionId);
  }

  /** A prompt went out; its cursor follows once the agent took it in. */
  sent(sessionId: SessionId, text: string): void {
    this.#of(sessionId).push({ text, messageId: null, cursorId: null, rewindable: false });
  }

  /** Take one wire `session/update`; anything that is no cursor, rewind or user message changes nothing. */
  take(params: unknown): void {
    const cursor = narrowCursorUpdate(params);
    if (cursor !== null) return this.#cursor(cursor);
    const found = updateOf(params);
    if (found === null) return;
    const { sessionId, update } = found;
    if (update['sessionUpdate'] === 'session_rewound' && typeof update['cursorId'] === 'string') {
      this.rewound(sessionId, update['cursorId']);
    } else if (update['sessionUpdate'] === 'user_message_chunk') {
      const messageId = update['messageId'];
      // Without an id it cannot be told from the echo of a prompt this client sent.
      if (typeof messageId !== 'string') return;
      const content = record(update['content']);
      const text = typeof content?.['text'] === 'string' ? content['text'] : '';
      const message = this.#message(sessionId, messageId);
      message.text += text;
    }
  }

  #message(sessionId: SessionId, messageId: string): Tracked {
    const list = this.#of(sessionId);
    const known = list.find((message) => message.messageId === messageId);
    if (known) return known;
    const added: Tracked = { text: '', messageId, cursorId: null, rewindable: false };
    list.push(added);
    return added;
  }

  #cursor(cursor: CursorUpdate): void {
    const list = this.#of(cursor.sessionId);
    const known = list.find((message) => message.cursorId === cursor.cursorId);
    if (known) {
      known.rewindable = cursor.rewindable;
      return;
    }
    if (cursor.messageId !== null) {
      const message = this.#message(cursor.sessionId, cursor.messageId);
      message.cursorId = cursor.cursorId;
      message.rewindable = cursor.rewindable;
      return;
    }
    // The end of the conversation has a cursor too, for a fork: no message, no rewind.
    if (!cursor.rewindable) return;
    // The prompt sent last. An earlier one still without a cursor is one the agent gives none (the first,
    // a slash command); one it took in late would have got its own before this prompt was sent.
    const last = list[list.length - 1];
    if (last === undefined || last.cursorId !== null || last.messageId !== null) return;
    last.cursorId = cursor.cursorId;
    last.rewindable = true;
  }

  /** The session was rewound to `cursorId`: its message and every later one are gone. */
  rewound(sessionId: SessionId, cursorId: string): void {
    const list = this.#sessions.get(sessionId);
    const at = list?.findIndex((message) => message.cursorId === cursorId) ?? -1;
    if (list && at >= 0) list.splice(at);
  }

  messages(sessionId: SessionId): readonly UserMessage[] {
    return (this.#sessions.get(sessionId) ?? []).map(({ text, cursorId, rewindable }) => ({
      text,
      cursorId,
      rewindable,
    }));
  }

  canRewind(sessionId: SessionId, cursorId: string): boolean {
    return this.messages(sessionId).some((message) => message.cursorId === cursorId && message.rewindable);
  }
}
