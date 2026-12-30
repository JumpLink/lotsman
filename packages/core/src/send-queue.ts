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
 * **A rewind holds the person's messages back** (ADR 0044). What waited was written for a
 * conversation that no longer exists, so it is never sent straight after: it stays here marked
 * `unsent`, blocks nothing, is joined by nothing, and goes only when the person sends it
 * (`sendUnsent`) or drops it (`remove`). What another session sent still goes, once the rewind is
 * done. A waiting message of both is taken apart for that. The words cannot tell the two apart, a
 * child's notice has no origin line, so whoever submits says who wrote it.
 *
 * **An answer to a fragment is a message of its own** (ADR 0065): it says which one it answers, and joined with other
 * words it would not. So it joins nothing and nothing joins it. Taken into the entry it is a text like any other.
 *
 * Pure: no `gi://`, no timers, and `send` is synchronous: it starts the turn and returns. (A
 * promise that lasts as long as the turn would hold a "sending" flag past the turn's end, and a
 * message submitted in that gap would wait for an edge that never comes.)
 */

import type { FragmentAnswer } from '@lotsman/session';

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
  /** Written before a rewind and held back by it: sent only by `sendUnsent`. */
  readonly unsent?: true;
  /** It answers this fragment, which waits with it. */
  readonly answers?: FragmentAnswer;
}

/** Who wrote a message: the person, or another session (an agent's message, a child's notice). */
export type QueueSender = 'person' | 'session';

/** One submitted message inside a waiting one. */
interface Part {
  readonly text: string;
  readonly images: readonly PromptImage[];
  readonly sender: QueueSender;
  readonly answers?: FragmentAnswer;
}

export interface SendQueueOptions {
  /**
   * Start a turn with this text; `queued` is true for one that waited (the voice may still be
   * reading), `dictated` for words that came from speech recognition as they are, `again` for what was put
   * back with `putBack`: the ids of the messages it repeats. `person`: some of it is the person's own, so
   * what they wrote before and was never delivered goes with it (`delivery.ts`). `answers`: it answers a
   * fragment. Not for one that is sent again, whose first line says so.
   */
  readonly send: (
    text: string,
    queued: boolean,
    images: readonly PromptImage[],
    dictated: boolean,
    again: readonly string[],
    person: boolean,
    answers: FragmentAnswer | null,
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
  /** Message id → its parts as submitted. A dictation has none: it is one part, the person's. */
  readonly #parts = new Map<number, readonly Part[]>();
  /** The parts of a message that was given to the running turn, for one that comes back (`putBack`). */
  readonly #given = new WeakMap<QueuedMessage, readonly Part[]>();
  /** Messages the agent took into the running turn while a rewind ran: its end says what became of them. */
  readonly #takenMeanwhile = new Set<number>();
  /** A rewind runs: nothing is sent until it has ended. */
  #rewinding = false;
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

  /** Whether something the person wrote waits here, which a reset would hold back. */
  get personWaiting(): boolean {
    return this.#items.some((item) => this.#partsOf(item).some((part) => part.sender === 'person'));
  }

  /** The message that goes out next, ready or not. `null`: nothing will, as everything is held back. */
  get next(): QueuedMessage | null {
    return this.#rewinding ? null : (this.#items.find((item) => !item.unsent) ?? null);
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
    sender: QueueSender = parseOrigin(text.trim()) === null ? 'person' : 'session',
    answers: FragmentAnswer | null = null,
  ): 'sent' | 'queued' | 'ignored' {
    const body = text.trim();
    // `gone` sends too: the controller restarts the agent for a prompt (issue #274), and the composer
    // says so. Only the *automatic* drains below wait for a person to send first.
    if (body === '' && images.length === 0) return 'ignored';
    if (!turnRunning(state) && !this.#rewinding && this.next === null) {
      this.#opts.send(body, false, images, dictated, [], sender === 'person', answers);
      return 'sent';
    }
    this.#enqueue([{ text: body, images, sender, ...(answers ? { answers } : {}) }], dictated);
    if (turnRunning(state) || this.#rewinding) this.#changed();
    else this.#drainOne();
    return 'queued';
  }

  /** `parts` join the last message in line, or take a place of their own when they cannot. */
  #enqueue(parts: readonly Part[], dictated: boolean): void {
    let index = this.#items.length - 1;
    while (index >= 0 && this.#items[index]!.unsent) index--;
    const last = this.#items[index];
    const open = last && !last.pending && !last.held && !last.steering && !last.again;
    const joins = !last?.answers && !parts.some((part) => part.answers);
    if (open && joins && (last.dictated === true) === dictated)
      this.#items[index] = this.#message(last.id, [...this.#partsOf(last), ...parts], dictated);
    else this.#items.push(this.#message(this.#nextId++, parts, dictated));
  }

  #partsOf(item: QueuedMessage): readonly Part[] {
    return this.#parts.get(item.id) ?? [{ text: item.text, images: item.images ?? [], sender: 'person' }];
  }

  /** One message of `parts`: a blank line between, the person marked once senders mix. */
  #message(id: number, parts: readonly Part[], dictated: boolean): QueuedMessage {
    const worded = parts.filter((part) => part.text !== '');
    const mixed = new Set(worded.map((part) => part.sender)).size > 1;
    const images = parts.flatMap((part) => part.images);
    const answers = parts[0]?.answers;
    this.#parts.set(id, parts);
    return {
      id,
      text: worded
        .map(({ text, sender }) => (mixed && sender === 'person' ? `${PERSON_LINE}\n${text}` : text))
        .join('\n\n'),
      ...(images.length > 0 ? { images } : {}),
      ...(dictated ? { dictated: true as const } : {}),
      ...(answers ? { answers } : {}),
    };
  }

  /** A rewind starts. Until `rewindEnded` nothing is sent, also not by the turn it stops. */
  rewinding(): void {
    this.#rewinding = true;
  }

  /**
   * The rewind is over. `rewound`: the person's messages are held back from here on, those written
   * while it ran too, and what other sessions sent goes out. A refused one leaves the line as it was.
   *
   * A message that was on its way into the running turn when the rewind began went with that turn, taken
   * or not, and the record does not have it. It is a waiting message like the others; what the agent still
   * answers about it says nothing any more. After a refused rewind the answer counts.
   */
  rewindEnded(rewound: boolean, state: TurnState): void {
    this.#rewinding = false;
    if (!rewound && this.#takenMeanwhile.size > 0) {
      this.#items = this.#items.filter((item) => !this.#takenMeanwhile.has(item.id));
      for (const id of this.#takenMeanwhile) this.#parts.delete(id);
      this.#changed();
    }
    this.#takenMeanwhile.clear();
    if (rewound && this.next !== null) {
      this.#items = this.#items.flatMap((item) => this.#heldBack(item));
      this.#changed();
    }
    this.#drainIfFree(state);
  }

  /** `item` after a rewind: the person's part held back, the other sessions' part still in line. */
  #heldBack(item: QueuedMessage): readonly QueuedMessage[] {
    if (item.unsent) return [item];
    if (item.pending) return [{ ...item, unsent: true }];
    const dictated = item.dictated === true;
    const parts = this.#partsOf(item);
    const mine = parts.filter((part) => part.sender === 'person');
    const theirs = parts.filter((part) => part.sender === 'session');
    // Built anew: no longer on its way, and what it repeated is gone, so it is a message in full.
    if (mine.length === 0) return [this.#message(item.id, theirs, dictated)];
    const kept: QueuedMessage = { ...this.#message(item.id, mine, dictated), unsent: true };
    return theirs.length === 0 ? [kept] : [kept, this.#message(this.#nextId++, theirs, dictated)];
  }

  /**
   * The person sends a message a rewind held back: now when nothing runs, else with what waits, as
   * if written now. False when it is not one, or a dictation that has no words yet.
   */
  sendUnsent(id: number, state: TurnState): boolean {
    const index = this.#items.findIndex((item) => item.id === id && item.unsent && !item.pending);
    if (index < 0) return false;
    const [item] = this.#items.splice(index, 1);
    const parts = this.#partsOf(item!);
    this.#parts.delete(id);
    this.#enqueue(parts, item!.dictated === true);
    this.#changed();
    // The person asked, so an agent that is gone is restarted for it, as `submit` does.
    if (!turnRunning(state)) this.#drainOne();
    return true;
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
    // Its place was taken before a rewind: the words are held back like the rest, no grace needed.
    const unsent = this.#items[index]!.unsent === true;
    this.#items[index] = {
      id,
      text: body,
      dictated: true,
      ...(unsent ? { unsent: true as const } : hold ? { held: true as const } : {}),
    };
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
   * `null` when there is no head that could go; one a rewind holds back is none.
   */
  beginSteer(): QueuedMessage | null {
    const head = this.next;
    if (!head || head.pending || head.held || head.steering) return null;
    this.#items[this.#items.indexOf(head)] = { ...head, steering: true };
    this.#given.set(head, this.#partsOf(head));
    this.#changed();
    return head;
  }

  /**
   * The agent answered: a message it took leaves the line, any other is an ordinary queued one again.
   * False when the message was no longer on its way: a rewind took back the turn it was meant for.
   */
  steered(id: number, taken: boolean, state: TurnState): boolean {
    const index = this.#items.findIndex((item) => item.id === id && item.steering);
    if (index < 0) return false;
    if (taken && this.#rewinding) {
      this.#takenMeanwhile.add(id);
      return true;
    }
    const { steering: _steering, ...item } = this.#items[index]!;
    if (taken) {
      this.#items.splice(index, 1);
      this.#parts.delete(id);
    } else this.#items[index] = item;
    this.#changed();
    // The turn may have ended while the agent was asked, and its edge found the line blocked.
    this.#drainIfFree(state);
    return true;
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
      const parts = this.#given.get(message) ?? this.#partsOf(message);
      const senders = new Set([...parts, ...(last ? this.#partsOf(last) : [])].map((part) => part.sender));
      const joins =
        last !== undefined &&
        last.dictated === message.dictated &&
        senders.size === 1 &&
        !last.answers &&
        !message.answers &&
        parseOrigin(last.text) === null &&
        parseOrigin(message.text) === null;
      if (!joins) {
        const item = { ...message, id: this.#nextId++, again: [id] };
        this.#parts.set(item.id, parts);
        again.push(item);
        continue;
      }
      this.#parts.set(last.id, [...this.#partsOf(last), ...parts]);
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
    for (const item of this.#items) if (!item.steering) this.#parts.delete(item.id);
    this.#items = kept;
    this.#changed();
  }

  #drainOne(): void {
    const next = this.next;
    // The head of the line is not ready: nothing overtakes it.
    if (!next || next.pending || next.held || next.steering) return;
    const person = this.#partsOf(next).some((part) => part.sender === 'person');
    this.#items.splice(this.#items.indexOf(next), 1);
    this.#parts.delete(next.id);
    this.#changed();
    const { text, images = [], dictated = false, again = [], answers = null } = next;
    this.#opts.send(text, true, images, dictated, again, person, again.length > 0 ? null : answers);
  }

  #changed(): void {
    this.#opts.onChange?.(this.#items);
  }
}

export function sendQueue(opts: SendQueueOptions): SendQueue {
  return new SendQueue(opts);
}
