/**
 * The send queue: messages typed or spoken while a turn runs (ADR 0010, "The queue").
 *
 * **Typing and speaking behave like opencode.** While the agent works, a message is not refused and
 * not merged into the running turn: it waits here and goes out as its own turn when the running one
 * ends. One message, one turn, first in first out — the simplest rule that never rewrites what a
 * person said (merging would have to decide how two sentences join).
 *
 * **Cancel skips ahead, it does not stop everything.** A turn that ends as `stopped` drains the
 * queue exactly like one that ended as `idle`; only `gone` (the agent exited) does not, because
 * there is nobody to send to. Emptying the queue is its own explicit action (`clear`, `remove`).
 *
 * **Draining is edge-triggered.** It happens when a turn that was running is seen to end, never
 * because a snapshot says `idle` again: a snapshot arrives for many reasons while idle, and acting
 * on each would send the same message twice.
 *
 * Pure: no `gi://`, no timers, and `send` is synchronous: it starts the turn and returns. (A
 * promise that lasts as long as the turn would hold a "sending" flag past the turn's end, and a
 * message submitted in that gap would wait for an edge that never comes.)
 */

import type { TurnState } from './composer-state.ts';

export interface QueuedMessage {
  readonly id: number;
  readonly text: string;
}

export interface SendQueueOptions {
  /** Start a turn with this text; `queued` is true for one that waited (the voice may still be reading). */
  readonly send: (text: string, queued: boolean) => void;
  readonly onChange?: (items: readonly QueuedMessage[]) => void;
}

/** A state in which the agent is working and a new prompt would have to wait. */
export function turnRunning(state: TurnState): boolean {
  return state === 'thinking' || state === 'waiting-for-you';
}

export class SendQueue {
  readonly #opts: SendQueueOptions;
  #items: QueuedMessage[] = [];
  #nextId = 1;
  #previous: TurnState = 'idle';

  constructor(opts: SendQueueOptions) {
    this.#opts = opts;
  }

  get items(): readonly QueuedMessage[] {
    return this.#items;
  }

  get size(): number {
    return this.#items.length;
  }

  /**
   * Send now when nothing is running, queue otherwise. An older message that is still waiting goes
   * first, so the order is always the order of submitting.
   */
  submit(text: string, state: TurnState): 'sent' | 'queued' | 'ignored' {
    const body = text.trim();
    if (body === '' || state === 'gone') return 'ignored';
    if (turnRunning(state)) {
      this.#items.push({ id: this.#nextId++, text: body });
      this.#changed();
      return 'queued';
    }
    if (this.#items.length === 0) {
      this.#opts.send(body, false);
      return 'sent';
    }
    this.#items.push({ id: this.#nextId++, text: body });
    this.#drainOne();
    return 'queued';
  }

  /**
   * The turn state moved. A turn that ran and ended (`idle`, or `stopped` after a cancel) sends the
   * next message; `gone` keeps the queue for the next agent.
   */
  turnEnded(state: TurnState): void {
    const wasRunning = turnRunning(this.#previous);
    this.#previous = state;
    if (!wasRunning || turnRunning(state) || state === 'gone') return;
    this.#drainOne();
  }

  /** Take one message back out of the queue. */
  remove(id: number): boolean {
    const index = this.#items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.#items.splice(index, 1);
    this.#changed();
    return true;
  }

  /** The explicit way to empty the queue; cancelling a turn never does this. */
  clear(): void {
    if (this.#items.length === 0) return;
    this.#items = [];
    this.#changed();
  }

  #drainOne(): void {
    const next = this.#items.shift();
    if (!next) return;
    this.#changed();
    this.#opts.send(next.text, true);
  }

  #changed(): void {
    this.#opts.onChange?.(this.#items);
  }
}

export function sendQueue(opts: SendQueueOptions): SendQueue {
  return new SendQueue(opts);
}
