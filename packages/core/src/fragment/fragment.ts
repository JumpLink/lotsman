/**
 * A fragment: data an agent puts into the chat, drawn by us with native widgets (ADR 0065).
 *
 * **Data only.** There is no code, no markup, no picture and no address that loads by itself in it, and it
 * gives nobody a right. **Taken whole or not at all**: a table without the column it was about, or later a
 * form without a field, would say something the agent did not mean.
 *
 * **A text first.** `fragmentText` says the whole fragment as Markdown. It is what is copied, searched, told
 * in a terminal, and shown by a version that does not know the kind, and it is made of the same data as the
 * widgets, so the two cannot disagree.
 *
 * What `checkFragment` says about a mistake is for a model, in English and not translated.
 */

import {
  BLOCK_KIND_NAMES,
  BLOCKS_MAX,
  blockFormat,
  blockText,
  isAnswerable,
  literalMarkdown,
  readBlock,
} from './blocks.ts';
import type { BlockKind, FragmentBlock } from './blocks.ts';
import { Checker } from './checker.ts';

/** UTF-8 bytes of JSON. */
export const FRAGMENT_BYTES_MAX = 16 * 1024;
const TITLE_MAX = 100;
const SUMMARY_MAX = 500;
/** What a stored fragment says it is. A reader that finds another one shows the text of its line. */
const FRAGMENT_VERSION = 1;

export interface Fragment {
  readonly v: typeof FRAGMENT_VERSION;
  readonly title: string;
  /** What the person should take from it, in a sentence or two. It is what is read aloud. */
  readonly summary: string;
  readonly blocks: readonly FragmentBlock[];
}

export type FragmentCheck =
  | { readonly ok: true; readonly fragment: Fragment }
  | {
      readonly ok: false;
      readonly problems: readonly string[];
      /** The kinds something is wrong with, for `fragmentFormat`. Empty: it is not about a kind. */
      readonly kinds: readonly BlockKind[];
    };

function tooLarge(value: unknown): string | null {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return 'cannot be read as JSON';
  }
  const bytes = new TextEncoder().encode(json ?? '').length;
  return bytes > FRAGMENT_BYTES_MAX
    ? `has ${bytes} bytes of JSON, at most ${FRAGMENT_BYTES_MAX} are possible: show less, or in two parts`
    : null;
}

/** What an agent wrote, as a fragment or as a list of what is wrong with it. Never throws. */
export function checkFragment(value: unknown): FragmentCheck {
  const checker = new Checker();
  const large = tooLarge(value);
  // Before anything else looks into it.
  if (large !== null) return { ok: false, problems: [large], kinds: [] };
  const found = checker.fields(value, '', ['title', 'summary', 'blocks']) ?? {};
  const title = checker.line(found['title'], 'title', TITLE_MAX);
  const summary = checker.line(found['summary'], 'summary', SUMMARY_MAX);
  const wrong = new Set<BlockKind>();
  const blocks = checker.list(found['blocks'], 'blocks', BLOCKS_MAX, (item, path) => {
    const before = checker.problems.length;
    const { kind, block } = readBlock(checker, item, path);
    if (kind !== null && checker.problems.length > before) wrong.add(kind);
    return block;
  });
  if (blocks.filter((block) => block !== null && isAnswerable(block)).length > 1)
    checker.problem('blocks', 'only one block to answer with is possible: ask one thing at a time');
  if (checker.problems.length > 0) return { ok: false, problems: checker.problems, kinds: [...wrong] };
  return {
    ok: true,
    fragment: { v: FRAGMENT_VERSION, title, summary, blocks: blocks.filter((block) => block !== null) },
  };
}

/** A fragment from a transcript or another device, checked like a new one. `null`: show the line's text. */
export function readFragment(value: unknown): Fragment | null {
  if (typeof value !== 'object' || value === null) return null;
  const { v, ...rest } = value as Record<string, unknown>;
  if (v !== FRAGMENT_VERSION) return null;
  const check = checkFragment(rest);
  return check.ok ? check.fragment : null;
}

/** The whole fragment as Markdown. */
export function fragmentText({ title, summary, blocks }: Fragment): string {
  return [`**${literalMarkdown(title)}**`, literalMarkdown(summary), ...blocks.map(blockText)].join('\n\n');
}

/** How a fragment is written, for the agent: the frame, and the blocks of `kinds`. */
export function fragmentFormat(kinds: readonly BlockKind[] = BLOCK_KIND_NAMES): string {
  return [
    `{"title":"…","summary":"…","blocks":[…]}: title at most ${TITLE_MAX} characters, summary at most ${SUMMARY_MAX} ` +
      `(what the person should take from it; it is what is read aloud), 1 to ${BLOCKS_MAX} blocks of these kinds:`,
    ...kinds.map((kind) => `- ${blockFormat(kind)}`),
  ].join('\n');
}

/** What is wrong, with the format of what it is wrong with. */
export function fragmentProblems({
  problems,
  kinds,
}: Pick<Extract<FragmentCheck, { ok: false }>, 'problems' | 'kinds'>): string {
  return [
    'Nothing was shown. What is wrong:',
    ...problems.map((problem) => `- ${problem}`),
    '',
    fragmentFormat(kinds.length > 0 ? kinds : BLOCK_KIND_NAMES),
  ].join('\n');
}
