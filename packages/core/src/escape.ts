/**
 * What the Esc key means, in one place (ADR 0010, "Esc and cancel").
 *
 * One key, four meanings, decided by what is happening — the same as opencode's double Esc:
 *
 * - **Lotsman is speaking:** one Esc stops the speech only. The turn and the conversation go on and
 *   the microphone reopens.
 * - **A turn is running (thinking, tools):** the first Esc only *arms* the cancel and the surface
 *   shows a short hint; a second Esc inside `ESCAPE_ARM_MS` cancels the turn (the queue then
 *   continues, see `SendQueue`). A second Esc after the window only arms again.
 * - **The agent is idle and a conversation is on:** one Esc ends the conversation.
 * - **Otherwise:** nothing, so Esc keeps closing dialogs.
 *
 * A turn waiting for the person (a permission dialog) is not "running" here: Esc belongs to the
 * dialog then. The clock is injected so the whole rule runs in a test with no timer.
 */

import type { TurnState } from './composer-state.ts';

/** How long the armed cancel and its hint last. */
export const ESCAPE_ARM_MS = 1500;

export type EscapeAction = 'stop-speech' | 'arm' | 'cancel-turn' | 'end-conversation' | 'none';

export interface EscapeContext {
  /** Something is being spoken (or queued to be). */
  readonly speaking: boolean;
  readonly turn: TurnState;
  /** A hands-free conversation is on. */
  readonly conversation: boolean;
}

export class EscapeArbiter {
  readonly #now: () => number;
  readonly #windowMs: number;
  #armedAt: number | null = null;

  constructor(now: () => number, windowMs = ESCAPE_ARM_MS) {
    this.#now = now;
    this.#windowMs = windowMs;
  }

  /** The cancel is armed and its window has not run out. */
  get armed(): boolean {
    return this.#armedAt !== null && this.#now() - this.#armedAt <= this.#windowMs;
  }

  /** Forget an armed cancel (the turn ended, the hint timed out). */
  disarm(): void {
    this.#armedAt = null;
  }

  press(context: EscapeContext): EscapeAction {
    if (context.speaking) {
      this.#armedAt = null;
      return 'stop-speech';
    }
    if (context.turn === 'thinking') {
      if (this.armed) {
        this.#armedAt = null;
        return 'cancel-turn';
      }
      this.#armedAt = this.#now();
      return 'arm';
    }
    this.#armedAt = null;
    return context.conversation && context.turn !== 'waiting-for-you' ? 'end-conversation' : 'none';
  }
}

export function escapeArbiter(now: () => number, windowMs?: number): EscapeArbiter {
  return new EscapeArbiter(now, windowMs);
}
