/**
 * What becomes of the messages one session sends another (ADR 0035): which turn of the target carries each, and
 * the word to its sender when none does.
 *
 * "Sent" is said before the agent of the target is up, so a message can still be lost: its folder is gone, its
 * program does not start, the person stops it. The target's record then says "not delivered", and only whoever
 * opens that chat reads it. The desk looks at the record for the sender (`SentMessages`) and tells them.
 */

import { undelivered, type FailureKind } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

/** A message on its way into a record. */
export interface Placeable {
  /** The text as the target records it: origin line and message, trimmed like a prompt. */
  readonly text: string;
  /** How many turns the record held when the message went out; the turn is looked for after them. */
  readonly from: number;
  /**
   * When the message went out (ms). A turn stamped well before is history the reopened agent replayed,
   * even when it holds the same words: the same question asked again must not take the old turn.
   */
  readonly sentAt: number;
  /** Where the turn that carries the message stands in the record, once it was found there. */
  index?: number;
}

/** How far a turn's stamp may lie before the send and still be the send's turn: clocks and rounding. */
const SENT_SKEW_MS = 2000;

/** A message its target was free to take has a line there long before this. Without one it was lost on the way. */
export const LOST_AFTER_MS = 30_000;

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count++;
  return count;
}

/**
 * Find each message's turn in `turns` and keep its place: the user turn that holds the message. Holds,
 * not equals: messages queued behind a running turn go out joined into one. Two messages with the same
 * text take two turns, oldest first, unless one turn holds the text twice.
 */
export function placeMessages(waits: readonly Placeable[], turns: readonly TranscriptEntry[]): void {
  const taken = new Map<number, number>();
  for (const wait of waits) {
    if (wait.index !== undefined && turns[wait.index]?.text.includes(wait.text) !== true) delete wait.index;
    if (wait.index !== undefined) taken.set(wait.index, (taken.get(wait.index) ?? 0) + 1);
  }
  for (const wait of waits) {
    if (wait.index !== undefined) continue;
    // A record rewritten shorter since the message went out is searched whole.
    for (let index = wait.from <= turns.length ? wait.from : 0; index < turns.length; index++) {
      const turn = turns[index];
      if (turn?.kind !== 'user' || (taken.get(index) ?? 0) >= occurrences(turn.text, wait.text)) continue;
      const at = Date.parse(turn.at);
      if (!Number.isNaN(at) && at < wait.sentAt - SENT_SKEW_MS) continue;
      wait.index = index;
      taken.set(index, (taken.get(index) ?? 0) + 1);
      break;
    }
  }
}

/**
 * Every `FailureKind`: what a failed start may tell its caller, a closed set like `noticeLine`'s. A
 * record, so a kind added to the type and not here fails to compile.
 */
const FAILURE_KINDS: Readonly<Record<FailureKind, true>> = {
  auth: true,
  model: true,
  quota: true,
  'rate-limit': true,
  denied: true,
  unsupported: true,
  'not-installed': true,
  runtime: true,
  arch: true,
  key: true,
  memory: true,
  folder: true,
  start: true,
};

/** `text` when it is the name of a failure, else `null`: nothing else out of a record gets into a notice. */
export function failureKindNamed(text: string | null | undefined): FailureKind | null {
  return typeof text === 'string' && Object.hasOwn(FAILURE_KINDS, text) ? (text as FailureKind) : null;
}

/** Why a message has no answer coming: its target's agent never had it. */
export interface Lost {
  readonly state: 'missed' | 'stopped';
  /** Of a missed one; `null`: not known. */
  readonly why: FailureKind | null;
}

/** What the record says of the message in line `index`; `null`: nothing that would mean that it was lost. */
export function lostAt(turns: readonly TranscriptEntry[], index: number): Lost | null {
  const state = undelivered(turns).find((one) => one.index === index)?.state;
  if (state !== 'missed' && state !== 'stopped') return null;
  const at = turns[index]!.at;
  const said = turns.filter((one) => one.delivery?.state === state && one.delivery.of.includes(at)).at(-1);
  return { state, why: state === 'missed' ? failureKindNamed(said?.delivery?.why) : null };
}

/** Bookkeeping (`system`, `host`) is no sign that an agent had the message before it. */
const isNews = ({ kind }: TranscriptEntry): boolean => kind !== 'system' && kind !== 'host';

/** The same for the last message, as long as nothing came after it. */
export function lostAtEnd(turns: readonly TranscriptEntry[]): Lost | null {
  const last = turns.map(isNews).lastIndexOf(true);
  return turns[last]?.kind === 'user' ? lostAt(turns, last) : null;
}

/** The person has a button for it, an agent that holds the session has none: it can do the same itself. */
export const FOLDER_WAY_ON =
  'It can go on with everything it knows: create the folder again (empty, or as the git worktree it was) and send it a message that says what is in the folder now and that its earlier files may be missing.';

/** Why, as a whole sentence for the sender. */
export function lostReason({ state, why }: Lost): string {
  if (state === 'stopped') return 'it was stopped before the message reached its agent.';
  if (why === 'folder')
    return `its folder is no longer there, so its agent was not started. ${FOLDER_WAY_ON}`;
  return `the message never reached its agent${why === null ? '' : ` (${why})`}. It is not sent again by itself.`;
}

interface Sent {
  /** The sender, as the desk's holder key. */
  key: string;
  readonly text: string;
  readonly sentAt: number;
  /** It had to wait for a turn, so nobody can say by when it is there. */
  readonly queued: boolean;
}

/** The messages whose arrival nobody has seen yet, by target. In memory only. */
export class SentMessages {
  readonly #byTarget = new Map<string, Sent[]>();

  add(target: string, sent: Sent): void {
    this.#byTarget.set(target, [...(this.#byTarget.get(target) ?? []), sent]);
  }

  get targets(): string[] {
    return [...this.#byTarget.keys()];
  }

  /** `id` is gone. */
  forget(id: string): void {
    this.#byTarget.delete(id);
  }

  /** The sender `from` was started over and is `to` now. The old conversation of a target is past. */
  moved(from: string, to: string): void {
    this.forget(from);
    for (const list of this.#byTarget.values()) for (const one of list) if (one.key === from) one.key = to;
  }

  /**
   * Look at the messages to `target`, which does nothing now. Those with an answer are forgotten, the lost ones too,
   * and returned with their sender. `ending` is the end of its record and `whole` all of it, read only when a
   * message is long overdue.
   */
  settle(
    target: string,
    now: number,
    ending: () => readonly TranscriptEntry[],
    whole: () => readonly TranscriptEntry[],
  ): { readonly key: string; readonly lost: Lost }[] {
    const sent = this.#byTarget.get(target);
    if (sent === undefined) return [];
    const out: { key: string; lost: Lost }[] = [];
    let turns = ending();
    let placed = sent.map(({ text, sentAt }): Placeable => ({ text, sentAt, from: 0 }));
    placeMessages(placed, turns);
    const isDue = (one: Sent): boolean => !one.queued && now - one.sentAt > LOST_AFTER_MS;
    if (sent.some((one, at) => placed[at]!.index === undefined && isDue(one))) {
      turns = whole();
      placed = placed.map(({ text, sentAt, from }) => ({ text, sentAt, from }));
      placeMessages(placed, turns);
    }
    const left = sent.filter((one, at) => {
      const { index } = placed[at]!;
      const lost =
        index !== undefined
          ? lostAt(turns, index)
          : isDue(one)
            ? { state: 'missed' as const, why: null }
            : null;
      if (lost !== null) out.push({ key: one.key, lost });
      return lost === null && (index === undefined || !turns.slice(index + 1).some(isNews));
    });
    if (left.length > 0) this.#byTarget.set(target, left);
    else this.#byTarget.delete(target);
    return out;
  }
}
