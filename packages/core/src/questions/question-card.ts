/**
 * What a question's card shows, as data that can cross to another device (ADR 0034 §4).
 *
 * The origin's window publishes a permission request or a `lotsman_ask_person` question with its card;
 * `q.open` carries it; the viewer draws it with the same `buildPermissionCard` / `buildAskCard` as the
 * origin. A remote yes is `allow_once` on the origin (ADR 0030), so the `*_always` options are dropped
 * here, before the card leaves the device: the remote card cannot offer more than the origin grants.
 *
 * Pure: no widget.
 */

import type { PermissionQuestion, PermissionView } from '../permission.ts';
import type { PersonAsk } from './person-ask.ts';

/** One answer a remote permission card offers. Only the once-kinds: see the module comment. */
export interface CardOption {
  readonly optionId: string;
  readonly kind: 'allow_once' | 'reject_once';
  readonly name: string;
}

export type QuestionCard =
  | {
      readonly kind: 'permission';
      readonly tool: string;
      readonly toolKind: string;
      readonly locations: readonly string[];
      /** The raw input, capped; `null` when the agent sent none. */
      readonly input: string | null;
      readonly options: readonly CardOption[];
    }
  | {
      readonly kind: 'ask';
      readonly question: string;
      readonly choices: readonly string[];
      readonly context: string | null;
    };

/** The longest raw input a card carries; the origin's own card caps its scroller the same way. */
export const CARD_INPUT_MAX = 4_000;
const TEXT_MAX = 2_000;
const LIST_MAX = 8;

const cap = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export function permissionCard(view: PermissionView): QuestionCard {
  const options: CardOption[] = [];
  for (const option of view.options) {
    if (option.kind !== 'allow_once' && option.kind !== 'reject_once') continue;
    options.push({ optionId: option.optionId, kind: option.kind, name: cap(option.name, 200) });
  }
  return {
    kind: 'permission',
    tool: cap(view.tool, 200),
    toolKind: cap(view.kind, 40),
    locations: view.locations.slice(0, LIST_MAX).map((line) => cap(line, 500)),
    input: view.rawInput === null ? null : cap(view.rawInput, CARD_INPUT_MAX),
    options,
  };
}

export function askCard(ask: PersonAsk): QuestionCard {
  return {
    kind: 'ask',
    question: cap(ask.question, TEXT_MAX),
    choices: ask.choices.slice(0, 6).map((choice) => cap(choice, 200)),
    context: ask.context === null ? null : cap(ask.context, TEXT_MAX),
  };
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max + 1;
const isTextList = (value: unknown, max: number, count: number): value is string[] =>
  Array.isArray(value) && value.length <= count && value.every((item) => isText(item, max));

/** Read a card from the wire; anything malformed is `null` (the question then has no card). */
export function parseQuestionCard(value: unknown): QuestionCard | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['kind'] === 'ask') {
    if (!isText(v['question'], TEXT_MAX) || !isTextList(v['choices'], 201, 6)) return null;
    const context = v['context'];
    if (context !== null && !isText(context, TEXT_MAX)) return null;
    return { kind: 'ask', question: v['question'], choices: [...v['choices']], context };
  }
  if (v['kind'] !== 'permission') return null;
  if (!isText(v['tool'], 201) || !isText(v['toolKind'], 41)) return null;
  if (!isTextList(v['locations'], 501, LIST_MAX)) return null;
  const input = v['input'];
  if (input !== null && !isText(input, CARD_INPUT_MAX + 1)) return null;
  const raw = v['options'];
  if (!Array.isArray(raw) || raw.length > 4) return null;
  const options: CardOption[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null;
    const o = item as Record<string, unknown>;
    // An `*_always` from the wire is dropped, not trusted: the card never offers more than once.
    if (o['kind'] !== 'allow_once' && o['kind'] !== 'reject_once') continue;
    if (!isText(o['optionId'], 200) || !isText(o['name'], 201)) return null;
    options.push({ optionId: o['optionId'], kind: o['kind'], name: o['name'] });
  }
  return {
    kind: 'permission',
    tool: v['tool'],
    toolKind: v['toolKind'],
    locations: [...v['locations']],
    input,
    options,
  };
}

/** The question `buildPermissionCard` draws for a remote permission card. */
export function cardPermissionQuestion(
  id: string,
  card: QuestionCard & { kind: 'permission' },
): PermissionQuestion {
  return {
    id,
    view: {
      tool: card.tool,
      kind: card.toolKind,
      locations: [...card.locations],
      rawInput: card.input,
      options: card.options.map((option) => ({ ...option })),
    },
  };
}

/** The ask `buildAskCard` draws for a remote `lotsman_ask_person` card. */
export function cardAsk(card: QuestionCard & { kind: 'ask' }): PersonAsk {
  return { question: card.question, choices: [...card.choices], context: card.context };
}

/** What a click on a remote permission card sends: a yes for the allow, a no for anything else. */
export function cardAnswer(
  card: QuestionCard & { kind: 'permission' },
  optionId: string | null,
): 'yes' | 'no' {
  return card.options.some((option) => option.optionId === optionId && option.kind === 'allow_once')
    ? 'yes'
    : 'no';
}
