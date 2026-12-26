/**
 * Messages of the person that never reached the agent: what the record says about them, and which go out
 * with the next turn.
 *
 * **A message is on record before it is sent** (`AgentSession.prompt`), so a start that failed left it in
 * the transcript looking like any other. A later `system` line says what became of it (`Delivery`), because
 * a transcript is only appended to; the newest line about a message counts. A rewind cuts such a line like
 * every other, and the message is undelivered again without anybody having to undo a thing.
 *
 * **Nothing old goes out by itself.** The surface names the messages to send along, and does that only for
 * an act of the person's: a message they wrote or a tap on "Send again".
 *
 * Pure: no `gi://`, no store.
 */

import type { SessionId } from '@lotsman/acp/types';
import type { Delivery, EntryKind, TranscriptEntry, TurnFailure } from '@lotsman/session';

import { _, _n, fmt } from './i18n.ts';
import { parseOrigin } from './origin-line.ts';
import { SENT_AGAIN_LINE } from './steering.ts';
import { pictureCount } from './turn-failure.ts';

export type DeliveryState = 'missed' | 'stopped' | 'returned' | 'unanswered' | 'sent';

/** A message without an answer that can go out again. */
export interface Undelivered {
  /** Where its line is among those it was read from. */
  readonly index: number;
  /** The `at` of its line, which names it. */
  readonly at: string;
  readonly text: string;
  /** How many pictures it had. The record has previews only. */
  readonly pictures: number;
  readonly state: Exclude<DeliveryState, 'sent'>;
  /** Messages with the same one were to go out together, or are all at the end without an answer. */
  readonly group: string;
}

const TEXT: Readonly<Record<DeliveryState, string>> = {
  missed: 'not delivered: the message never reached the agent',
  stopped: 'not delivered: stopped before the message was sent',
  returned: 'not delivered: the message went back to the entry',
  unanswered: 'no answer on record: the agent may not have had the message',
  sent: 'the earlier messages went out with this one',
};

/**
 * The line that says `state` of the messages `of`. `ownTurn`: they were sent without a new message, so no line
 * of the person's stands for that turn (`rewind.ts` reads the text for it, as for a steered message). `why`: the kind
 * of the failure, for whoever wrote it and does not see the chat.
 */
export function deliveryEntry(
  state: DeliveryState,
  of: readonly string[],
  at: string,
  sessionId?: SessionId,
  ownTurn = false,
  why?: string,
): TranscriptEntry {
  const text = ownTurn ? SENT_AGAIN_LINE : TEXT[state];
  const delivery = { of: [...of], state, ...(why === undefined ? {} : { why }) };
  return { kind: 'system', text, at, ...(sessionId ? { sessionId } : {}), delivery };
}

/** Whether a line only marks a message and is no row of its own. */
export function marksOnly(entry: TranscriptEntry): boolean {
  return entry.delivery !== undefined && OPEN.has(entry.delivery.state);
}

const OPEN: ReadonlySet<string> = new Set(['missed', 'stopped', 'returned', 'unanswered']);

/** What is known about each message, by the `at` of its line. */
export type DeliveryMarks = Map<string, { readonly state: DeliveryState; readonly group: string }>;

const TAIL = 'tail';

/** Fold one line into what is known about each message. An unknown state changes nothing. */
export function foldDelivery(marks: DeliveryMarks, delivery: Delivery | undefined): void {
  if (delivery === undefined || (delivery.state !== 'sent' && !OPEN.has(delivery.state))) return;
  const mark = { state: delivery.state as DeliveryState, group: delivery.of[0] ?? '' };
  for (const at of delivery.of) marks.set(at, mark);
}

/** What the rule below reads of a line; a projected row has it as well. */
interface Line {
  readonly kind: EntryKind;
  readonly failure?: TurnFailure;
}

/** A slash command goes alone: joined with other words it is no command any more. */
export function isCommandText(text: string): boolean {
  return text.trimStart().startsWith('/');
}

/**
 * The messages of `lines` that can go out again, in their order. `atRest`: no turn runs, so last messages
 * with nothing after them have no answer coming. A command among those is left out: it may have nothing to say.
 */
export function undeliveredIn(
  lines: readonly (TranscriptEntry & Line)[],
  marks: DeliveryMarks,
  atRest = true,
): Undelivered[] {
  let tail = lines.length;
  if (atRest)
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]!;
      if (line.failure !== undefined || (line.kind !== 'user' && line.kind !== 'system')) break;
      if (line.kind === 'user' && line.prompt !== true) break;
      tail = index;
    }
  const out: Undelivered[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'user') continue;
    const mark = marks.get(line.at);
    const what = { index, at: line.at, text: line.text, pictures: pictureCount(line) };
    if (mark !== undefined && mark.state !== 'sent')
      out.push({ ...what, state: mark.state, group: mark.group });
    else if (index >= tail && !isCommandText(line.text))
      out.push({ ...what, state: 'unanswered', group: TAIL });
  }
  return out;
}

export function undelivered(turns: readonly TranscriptEntry[]): Undelivered[] {
  const marks = new Map() as DeliveryMarks;
  for (const entry of turns) foldDelivery(marks, entry.delivery);
  return undeliveredIn(turns, marks);
}

/**
 * Whether a message goes out with the person's next one. Not one the person stopped, one that may have been
 * read, a command, or one another session wrote: its sender was told, and may have sent it again.
 */
export function goesAlong(one: Undelivered): boolean {
  return one.state === 'missed' && !isCommandText(one.text) && parseOrigin(one.text) === null;
}

/** What goes out when the person has the chat go on: what `goesAlong`, and theirs at the end without an answer. */
export function waitingToGoOn(all: readonly Undelivered[]): Undelivered[] {
  return all.filter((one) => goesAlong(one) || (one.group === TAIL && parseOrigin(one.text) === null));
}

/**
 * What a tap on "Send again" sends: that message with everything `goesAlong` takes, in order, and the ones
 * without an answer it belongs together with.
 */
export function sentTogether(all: readonly Undelivered[], at: string): Undelivered[] {
  const tapped = all.find((one) => one.at === at);
  if (tapped === undefined) return [];
  if (isCommandText(tapped.text)) return [tapped];
  const together = (one: Undelivered): boolean =>
    tapped.state === 'unanswered' && one.state === 'unanswered' && one.group === tapped.group;
  return all.filter((one) => one === tapped || goesAlong(one) || together(one));
}

/**
 * The messages `ats` names, as a session may send them with `body`: only ones its own record has as
 * undelivered, and a command only alone. The caller may be a device, so its word is not enough.
 */
export function sendable(
  turns: readonly TranscriptEntry[],
  ats: readonly string[],
  body: string,
): Undelivered[] {
  if (ats.length === 0) return [];
  const named = undelivered(turns).filter((one) => ats.includes(one.at));
  if (named.length === 1 && body === '') return named;
  return isCommandText(body) ? [] : named.filter((one) => !isCommandText(one.text));
}

/** The person's messages at the end of `turns` that have no answer and no mark. */
export function unansweredAtEnd(turns: readonly TranscriptEntry[]): string[] {
  return undelivered(turns)
    .filter((one) => one.group === TAIL)
    .map((one) => one.at);
}

/** The mark under a message. */
export function deliveryLabel(state: Undelivered['state']): string {
  return state === 'unanswered' ? _('Not answered') : _('Not delivered');
}

/** The note in the pane for a turn that took earlier messages along. */
export function sentNowNote(count: number): string {
  return fmt(
    _n('The earlier message has now been sent.', 'The {count} earlier messages have now been sent.', count),
    { count: String(count) },
  );
}
