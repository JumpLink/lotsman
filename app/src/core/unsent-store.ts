/**
 * What a person typed or queued and has not sent, per session, so a restart or a crash does not lose it.
 * The window rewrites it as it changes and reads it once at start; the words come back into the entry and
 * are never sent by themselves. Text only: pictures are not written anywhere (ADR 0028).
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { withoutMessages } from './continuation-text.ts';
import { writePrivateFile } from './private-file.ts';

/** Where the words of a chat that has no session yet are kept; no agent's session id has this shape. */
export const NEW_CHAT = ':new';

export function unsentFile(stateDir: string): string {
  return join(stateDir, 'unsent.json');
}

/** Session id to text; empty when the file is missing or damaged. */
function readUnsent(stateDir: string): Map<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(unsentFile(stateDir), 'utf8'));
    if (typeof value !== 'object' || value === null) return new Map();
    return new Map(
      Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return new Map();
  }
}

/** What the drafts read of a live chat: `LotsmanChat` satisfies it. */
export interface UnsentChat {
  readonly openSessionId: string | null;
  /** What waits in its queue and its entry, `''` for nothing. */
  readonly unsent: string;
}

/**
 * The window's drafts: the words of each conversation without a chat right now, because the chat was retired
 * or because this copy has not opened it since the last one ended. **Read in the constructor**, so they are
 * there before the first conversation opens. Without a directory nothing is read or written.
 */
export class UnsentDrafts {
  readonly #stateDir: string | undefined;
  readonly #kept: Map<string, string>;
  #written: string;

  constructor(stateDir?: string) {
    this.#stateDir = stateDir;
    this.#kept = stateDir === undefined ? new Map() : readUnsent(stateDir);
    this.#written = JSON.stringify([...this.#kept]);
  }

  get size(): number {
    return this.#kept.size;
  }

  keep(sessionId: string, text: string): void {
    if (text.trim() !== '') this.#kept.set(sessionId, text);
  }

  /** The words of `sessionId`, `''` for none; the chat that takes them holds them from now on. */
  take(sessionId: string): string {
    const text = this.#kept.get(sessionId) ?? '';
    this.#kept.delete(sessionId);
    return text;
  }

  /** Deleted sessions (ADR 0055): their words go too, with the next `save`. */
  forget(ids: ReadonlySet<string>): void {
    for (const id of ids) this.#kept.delete(id);
  }

  /** Take what is delivered as other sessions' messages out of the kept words (ADR 0045). */
  without(sessionId: string, messages: string): void {
    const text = this.#kept.get(sessionId);
    if (text === undefined) return;
    this.#kept.delete(sessionId);
    this.keep(sessionId, withoutMessages(text, messages));
  }

  /** Write the kept words and what each chat holds now; nothing when that is what the file says already. */
  save(chats: readonly UnsentChat[]): void {
    if (this.#stateDir === undefined) return;
    const all = new Map(this.#kept);
    for (const { openSessionId, unsent } of chats) {
      if (unsent.trim() === '') continue;
      if (openSessionId !== null) all.set(openSessionId, unsent);
      else all.set(NEW_CHAT, [all.get(NEW_CHAT) ?? '', unsent].filter((part) => part !== '').join('\n\n'));
    }
    const next = JSON.stringify([...all]);
    if (next === this.#written) return;
    const file = unsentFile(this.#stateDir);
    if (all.size === 0) rmSync(file, { force: true });
    else writePrivateFile(file, `${JSON.stringify(Object.fromEntries(all))}\n`, 'unsent');
    this.#written = next;
  }
}
