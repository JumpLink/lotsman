/**
 * The person's answer to a fragment (ADR 0065 point 4): an ordinary message of theirs, with a note on its line that
 * says which fragment it answers.
 *
 * **The message says all of it.** The note is for us, to draw the fragment as answered; the agent gets the words and
 * nothing beside them. So a note that does not fit its words is worth nothing, whoever sent it.
 *
 * **It is never an approval.** It answers no question of an agent's tool and none of Lotsman's own.
 *
 * Pure: no `gi://`, no store.
 */

import type { FragmentAnswer, TranscriptEntry } from '@lotsman/session';

import { foldDelivery, type DeliveryMarks } from '../delivery.ts';
import { _ } from '../i18n.ts';
import { isAnswerable } from './blocks.ts';
import { fillsForm, formAnswer } from './form.ts';
import { fitsSliders, slidersAnswer } from './sliders.ts';
import { readFragment, type Fragment } from './fragment.ts';

export type FragmentAnswers = ReadonlyMap<string, readonly string[]>;

/** The fragment was answered already, here or on another device. Nothing was recorded or sent. */
export class FragmentAnsweredError extends Error {
  /** Travels over the host's link, where the class does not. */
  readonly code = 'answered';

  constructor() {
    super(_('This was answered already, so nothing was sent.'));
    this.name = 'FragmentAnsweredError';
  }
}

/**
 * The message for `values`. The title is quoted first, so it cannot begin with a slash command or a line that says
 * who wrote the message. Of a form each field has a line, also one that was left empty, and
 * of sliders each value and each result.
 */
export function answerText(
  { title, blocks }: Pick<Fragment, 'title' | 'blocks'>,
  values: readonly string[],
): string {
  const block = blocks.find(isAnswerable);
  if (block?.kind === 'form') return `"${title}":\n${formAnswer(block, values)}`;
  if (block?.kind === 'sliders') return `"${title}":\n${slidersAnswer(block, values)}`;
  return `"${title}": ${values.join(', ')}`;
}

/** Whether `values` is something the person can answer `fragment` with. */
function answers(fragment: Fragment, values: readonly string[]): boolean {
  const block = fragment.blocks.find(isAnswerable);
  if (block?.kind === 'form') return fillsForm(block, values);
  if (block?.kind === 'sliders') return fitsSliders(block, values);
  return block !== undefined && values.length === 1 && block.items.includes(values[0]!);
}

/**
 * What was answered, by the id of the fragment. Not one whose message went back to the entry: the person has the
 * words again, and has said nothing yet. One that did not reach the agent stays, since it can be sent again.
 */
export function answeredIn(lines: Iterable<TranscriptEntry>, marks: DeliveryMarks): FragmentAnswers {
  const answered = new Map<string, readonly string[]>();
  for (const { kind, at, answers: answer } of lines)
    if (kind === 'user' && answer !== undefined && marks.get(at)?.state !== 'returned')
      answered.set(answer.fragment, answer.values);
  return answered;
}

/**
 * What a session may note of `answer` on the line of `text`, `null` for nothing: the fragment is not on its record,
 * or it does not offer these words. The caller may be a device, so its word is not enough.
 *
 * Throws `FragmentAnsweredError` when it is answered.
 */
export function checkedAnswer(
  turns: readonly TranscriptEntry[],
  answer: FragmentAnswer | null,
  text: string,
): FragmentAnswer | null {
  if (answer === null) return null;
  const line = turns.find((entry) => entry.fragment?.id === answer.fragment);
  const fragment = line?.fragment === undefined ? null : readFragment(line.fragment.data);
  if (fragment === null || !answers(fragment, answer.values)) return null;
  if (text !== answerText(fragment, answer.values)) return null;
  const marks = new Map() as DeliveryMarks;
  for (const { delivery } of turns) foldDelivery(marks, delivery);
  if (answeredIn(turns, marks).has(answer.fragment)) throw new FragmentAnsweredError();
  return { fragment: answer.fragment, values: [...answer.values] };
}

/** An answer as it came over a link, or `null` when it is none. */
export function readAnswer(value: unknown): FragmentAnswer | null {
  if (typeof value !== 'object' || value === null) return null;
  const { fragment, values } = value as Record<string, unknown>;
  if (typeof fragment !== 'string' || fragment.length > ANSWER_ID_MAX) return null;
  if (!Array.isArray(values) || values.length === 0 || values.length > ANSWER_VALUES_MAX) return null;
  if (!values.every((one) => typeof one === 'string' && one.length <= ANSWER_VALUE_MAX)) return null;
  return { fragment, values: values as string[] };
}

/** As much as a line of the wire takes. A form has a value for each field. */
const ANSWER_ID_MAX = 300;
const ANSWER_VALUES_MAX = 12;
const ANSWER_VALUE_MAX = 2_000;
