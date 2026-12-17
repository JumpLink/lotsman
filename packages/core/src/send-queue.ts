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
 * **A dictation waits here too, in two stages** (ADR 0010, point 9). `reserve` puts its place in
 * the line the moment the button comes up, with no text yet (`pending`); `fill` gives it the text
 * and may keep it `held` for a grace period the caller times; `release` ends that. A pending or held
 * message is never sent, and **neither is anything behind it**: the order of speaking and typing is
 * the order of sending, and a message that overtakes the one before it answers a question nobody
 * has asked yet. `take` hands a message back for editing.
 *
 * Pure: no `gi://`, no timers, and `send` is synchronous: it starts the turn and returns. (A
 * promise that lasts as long as the turn would hold a "sending" flag past the turn's end, and a
 * message submitted in that gap would wait for an edge that never comes.)
 */

import type { TurnState } from './composer-state.ts';
import type { PromptImage } from './prompt-images.ts';

export interface QueuedMessage {
  readonly id: number;
  /** May be empty when the message is only images. */
  readonly text: string;
  /** The images that go with it (ADR 0028). Absent when there are none. */
  readonly images?: readonly PromptImage[];
  /** A dictation that is still being transcribed: its text is `''` and it cannot be sent. */
  readonly pending?: true;
  /** Transcribed, and waiting out the grace period before it may be sent. */
  readonly held?: true;
  /** Its words came from speech recognition, at most corrected in places: the agent is told so. */
  readonly dictated?: true;
}

export interface SendQueueOptions {
  /**
   * Start a turn with this text; `queued` is true for one that waited (the voice may still be
   * reading), `dictated` for words that came from speech recognition as they are.
   */
  readonly send: (text: string, queued: boolean, images: readonly PromptImage[], dictated: boolean) => void;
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
  submit(
    text: string,
    state: TurnState,
    images: readonly PromptImage[] = [],
    dictated = false,
  ): 'sent' | 'queued' | 'ignored' {
    const body = text.trim();
    // `gone` sends too: the controller restarts the agent for a prompt (issue #274), and the composer
    // says so. Only the *automatic* drains below wait for a person to send first.
    if (body === '' && images.length === 0) return 'ignored';
    const item = (): QueuedMessage => ({
      id: this.#nextId++,
      text: body,
      ...(images.length > 0 ? { images } : {}),
      ...(dictated ? { dictated: true as const } : {}),
    });
    if (turnRunning(state)) {
      this.#items.push(item());
      this.#changed();
      return 'queued';
    }
    if (this.#items.length === 0) {
      this.#opts.send(body, false, images, dictated);
      return 'sent';
    }
    this.#items.push(item());
    this.#drainOne();
    return 'queued';
  }

  /** A place in the line for a dictation whose text is not there yet. Returns its id. */
  reserve(): number {
    const id = this.#nextId++;
    this.#items.push({ id, text: '', pending: true });
    this.#changed();
    return id;
  }

  /**
   * The text of a reserved message, which is a dictation's. `hold` keeps it from being sent until `release`; without it the
   * message is sent or queued like a typed one. Empty text gives the place up. False when the
   * message is gone (removed meanwhile) or the text was empty.
   */
  fill(id: number, text: string, hold: boolean, state: TurnState): boolean {
    const index = this.#items.findIndex((item) => item.id === id && item.pending);
    if (index < 0) return false;
    const body = text.trim();
    if (body === '') {
      this.remove(id);
      return false;
    }
    this.#items[index] = hold
      ? { id, text: body, held: true, dictated: true }
      : { id, text: body, dictated: true };
    this.#changed();
    if (!hold) this.#drainIfFree(state);
    return true;
  }

  /** The grace period of a held message is over: it is an ordinary queued message from here on. */
  release(id: number, state: TurnState): void {
    const index = this.#items.findIndex((item) => item.id === id && item.held);
    if (index < 0) return;
    this.#items[index] = { id, text: this.#items[index]!.text, dictated: true };
    this.#changed();
    this.#drainIfFree(state);
  }

  /** Take a message out to edit it: removed from the line, its text returned. `null` when gone or pending. */
  take(id: number): string | null {
    return this.takeMessage(id)?.text ?? null;
  }

  /** `take`, with the images the message carried. */
  takeMessage(id: number): QueuedMessage | null {
    const item = this.#items.find((candidate) => candidate.id === id);
    if (!item || item.pending) return null;
    this.remove(id);
    return item;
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

  /**
   * A message stopped blocking the line (removed, or released) while no turn runs: send the next.
   * `remove` cannot know the turn state, so the caller that removed a blocking message says it.
   */
  unblocked(state: TurnState): void {
    this.#drainIfFree(state);
  }

  #drainIfFree(state: TurnState): void {
    if (turnRunning(state) || state === 'gone') return;
    this.#drainOne();
  }

  /** The explicit way to empty the queue; cancelling a turn never does this. */
  clear(): void {
    if (this.#items.length === 0) return;
    this.#items = [];
    this.#changed();
  }

  #drainOne(): void {
    const next = this.#items[0];
    // The head of the line is not ready: nothing overtakes it.
    if (!next || next.pending || next.held) return;
    this.#items.shift();
    this.#changed();
    this.#opts.send(next.text, true, next.images ?? [], next.dictated === true);
  }

  #changed(): void {
    this.#opts.onChange?.(this.#items);
  }
}

export function sendQueue(opts: SendQueueOptions): SendQueue {
  return new SendQueue(opts);
}
