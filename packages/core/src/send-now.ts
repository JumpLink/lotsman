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
 * **An agent that takes a message into its running turn is not interrupted** (ADR 0037). The head of
 * the line is handed over with `steer` and keeps its place until the agent has answered, however long
 * that takes: a message freed earlier could reach the agent twice. Taken, it leaves the line; not
 * possible, it is sent by interrupting, as what cannot be steered (a slash command) is from the start;
 * refused, it waits and the person is told.
 *
 * Pure: no `gi://`. The two other waits are bounded by timers the tests shorten.
 */

import type { TurnState } from './composer-state.ts';
import { _ } from './i18n.ts';
import { turnRunning, type QueuedMessage, type SendQueue } from './send-queue.ts';
import type { SpokenMessages } from './spoken-messages.ts';

/** How long a dictation at the head of the line may still be transcribed before the force is given up. */
export const SEND_NOW_TRANSCRIBE_MS = 10_000;
/** How long the agent has to end the cancelled turn before the person is told it has not. */
export const SEND_NOW_CANCEL_MS = 10_000;
/**
 * After a forced turn has ended or a message was taken into it, a press is not taken for this long: the next message is already on
 * its way then, and the second tap of a double tap would cancel **its** turn.
 */
export const SEND_NOW_GUARD_MS = 800;

/**
 * Why a forced send did not happen in time: the head of the line was still being transcribed (the
 * turn was not interrupted), the agent did not end the turn after the cancel, or it did not take the
 * message into the turn.
 */
export type SendNowMiss = 'still-transcribing' | 'not-stopped' | 'not-taken';

/** The one sentence for a forced send that did not happen, for the line under the bar; phone width. */
export function sendNowMissSentence(miss: SendNowMiss): string {
  switch (miss) {
    case 'still-transcribing':
      return _('Still transcribing, nothing was interrupted.');
    case 'not-stopped':
      return _('Not stopped yet, your messages stay queued.');
    case 'not-taken':
      return _('The agent did not take it now, your messages stay queued.');
  }
}

/**
 * `waiting`: for a transcription, before anything is sent. `steering`: the agent is being given the
 * message. `interrupting`: the cancel is out.
 */
export type SendNowPhase = 'idle' | 'waiting' | 'steering' | 'interrupting';

/** What became of a message handed to the running turn; `SteerOutcome` of `@lotsman/acp`. */
export type SteerAnswer = 'injected' | 'promptRequired' | 'failed';

/** The way into the running turn, for an agent that has one. */
export interface SendNowSteer {
  /** Whether this message can go into the turn that runs now. Asked at each press. */
  readonly can: (message: QueuedMessage) => boolean;
  readonly send: (message: QueuedMessage) => Promise<SteerAnswer>;
  /** The agent took it; it has left the queue. */
  readonly taken?: (message: QueuedMessage) => void;
}

export interface SendNowOptions {
  readonly queue: SendQueue;
  readonly spoken: SpokenMessages;
  /** The agent's turn state, asked whenever something is decided. */
  readonly turn: () => TurnState;
  /** The surface's Stop, unchanged: `session/cancel`, an open permission question answered as cancelled. */
  readonly interrupt: () => void;
  /** Absent: every press interrupts. */
  readonly steer?: SendNowSteer;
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
   * The press that sent a message is only just over. A surface whose button has turned into Stop by now
   * must not take the second tap of a double tap for one: it would end the turn the message went into.
   */
  get guarding(): boolean {
    return Date.now() < this.#guardUntil;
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
    // The agent's answer about a message it is being given still comes, and says where that message is.
    if (this.#phase === 'steering') return;
    if (this.#phase === 'interrupting') this.#guard();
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
    if (this.#opts.steer?.can(head)) {
      this.#steerHead(this.#opts.steer);
      return;
    }
    this.#interrupt();
  }

  #interrupt(): void {
    this.#enter('interrupting', this.#opts.cancelMs ?? SEND_NOW_CANCEL_MS, 'not-stopped');
    this.#opts.interrupt();
  }

  /** Hand the head of the line to the running turn; its place is kept until the agent has answered. */
  #steerHead(steer: SendNowSteer): void {
    const message = this.#opts.queue.beginSteer();
    if (message === null) return;
    this.#clearTimer();
    this.#setPhase('steering');
    void steer.send(message).then(
      (answer) => this.#answered(steer, message, answer),
      () => this.#answered(steer, message, 'failed'),
    );
  }

  #answered(steer: SendNowSteer, message: QueuedMessage, answer: SteerAnswer): void {
    const { queue, turn } = this.#opts;
    const taken = answer === 'injected';
    if (taken) this.#guard();
    // Before the queue moves: with no turn running it sends at once, and that is a new turn.
    this.#settle();
    const ended = !turnRunning(turn());
    // A rewind took the turn back it was meant for: whatever runs now is not to be interrupted for it.
    if (!queue.steered(message.id, taken, turn())) return;
    if (taken) {
      steer.taken?.(message);
      // The press was for everything that waits, but only what can follow into the same turn.
      const next = queue.next;
      if (!ended && next && !next.pending && !next.held && steer.can(next)) this.#steerHead(steer);
      return;
    }
    // With the turn over the queue has sent it. Over a rewind it waits, and the rewind decides.
    if (ended || queue.next === null) return;
    if (answer === 'failed') this.#opts.onMiss('not-taken');
    else this.#interrupt();
  }

  #guard(): void {
    this.#guardUntil = Date.now() + (this.#opts.guardMs ?? SEND_NOW_GUARD_MS);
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
