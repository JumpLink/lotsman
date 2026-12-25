/**
 * What the host wants to tell the person in a conversation, said in a pause (ADR 0061, point 2.1): "Tests is
 * done." The host keeps what is to be told and words it; this only finds the moment.
 *
 * **It never cuts in**: not into the person's words, not into an answer, and not between a question and its
 * answer. A notice said after a question would make the next "ja" one for the notice (`SpokenQuestions.hear`),
 * so it waits until that question is settled or left to the screen.
 *
 * Pure: no `gi://`, no clock, no voice of its own.
 */

import type { SpokenLine } from './read-aloud.ts';

export interface SpokenNoticesOptions {
  /** Everything there is to tell now, as one text, and the host forgets it; `null`: nothing. */
  readonly take: () => string | null;
  /** The person and Lotsman are silent, and no question waits for its answer. */
  readonly quiet: () => boolean;
  /** Say it now. `null`: it could not be said, so it is tried again. */
  readonly say: (text: string) => SpokenLine | null;
}

export class SpokenNotices {
  readonly #opts: SpokenNoticesOptions;
  /** Taken from the host and not said yet. */
  #kept: string | null = null;
  #last: { readonly text: string; readonly line: SpokenLine } | null = null;

  constructor(opts: SpokenNoticesOptions) {
    this.#opts = opts;
  }

  /** Call it whenever `quiet` or what there is to tell may have changed. */
  next(): void {
    if (!this.#opts.quiet()) return;
    // The voice failed on it: said once more, no oftener.
    if (this.#last?.line.failed) this.#kept ??= this.#last.text;
    const again = this.#last?.text === this.#kept;
    this.#last = null;
    const text = this.#kept ?? this.#opts.take();
    if (text === null) return;
    const line = this.#opts.say(text);
    this.#kept = line === null ? text : null;
    if (line !== null && !again) this.#last = { text, line };
  }

  /** The conversation ended: what was not said is old news in the next one. */
  rest(): void {
    this.#kept = null;
    this.#last = null;
  }
}
