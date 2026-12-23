/**
 * The send queue: messages typed or spoken while a turn runs (ADR 0010, "The queue").
 *
 * **What waits is one message.** While the agent works, a message is not refused and not merged
 * into the running turn: it waits here. A second one is appended to the waiting message after a
 * blank line, images too, and the whole goes out as ONE turn when the running one ends — an agent
 * answering five short follow-ups one turn each spends five turns on what a person meant as one
 * (decided 2026-12-18; it replaces one-message-one-turn). There is no limit on what waits.
 *
 * **The sender stays readable.** An agent's message starts with its origin line (`parseOrigin`).
 * Once a waiting message mixes senders, each of the person's parts gets `[From the person]`, so no
 * part of it reads as the agent's words. A message of one sender is not marked. Typed and dictated
 * text are never joined: the agent is told a message came from speech, and that note covers all of it.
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
import { parseOrigin } from './origin-line.ts';
import type { PromptImage } from './prompt-images.ts';

/** What a part of the person's own gets once a waiting message mixes senders. */
export const PERSON_LINE = '[From the person]';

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
  /** On its way into the running turn (ADR 0037): it stays in line until the agent has answered. */
  readonly steering?: true;
  /**
   * It repeats messages that were added to a turn and not read, by the ids they were added with: the
   * record has them already.
   */
  readonly again?: readonly string[];
  /** Its words came from speech recognition, at most corrected in places: the agent is told so. */
  readonly dictated?: true;
}

export interface SendQueueOptions {
  /**
   * Start a turn with this text; `queued` is true for one that waited (the voice may still be
   * reading), `dictated` for words that came from speech recognition as they are, `again` for what was put
   * back with `putBack`: the ids of the messages it repeats.
   */
  readonly send: (
    text: string,
    queued: boolean,
    images: readonly PromptImage[],
    dictated: boolean,
    again: readonly string[],
  ) => void;
  readonly onChange?: (items: readonly QueuedMessage[]) => void;
}

/** A state in which the agent is working and a new prompt would have to wait. */
export function turnRunning(state: TurnState): boolean {
  return state === 'thinking' || state === 'waiting-for-you';
}

export class SendQueue {
  readonly #opts: SendQueueOptions;
  #items: QueuedMessage[] = [];
  /** Message id → its parts as submitted, for a message that was appended to. */
  readonly #parts = new Map<number, readonly string[]>();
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
    if (!turnRunning(state) && this.#items.length === 0) {
      this.#opts.send(body, false, images, dictated, []);
      return 'sent';
    }
    const last = this.#items.at(-1);
    if (
      last &&
      !last.pending &&
      !last.held &&
      !last.steering &&
      !last.again &&
      (last.dictated === true) === dictated
    )
      this.#append(last, body, images, dictated);
    else this.#items.push(item());
    if (turnRunning(state)) {
      this.#changed();
      return 'queued';
    }
    this.#drainOne();
    return 'queued';
  }

  /** `body` joins the waiting message `last`: a blank line between, the person marked once senders mix. */
  #append(last: QueuedMessage, body: string, images: readonly PromptImage[], dictated: boolean): void {
    const parts = [...(this.#parts.get(last.id) ?? [last.text]), body].filter((part) => part !== '');
    const mixed =
      parts.some((part) => parseOrigin(part) !== null) && parts.some((part) => parseOrigin(part) === null);
    const text = parts
      .map((part) => (mixed && parseOrigin(part) === null ? `${PERSON_LINE}\n${part}` : part))
      .join('\n\n');
    const joined = [...(last.images ?? []), ...images];
    const index = this.#items.indexOf(last);
    this.#items[index] = {
      id: last.id,
      text,
      ...(joined.length > 0 ? { images: joined } : {}),
      ...(dictated ? { dictated: true as const } : {}),
    };
    this.#parts.set(last.id, parts);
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
    if (!item || item.pending || item.steering) return null;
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

  /**
   * The head of the line goes into the running turn (ADR 0037). It keeps its place and blocks the line
   * until `steered` says what became of it: a turn that ends meanwhile must not send it a second time.
   * `null` when there is no head that could go.
   */
  beginSteer(): QueuedMessage | null {
    const head = this.#items[0];
    if (!head || head.pending || head.held || head.steering) return null;
    this.#items[0] = { ...head, steering: true };
    this.#changed();
    return head;
  }

  /** The agent answered: a message it took leaves the line, any other is an ordinary queued one again. */
  steered(id: number, taken: boolean, state: TurnState): void {
    const index = this.#items.findIndex((item) => item.id === id && item.steering);
    if (index < 0) return;
    const { steering: _steering, ...item } = this.#items[index]!;
    if (taken) {
      this.#items.splice(index, 1);
      this.#parts.delete(id);
    } else this.#items[index] = item;
    this.#changed();
    // The turn may have ended while the agent was asked, and its edge found the line blocked.
    this.#drainIfFree(state);
  }

  /**
   * Messages the agent took and never read, by the ids they were added with: first in line again, in
   * their order, as one message like everything that waits. Typed and dictated ones, and those of
   * different senders, stay apart. The end of the running turn sends them, or `sendNext`.
   */
  putBack(unread: readonly { readonly id: string; readonly message: QueuedMessage }[]): void {
    if (unread.length === 0) return;
    const again: QueuedMessage[] = [];
    for (const { id, message } of unread) {
      const last = again.at(-1);
      const joins =
        last !== undefined &&
        last.dictated === message.dictated &&
        parseOrigin(last.text) === null &&
        parseOrigin(message.text) === null;
      if (!joins) {
        again.push({ ...message, id: this.#nextId++, again: [id] });
        continue;
      }
      const images = [...(last.images ?? []), ...(message.images ?? [])];
      again[again.length - 1] = {
        ...last,
        text: [last.text, message.text].filter((part) => part !== '').join('\n\n'),
        ...(images.length > 0 ? { images } : {}),
        again: [...(last.again ?? []), id],
      };
    }
    this.#items.unshift(...again);
    this.#changed();
  }

  /** The person's own press with no turn running: the head of the line goes, to a new agent if need be. */
  sendNext(state: TurnState): void {
    if (!turnRunning(state)) this.#drainOne();
  }

  /** Take one message back out of the queue. One the agent is being given cannot be taken back. */
  remove(id: number): boolean {
    const index = this.#items.findIndex((item) => item.id === id && !item.steering);
    if (index < 0) return false;
    this.#items.splice(index, 1);
    this.#parts.delete(id);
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
    const kept = this.#items.filter((item) => item.steering);
    if (this.#items.length === kept.length) return;
    this.#items = kept;
    this.#parts.clear();
    this.#changed();
  }

  #drainOne(): void {
    const next = this.#items[0];
    // The head of the line is not ready: nothing overtakes it.
    if (!next || next.pending || next.held || next.steering) return;
    this.#items.shift();
    this.#parts.delete(next.id);
    this.#changed();
    this.#opts.send(next.text, true, next.images ?? [], next.dictated === true, next.again ?? []);
  }

  #changed(): void {
    this.#opts.onChange?.(this.#items);
  }
}

export function sendQueue(opts: SendQueueOptions): SendQueue {
  return new SendQueue(opts);
}
