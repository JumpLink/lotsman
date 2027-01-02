/**
 * Streamed audio of one sentence: a second request when the first stays silent, and limits so that nothing
 * waits for ever (ADR 0069, point 4). Pure: the requests are the host's.
 */

import { _ } from './i18n.ts';
import { SpeechRefused } from './speech-vendor.ts';

export interface RaceOptions {
  /** No audio by then: the same request once more, and the first to answer wins. */
  readonly secondAfterMs: number;
  /** No audio from either by then: given up. */
  readonly firstWithinMs: number;
  /** Audio has begun and nothing more comes for this long: given up. */
  readonly nextWithinMs: number;
  readonly signal: AbortSignal;
}

interface Attempt {
  readonly controller: AbortController;
  readonly pieces: AsyncIterator<Uint8Array>;
}

/**
 * The pieces of whichever request speaks first. One that fails starts the second at once, unless the service
 * refused: then asking again changes nothing. The loser is aborted, and so is the winner when nobody reads on.
 */
export async function* firstToSpeak(
  request: (signal: AbortSignal) => AsyncIterable<Uint8Array>,
  { secondAfterMs, firstWithinMs, nextWithinMs, signal }: RaceOptions,
): AsyncGenerator<Uint8Array, void, undefined> {
  const attempts: Attempt[] = [];
  const late = (): Error => new Error(_('the speech server did not answer in time'));
  const stopAll = (): void => attempts.forEach(({ controller }) => controller.abort());
  signal.addEventListener('abort', stopAll, { once: true });
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  try {
    const { winner, piece } = await new Promise<{ winner: Attempt; piece: Uint8Array }>((resolve, reject) => {
      if (signal.aborted) return reject(new Error('aborted'));
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      let failed = 0;
      const launch = (): void => {
        const controller = new AbortController();
        const attempt = { controller, pieces: request(controller.signal)[Symbol.asyncIterator]() };
        attempts.push(attempt);
        firstPiece(attempt.pieces).then(
          (first) => resolve({ winner: attempt, piece: first }),
          (error: unknown) => {
            // Ended by us, not by the service: asking again would be paid for and never heard.
            if (controller.signal.aborted) return;
            failed++;
            if (error instanceof SpeechRefused) reject(error);
            else if (attempts.length === 1) launch();
            else if (failed === attempts.length) reject(error);
          },
        );
      };
      timers.push(
        setTimeout(() => attempts.length === 1 && launch(), secondAfterMs),
        setTimeout(() => reject(late()), firstWithinMs),
      );
      launch();
    });
    // Before the sentence is over: a second request now would be paid for and never heard.
    timers.forEach(clearTimeout);
    for (const attempt of attempts) if (attempt !== winner) attempt.controller.abort();
    yield piece;
    for (;;) {
      const next = await within(winner.pieces.next(), nextWithinMs, late);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    timers.forEach(clearTimeout);
    signal.removeEventListener('abort', stopAll);
    stopAll();
  }
}

async function firstPiece(pieces: AsyncIterator<Uint8Array>): Promise<Uint8Array> {
  for (;;) {
    const next = await pieces.next();
    if (next.done) throw new Error(_('the speech server sent no audio'));
    if (next.value.length > 0) return next.value;
  }
}

/** `promise`, or `late()` thrown after `ms`. */
export function within<T>(promise: Promise<T>, ms: number, late: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(late()), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Reads a source from the moment it is made, so that the next sentence arrives while one is being said.
 * Hands out whole 16-bit samples: a network piece may end in the middle of one.
 */
export class PieceBuffer {
  readonly #pieces: Uint8Array[] = [];
  #odd: number | null = null;
  #over = false;
  #error: unknown = null;
  #wake: (() => void) | null = null;

  constructor(source: AsyncIterable<Uint8Array>) {
    void this.#read(source);
  }

  async #read(source: AsyncIterable<Uint8Array>): Promise<void> {
    try {
      for await (const piece of source) {
        const whole = this.#whole(piece);
        if (whole.length === 0) continue;
        this.#pieces.push(whole);
        this.#wake?.();
      }
    } catch (error) {
      this.#error = error ?? new Error('failed');
    }
    this.#over = true;
    this.#wake?.();
  }

  #whole(piece: Uint8Array): Uint8Array {
    const lead = this.#odd === null ? 0 : 1;
    const length = lead + piece.length;
    const even = length - (length % 2);
    const out = new Uint8Array(length);
    if (this.#odd !== null) out[0] = this.#odd;
    out.set(piece, lead);
    this.#odd = even < length ? (out[even] ?? 0) : null;
    return out.subarray(0, even);
  }

  /** The next piece, `null` at the end. A failure comes after everything that arrived before it. */
  async next(): Promise<Uint8Array | null> {
    while (this.#pieces.length === 0 && !this.#over) {
      await new Promise<void>((resolve) => (this.#wake = resolve));
      this.#wake = null;
    }
    const piece = this.#pieces.shift();
    if (piece) return piece;
    if (this.#error !== null) throw this.#error;
    return null;
  }
}
