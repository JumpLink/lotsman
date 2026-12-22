/**
 * "Send now": the queued messages go out at once instead of after the running turn (ADR 0010,
 * point 12).
 *
 * **It adds no second way to send.** A cancelled turn already drains the queue ("Cancel skips ahead",
 * `SendQueue.turnEnded`), so forcing is: end every dictation countdown, wait for a dictation that
 * has no words yet, interrupt the turn with the surface's own Stop, and let the queue's edge do the
 * sending. One sender means the races have one answer: a turn that ends by itself while the cancel
 * is on its way drains the queue through the same edge, once.
 *
 * **Nothing is taken out of the queue here**, so nothing can be lost: when the agent does not stop
 * in time, or a transcription does not finish, the messages are where they were and the person is
 * told once (`onMiss`). They still go out when the turn does end.
 *
 * **The order of the queue is kept**, so the first message is its own turn and the next one follows
 * that turn: exactly what the natural end of the turn would have done, only now.
 *
 * Pure: no `gi://`. The two waits are bounded by timers the tests shorten.
 */

import type { TurnState } from './composer-state.ts';
import { _ } from './i18n.ts';
import { turnRunning, type SendQueue } from './send-queue.ts';
import type { SpokenMessages } from './spoken-messages.ts';

/** How long a dictation at the head of the line may still be transcribed before the force is given up. */
export const SEND_NOW_TRANSCRIBE_MS = 10_000;
/** How long the agent has to end the cancelled turn before the person is told it has not. */
export const SEND_NOW_CANCEL_MS = 10_000;
/**
 * After a forced turn has ended, a press is not taken for this long: the next message is already on
 * its way then, and the second tap of a double tap would cancel **its** turn.
 */
export const SEND_NOW_GUARD_MS = 800;

/**
 * Why a forced send did not happen in time: the head of the line was still being transcribed (the
 * turn was not interrupted), or the agent did not end the turn after the cancel.
 */
export type SendNowMiss = 'still-transcribing' | 'not-stopped';

/** The one sentence for a forced send that did not happen, for the line under the bar; phone width. */
export function sendNowMissSentence(miss: SendNowMiss): string {
  switch (miss) {
    case 'still-transcribing':
      return _('Still transcribing, nothing was interrupted.');
    case 'not-stopped':
      return _('Not stopped yet, your messages stay queued.');
  }
}

/** `waiting`: for a transcription, before the turn is interrupted. `interrupting`: the cancel is out. */
export type SendNowPhase = 'idle' | 'waiting' | 'interrupting';

export interface SendNowOptions {
  readonly queue: SendQueue;
  readonly spoken: SpokenMessages;
  /** The agent's turn state, asked whenever something is decided. */
  readonly turn: () => TurnState;
  /** The surface's Stop, unchanged: `session/cancel`, an open permission question answered as cancelled. */
  readonly interrupt: () => void;
  readonly onMiss: (miss: SendNowMiss) => void;
  /** `phase` moved. */
  readonly onPhase?: (phase: SendNowPhase) => void;
  readonly transcribeMs?: number;
  readonly cancelMs?: number;
  readonly guardMs?: number;
}

export class SendNow {
  readonly #opts: SendNowOptions;
  #phase: SendNowPhase = 'idle';
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** `Date.now()` until which a press is not taken; see `SEND_NOW_GUARD_MS`. */
  #guardUntil = 0;

  constructor(opts: SendNowOptions) {
    this.#opts = opts;
  }

  get phase(): SendNowPhase {
    return this.#phase;
  }

  /**
   * Send what is queued now. `ignored`: nothing is in line, the agent is gone, or a forced turn has
   * only just ended (`SEND_NOW_GUARD_MS`). `sent`: no turn was
   * in the way, the queue sends as soon as its head is ready. Otherwise the phase it is in.
   */
  request(): 'ignored' | 'sent' | SendNowPhase {
    if (this.#opts.queue.next === null || this.#opts.turn() === 'gone') return 'ignored';
    // A second press while the first is on its way must not send a second cancel into the next turn.
    if (this.#phase !== 'idle') return this.#phase;
    // Nor may the tail of the same gesture: the turn that runs now is the one this was pressed for.
    if (Date.now() < this.#guardUntil) return 'ignored';
    // Before anything else: a countdown that ends frees its message, and with no turn running sends it.
    this.#opts.spoken.hurry();
    this.#advance();
    return this.#phase === 'idle' ? 'sent' : this.#phase;
  }

  /** The queue changed: a transcription that was waited for may have arrived, or given its place up. */
  queueChanged(): void {
    if (this.#phase === 'waiting') this.#advance();
  }

  /** The turn state moved: an ended turn ends the force, whoever ended it. The queue's own edge sends. */
  turnMoved(state: TurnState): void {
    if (this.#phase === 'idle' || turnRunning(state)) return;
    if (this.#phase === 'interrupting')
      this.#guardUntil = Date.now() + (this.#opts.guardMs ?? SEND_NOW_GUARD_MS);
    this.#settle();
  }

  dispose(): void {
    this.#settle();
  }

  #advance(): void {
    const head = this.#opts.queue.next;
    // Nothing left to force (the dictation had no words), or no turn in the way.
    if (!head || !turnRunning(this.#opts.turn())) {
      this.#settle();
      return;
    }
    if (head.pending) {
      // Not interrupted yet: a dictation that turns out empty must not have cost the running turn.
      if (this.#phase === 'waiting') return;
      this.#enter('waiting', this.#opts.transcribeMs ?? SEND_NOW_TRANSCRIBE_MS, 'still-transcribing');
      return;
    }
    this.#enter('interrupting', this.#opts.cancelMs ?? SEND_NOW_CANCEL_MS, 'not-stopped');
    this.#opts.interrupt();
  }

  #enter(phase: Exclude<SendNowPhase, 'idle'>, ms: number, miss: SendNowMiss): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#settle();
      this.#opts.onMiss(miss);
    }, ms);
    this.#setPhase(phase);
  }

  #settle(): void {
    this.#clearTimer();
    this.#setPhase('idle');
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #setPhase(phase: SendNowPhase): void {
    if (phase === this.#phase) return;
    this.#phase = phase;
    this.#opts.onPhase?.(phase);
  }
}

export function sendNow(opts: SendNowOptions): SendNow {
  return new SendNow(opts);
}
