/**
 * What an agent wants, in the person's words: one wording for the spoken question (`spoken-question.ts`), the
 * sidebar's row and its notification (`questions/remote-view.ts`), and the text of a question that has no card.
 *
 * `wantsLine` only points at a card, which shows the rest. `callText` is where a question may be answered without
 * one, so it holds every field of the call in full (ADR 0002, point 8): readable, but nothing left out.
 *
 * Pure: no widget.
 */

import { _ } from './i18n.ts';
import { questionLine } from './questions/question-line.ts';

/** One sentence for the kind of the call. An unknown kind asks for "a permission". */
export function wantsSentence(kind: string): string {
  switch (kind) {
    case 'read':
      return _('The agent wants to read a file.');
    case 'edit':
      return _('The agent wants to change a file.');
    case 'execute':
      return _('The agent wants to run a command.');
    case 'fetch':
      return _('The agent wants something from the internet.');
    case 'delete':
      return _('The agent wants to delete something.');
    default:
      return _('The agent asks for a permission.');
  }
}

/** The call as the card names it: its title, and the first file when the title does not have it. */
export interface NamedCall {
  readonly tool: string;
  readonly kind: string;
  readonly locations: readonly string[];
}

/** `The agent wants to run a command: Publish the website`. One line, for a place that leads to the card. */
export function wantsLine(call: NamedCall): string {
  const file = call.locations[0]?.replace(/:\d+$/u, '').split(/[/\\]/u).pop() ?? '';
  return questionLine([named(call), file]);
}

/** Every field of the call, one per line. `input` is the raw input: a value, or the JSON text of one. */
export function callText(
  call: NamedCall & { readonly input: unknown; readonly changes: string | null },
): string {
  const lines = [named(call), ...call.locations.map(indented)];
  if (call.input !== undefined && call.input !== null) lines.push(...inputLines(call.input));
  if (call.changes !== null) lines.push(call.changes);
  return lines.join('\n');
}

function named(call: NamedCall): string {
  return `${wantsSentence(call.kind).replace(/\.$/u, '')}: ${indented(call.tool)}`;
}

function inputLines(input: unknown): string[] {
  const value = typeof input === 'string' ? parsed(input) : input;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [shown(value)];
  const record = value as Record<string, unknown>;
  return Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${indented(key)}: ${shown(record[key])}`);
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function shown(value: unknown): string {
  return indented(typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null'));
}

/** A line break inside a value must not look like the next field. */
function indented(text: string): string {
  return text.replace(/\r\n?|\n/gu, '\n    ');
}
