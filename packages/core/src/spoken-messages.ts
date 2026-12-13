/**
 * A dictation on its way to the agent: its place in the send queue, from the release of the button
 * to the moment it is sent (ADR 0010, point 9).
 *
 * **On release the dictation takes its place at once**, before it has any words: the wait for the
 * decode is then a message on its way, not a pause in which nothing seems to happen (owner report,
 * 2026-12-10). When the words arrive the message is held for a grace period — recognition garbles
 * names and loanwords, and a wrong prompt to a coding agent costs more than a few seconds — and is
 * then released into the queue, which sends it like any typed message. A tap takes it into the
 * entry instead; the remove button discards it, decode included.
 *
 * There is one queue. This class owns no messages, only which of the queue's places are spoken ones
 * and when their grace ends.
 */

import type { PromptImage } from './prompt-images.ts';
import type { TurnState } from './composer-state.ts';
import type { PushToTalkState } from './push-to-talk.ts';
import type { SendQueue } from './send-queue.ts';

/** How long a dictation waits before it is sent: time to read one sentence and tap it. */
export const DICTATION_GRACE_MS = 4000;

export interface SpokenMessagesOptions {
  readonly queue: SendQueue;
  /** The agent's turn state, asked at the moment something may be sent. */
  readonly turn: () => TurnState;
  /**
   * The text goes into the entry: an edit, or a dictation with auto-send off. `images` are the ones
   * a message taken back out of the queue carried; `dictated` says the words are a recogniser's.
   */
  readonly insert: (text: string, images: readonly PromptImage[] | undefined, dictated: boolean) => void;
  /**
   * The entry holds text: the dictation is part of what is being written there (the hold key in
   * mid-sentence), so it is inserted, never sent on its own.
   */
  readonly composing?: () => boolean;
  /** Stops a decode that is running; push to talk answers with `cancelled`. */
  readonly cancelDictation: () => void;
  /** A decode ended with no words. */
  readonly onNothingHeard?: () => void;
  /** `false`: dictations go into the entry for review, as before point 9. Default `true`. */
  readonly autoSend?: boolean;
  readonly graceMs?: number;
  /** A monotonic clock in milliseconds; the deadlines in `graceEnds` are on it. */
  readonly now: () => number;
}

export class SpokenMessages {
  readonly #opts: SpokenMessagesOptions;
  readonly #graceMs: number;
  /** The queue place of the dictation that is being decoded right now. */
  #decoding: number | null = null;
  /** The decoding dictation the person asked to send now: its words are not held for a grace period. */
  #hurried: number | null = null;
  readonly #timers = new Map<number, ReturnType<typeof setTimeout>>();
  readonly #ends = new Map<number, number>();
  autoSend: boolean;

  constructor(opts: SpokenMessagesOptions) {
    this.#opts = opts;
    this.#graceMs = opts.graceMs ?? DICTATION_GRACE_MS;
    this.autoSend = opts.autoSend !== false;
  }

  /** When each held message is sent, by queue id, on the `now` clock. */
  get graceEnds(): ReadonlyMap<number, number> {
    return this.#ends;
  }

  /** Push to talk changed state. */
  state(kind: PushToTalkState['kind']): void {
    if (kind === 'transcribing') {
      if (this.autoSend && this.#decoding === null && this.#opts.composing?.() !== true)
        this.#decoding = this.#opts.queue.reserve();
      return;
    }
    // `done` is followed by the words; every other state after a decode means there are none.
    if (this.#decoding === null || kind === 'done') return;
    const id = this.#decoding;
    this.#decoding = null;
    this.#hurried = null;
    const had = this.#opts.queue.remove(id);
    this.#opts.queue.unblocked(this.#opts.turn());
    // A cancel is the person's own doing and an error says its own piece; only silence needs a word.
    if (had && kind === 'idle') this.#opts.onNothingHeard?.();
  }

  /** The words of a dictation. */
  text(text: string): void {
    const id = this.#decoding;
    const hurried = id !== null && id === this.#hurried;
    this.#decoding = null;
    this.#hurried = null;
    if (id === null) {
      this.#opts.insert(text, undefined, true);
      return;
    }
    if (!this.autoSend) {
      // Switched off while this one was decoding: its place goes, its words are reviewed.
      this.#opts.queue.remove(id);
      this.#opts.queue.unblocked(this.#opts.turn());
      this.#opts.insert(text, undefined, true);
      return;
    }
    if (hurried) {
      // "Send now" was pressed while this one was decoding: the review it would have waited for
      // has been declined already.
      this.#opts.queue.fill(id, text, false, this.#opts.turn());
      return;
    }
    // Before `fill`, whose change notice is what makes the surface read the deadline.
    this.#ends.set(id, this.#opts.now() + this.#graceMs);
    if (!this.#opts.queue.fill(id, text, true, this.#opts.turn())) {
      this.#ends.delete(id);
      return;
    }
    this.#timers.set(
      id,
      setTimeout(() => {
        this.#timers.delete(id);
        this.#ends.delete(id);
        this.#opts.queue.release(id, this.#opts.turn());
      }, this.#graceMs),
    );
  }

  /**
   * "Send now" (ADR 0010, point 12): every countdown ends here, and the dictation that is still
   * being decoded will not get one. The messages become ordinary queued ones, in their order.
   */
  hurry(): void {
    this.#hurried = this.#decoding;
    for (const id of [...this.#timers.keys()]) {
      this.#endGrace(id);
      this.#opts.queue.release(id, this.#opts.turn());
    }
  }

  /** The remove button of a queued message; on one that is still decoding it stops the decode. */
  remove(id: number): void {
    this.#endGrace(id);
    if (id === this.#decoding) {
      this.#decoding = null;
      this.#hurried = null;
      this.#opts.queue.remove(id);
      this.#opts.cancelDictation();
    } else if (!this.#opts.queue.remove(id)) return;
    this.#opts.queue.unblocked(this.#opts.turn());
  }

  /** A tap on a queued message: out of the queue and into the entry, to be corrected and sent by hand. */
  edit(id: number): void {
    const message = this.#opts.queue.takeMessage(id);
    if (message === null) return;
    this.#endGrace(id);
    this.#opts.insert(message.text, message.images, message.dictated === true);
    this.#opts.queue.unblocked(this.#opts.turn());
  }

  /** Everything queued goes, a running decode with it. */
  clear(): void {
    this.dispose();
    const decoding = this.#decoding;
    this.#decoding = null;
    this.#hurried = null;
    this.#opts.queue.clear();
    if (decoding !== null) this.#opts.cancelDictation();
  }

  /** Stops every grace timer; the queue is left as it is. */
  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.#ends.clear();
  }

  #endGrace(id: number): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.#timers.delete(id);
    this.#ends.delete(id);
  }
}

export function spokenMessages(opts: SpokenMessagesOptions): SpokenMessages {
  return new SpokenMessages(opts);
}
