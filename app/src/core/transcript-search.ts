/**
 * A search through the messages of this device's sessions (ADR 0055), a few at a time between frames: every
 * transcript is a file of its own, and reading them all at once would stop the window.
 *
 * Nothing is kept of what was read: an index would be a second copy of every conversation. The scheduler is
 * injected, so tests run it without a main loop.
 */

import type { SessionRecord } from '@lotsman/session';

import { messageMatch, searchWords } from './session-archive.ts';

/** A single letter stands in every session: only titles are searched for it. */
const MIN_LETTERS = 2;
/** How long one step may take before the window gets to draw again. */
const STEP_MS = 6;
/** How often results are handed on while the search runs: every time redraws the list. */
const REPORT_MS = 250;

export interface TranscriptSearchPorts {
  readonly load: (id: string) => SessionRecord | undefined;
  /** Run `step` when there is time, again and again while it answers `true`. Returns how to stop that. */
  readonly idle: (step: () => boolean) => () => void;
  /** What was found so far, by session; `done` when every session was read. */
  readonly onFound: (query: string, found: ReadonlyMap<string, string>, done: boolean) => void;
  readonly now?: () => number;
}

export class TranscriptSearch {
  readonly #ports: TranscriptSearchPorts;
  #cancel: (() => void) | null = null;

  constructor(ports: TranscriptSearchPorts) {
    this.#ports = ports;
  }

  /** Look for `query` in `ids`, in that order. An earlier search ends. */
  start(query: string, ids: readonly string[]): void {
    this.stop();
    const words = searchWords(query);
    if (words.join('').length < MIN_LETTERS || ids.length === 0) return;
    const now = this.#ports.now ?? Date.now;
    const found = new Map<string, string>();
    let next = 0;
    let told = 0;
    let last = now();
    this.#cancel = this.#ports.idle(() => {
      const begin = now();
      do {
        const id = ids[next++]!;
        const text = this.#matchIn(id, words);
        if (text !== null) found.set(id, text);
      } while (next < ids.length && now() - begin < STEP_MS);
      const done = next >= ids.length;
      if (done) this.#cancel = null;
      if (done || (found.size > told && now() - last >= REPORT_MS)) {
        told = found.size;
        last = now();
        this.#ports.onFound(query, new Map(found), done);
      }
      return !done;
    });
  }

  stop(): void {
    this.#cancel?.();
    this.#cancel = null;
  }

  #matchIn(id: string, words: readonly string[]): string | null {
    try {
      const record = this.#ports.load(id);
      return record ? messageMatch(record, words) : null;
    } catch {
      // One that cannot be read is not a result; opening it says why.
      return null;
    }
  }
}
