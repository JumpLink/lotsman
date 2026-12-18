/**
 * An agent asks the person a question and waits for the answer (ADR 0032, plan 2.7).
 *
 * The tool (`lotsman_ask_person`) runs in `lotsman mcp`; the window shows the question as a card in the
 * asking chat and publishes it to the question store as a `reply` question, so `listen` mirrors it to
 * paired devices. This file holds what does not depend on GTK or a process: reading the tool's
 * arguments, the text other devices are shown, reading an answer, and the result the agent gets.
 *
 * **Fail closed.** No answer is a "not answered" result that says so, never a guessed one: no default
 * choice, no first option, no timeout that picks. Only a person answers; no session tool does (ADR 0014).
 *
 * The result texts are for a model, in English and not translated, like the tool descriptions.
 */

import { isOpen, type Question } from './question.ts';

export const MAX_ASK_QUESTION = 2_000;
export const MAX_ASK_CONTEXT = 4_000;
export const MAX_ASK_CHOICES = 6;
export const MAX_ASK_CHOICE = 200;

export interface PersonAsk {
  readonly question: string;
  /** Offered answers; the person may always type a free-text answer instead. */
  readonly choices: readonly string[];
  readonly context: string | null;
}

/** The tool's arguments, checked. Throws a sentence for the agent on anything malformed. */
export function parsePersonAsk(args: Readonly<Record<string, unknown>>): PersonAsk {
  const unknown = Object.keys(args).find((key) => !['question', 'choices', 'context'].includes(key));
  if (unknown !== undefined) throw new Error(`unknown argument "${unknown}"`);
  const question = args['question'];
  if (typeof question !== 'string' || question.trim() === '')
    throw new Error('"question" must be non-empty text');
  if (question.length > MAX_ASK_QUESTION)
    throw new Error(`"question" is longer than ${MAX_ASK_QUESTION} characters`);
  const context = args['context'];
  if (context !== undefined && typeof context !== 'string') throw new Error('"context" must be text');
  if (typeof context === 'string' && context.length > MAX_ASK_CONTEXT)
    throw new Error(`"context" is longer than ${MAX_ASK_CONTEXT} characters`);
  const given = args['choices'] ?? [];
  if (!Array.isArray(given)) throw new Error('"choices" must be a list of text');
  if (given.length > MAX_ASK_CHOICES) throw new Error(`at most ${MAX_ASK_CHOICES} choices`);
  const choices: string[] = [];
  for (const choice of given) {
    if (typeof choice !== 'string' || choice.trim() === '')
      throw new Error('every choice must be non-empty text');
    if (choice.length > MAX_ASK_CHOICE)
      throw new Error(`a choice is longer than ${MAX_ASK_CHOICE} characters`);
    if (choices.includes(choice.trim())) throw new Error(`the choice "${choice.trim()}" is given twice`);
    choices.push(choice.trim());
  }
  return {
    question: question.trim(),
    choices,
    context: typeof context === 'string' && context.trim() !== '' ? context.trim() : null,
  };
}

/** What other devices are shown: the question, its context, and the choices numbered. */
export function personAskText(ask: PersonAsk): string {
  const lines = [ask.question];
  if (ask.context !== null) lines.push('', ask.context);
  if (ask.choices.length > 0) {
    lines.push('');
    ask.choices.forEach((choice, index) => lines.push(`${index + 1}. ${choice}`));
  }
  return lines.join('\n');
}

export interface AskAnswer {
  readonly text: string;
  /** Whether `text` is one of the offered choices. */
  readonly choice: boolean;
}

/**
 * An answer typed on another device: a choice's number (`2`) or its exact words (any case) pick that
 * choice; anything else is the person's own text. Empty is no answer (`null`).
 */
export function readAskAnswer(ask: Pick<PersonAsk, 'choices'>, text: string): AskAnswer | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const number = /^#?(\d{1,2})[.)]?$/.exec(trimmed);
  if (number) {
    const choice = ask.choices[Number(number[1]) - 1];
    if (choice !== undefined) return { text: choice, choice: true };
  }
  const named = ask.choices.find((choice) => choice.toLowerCase() === trimmed.toLowerCase());
  return named !== undefined ? { text: named, choice: true } : { text: trimmed, choice: false };
}

export type PersonAskOutcome =
  | { readonly kind: 'answered'; readonly answer: AskAnswer; readonly where: string | null }
  | { readonly kind: 'not-answered'; readonly why: string };

/** The tool's result: the answer, or a plain "not answered" that tells the agent not to guess. */
export function askResult(outcome: PersonAskOutcome): { text: string; data: Record<string, unknown> } {
  if (outcome.kind === 'not-answered')
    return {
      text:
        `Not answered: ${outcome.why}. The person gave no answer; do not assume one. Continue without ` +
        'it, or ask again later.',
      data: { status: 'not_answered', reason: outcome.why },
    };
  const { answer, where } = outcome;
  const how = answer.choice ? 'chose' : 'answered';
  return {
    text: `The person ${how}${where ? ` (on ${where})` : ''}:\n${answer.text}`,
    data: {
      status: 'answered',
      answer: answer.text,
      choice: answer.choice,
      ...(where ? { device: where } : {}),
    },
  };
}

/** An ask asked on another device, mirrored here: its local id, the origin's id, and what to show. */
export interface MirrorAsk {
  readonly id: string;
  readonly origin: string;
  readonly ask: PersonAsk;
}

/**
 * The open `lotsman_ask_person` mirrors of one remote session (#358). The origin's card lives in the
 * origin's window chat, not in the session its host runs, so a viewer's tunnel never carries it: the
 * page shows these from the question store instead, and an answer goes back through the mirror.
 */
export function mirrorAsks(
  questions: readonly Question[],
  device: string,
  sessionId: string,
  now: Date,
): MirrorAsk[] {
  const out: MirrorAsk[] = [];
  for (const question of questions) {
    const card = question.card;
    if (!question.origin || question.origin.device !== device || question.sessionId !== sessionId) continue;
    if (card?.kind !== 'ask' || !isOpen(question, now)) continue;
    out.push({
      id: question.id,
      origin: question.origin.id,
      ask: { question: card.question, choices: [...card.choices], context: card.context },
    });
  }
  return out;
}
