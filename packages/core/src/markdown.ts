/**
 * An agent's Markdown as blocks a surface can draw, each with Pango markup whose every agent byte was
 * escaped first.
 *
 * **Escape first, then add tags.** Agent text is data: `a < b`, `Array<T>` and a bare `&` are normal
 * in an answer, and Pango refuses a string it cannot parse by rendering nothing. So every character
 * the agent sent goes through `escapeMarkup` before any tag exists, and the only `<` in the result
 * are ones this file wrote. A link's address is the one agent string that lands inside an attribute;
 * it is accepted only for `http(s)` and escaped for attributes.
 *
 * **Blocks, because one label cannot hold them.** A table, a hanging indent and code that scrolls
 * sideways are layout, and Pango markup has no layout. Paragraphs that follow each other stay one
 * block (up to `RUN_MAX`), so a selection still runs across them.
 *
 * **Never throws and never returns broken markup.** Each piece is checked for balanced tags and falls
 * back to its plain escaped text if a nesting case slipped through; a marker that never closes stays
 * literal. Nothing the agent wrote is dropped: a table row with too many cells keeps them in its last.
 *
 * **A streamed answer** passes `streaming`: the unfinished end that would change its shape with the
 * next characters (a table's header before its delimiter line, half a row, a lone `-`) is held back,
 * so raw pipes never flash up. `MarkdownDocument` parses only the end of a growing text again.
 */

export function escapeMarkup(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const escapeAttr = (text: string): string => escapeMarkup(text).replace(/"/g, '&quot;');

/** Placeholder around the number of a span whose content must not be touched by the emphasis rules. */
const HOLD = '\u0000';
const HELD = /\u0000(\d+)\u0000/g;
/** What a link has after its label. The label is looked up from here, so `[[[[` costs nothing. */
const LINK_TARGET = /\]\((https?:\/\/(?:[^\s()\u0000]|\([^\s()\u0000]*\))+)(?:\s+"[^"\n]*")?\)/g;
const ESCAPABLE = /[!-/:-@[-`{-~]/;

/** Inline code's background: a neutral grey at low alpha, which sits on light and dark alike. */
const codeSpan = (code: string): string =>
  `<span background="#808080" background_alpha="14%"><tt>${escapeMarkup(code)}</tt></span>`;

/**
 * Finds the end of code spans: the next run of exactly `length` backticks after `at`, on the same line,
 * or -1. Ask from left to right: it only ever looks forward, so a line full of backticks stays linear.
 */
function codeSpanEnds(text: string): (at: number, length: number) => number {
  const runs = new Map<number, { starts: number[]; next: number }>();
  for (const { 0: ticks, index } of text.matchAll(/`+/g)) {
    const same = runs.get(ticks.length);
    if (same) same.starts.push(index);
    else runs.set(ticks.length, { starts: [index], next: 0 });
  }
  let lineEnd = -1;
  return (at, length) => {
    if (lineEnd < at) {
      const end = text.indexOf('\n', at);
      lineEnd = end < 0 ? text.length : end;
    }
    const same = runs.get(length);
    if (!same) return -1;
    while (same.next < same.starts.length && same.starts[same.next]! < at + length) same.next++;
    const end = same.starts[same.next] ?? -1;
    return end < lineEnd ? end : -1;
  };
}

/** `text` with its backslash escapes and code spans, as markup, held by `hold`. */
function holdLiterals(text: string, hold: (markup: string) => string): string {
  const spanEnd = codeSpanEnds(text);
  const special = /\\|`+/g;
  let out = '';
  let from = 0;
  for (let match = special.exec(text); match; match = special.exec(text)) {
    const at = match.index;
    const length = match[0].length;
    let held: string;
    let end: number;
    if (match[0] === '\\') {
      const escaped = text[at + 1] ?? '';
      if (!ESCAPABLE.test(escaped)) continue;
      held = escapeMarkup(escaped);
      end = at + 2;
    } else {
      const close = spanEnd(at, length);
      if (close < 0) continue;
      const code = text.slice(at + length, close);
      const padded = code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '';
      held = codeSpan(padded ? code.slice(1, -1) : code);
      end = close + length;
    }
    out += text.slice(from, at) + hold(held);
    from = special.lastIndex = end;
  }
  return out + text.slice(from);
}

/** `text` with its http(s) links, as markup, held by `hold`. An image becomes a link to it. */
function holdLinks(text: string, hold: (markup: string) => string): string {
  let out = '';
  let from = 0;
  for (const match of text.matchAll(LINK_TARGET)) {
    // The label starts at the first `[` after whatever ended the text before it.
    const before = text.slice(from, match.index);
    const open = before.indexOf('[', Math.max(before.lastIndexOf(']'), before.lastIndexOf('\n')) + 1);
    if (open < 0 || open === before.length - 1) continue;
    const label = emphasis(escapeMarkup(before.slice(open + 1)));
    out += before.slice(0, before[open - 1] === '!' ? open - 1 : open);
    out += hold(`<a href="${escapeAttr(match[1]!)}">${label}</a>`);
    from = match.index + match[0].length;
  }
  return out + text.slice(from);
}

function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*(?=\S)((?:[^*\n]|\*(?!\*))+?)(?<=\S)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<i>$2</i>')
    .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?![\w])/g, '$1<i>$2</i>')
    .replace(/~~(?=\S)([^~\n]+?)(?<=\S)~~/g, '<s>$1</s>');
}

/** Whether every tag this file can write opens and closes in order. */
function balanced(markup: string): boolean {
  const stack: string[] = [];
  for (const match of markup.matchAll(/<(\/?)(b|i|s|tt|a|span)\b[^>]*>/g)) {
    if (match[1] === '') stack.push(match[2] ?? '');
    else if (stack.pop() !== match[2]) return false;
  }
  return stack.length === 0;
}

/** One run of text (a paragraph, a cell, a heading) as Pango markup. */
export function inlineMarkup(source: string): string {
  const held: string[] = [];
  const hold = (markup: string): string => `${HOLD}${held.push(markup) - 1}${HOLD}`;
  const clean = source.replace(/\u0000/g, '');
  const text = holdLinks(holdLiterals(clean, hold), hold);
  // A held link's label may hold code of its own, which was held before it: so restore inside out.
  const restore = (markup: string): string =>
    markup.replace(HELD, (_whole, index: string) => restore(held[Number(index)] ?? ''));
  const markup = restore(emphasis(escapeMarkup(text)));
  return balanced(markup) ? markup : escapeMarkup(clean);
}

export type CellAlign = 'start' | 'center' | 'end';

export interface MarkdownListItem {
  /** Nesting, 0 for the outermost list. */
  readonly depth: number;
  /** `•`, the number as the agent wrote it (`3.`, `3)`), or a task's state. */
  readonly marker: string;
  readonly markup: string;
}

interface BlockBase {
  /** Where the block starts in the text (line ends normalised to `\n`). */
  readonly start: number;
  /** The Markdown the block was read from. Equal kind and source mean an equal block. */
  readonly source: string;
}

export type MarkdownBlock = BlockBase &
  (
    | { readonly kind: 'text'; readonly markup: string }
    | { readonly kind: 'heading'; readonly level: number; readonly markup: string }
    | { readonly kind: 'list'; readonly items: readonly MarkdownListItem[] }
    | { readonly kind: 'code'; readonly language: string; readonly text: string }
    | {
        readonly kind: 'table';
        readonly align: readonly CellAlign[];
        /** Cells as Pango markup. Every row has as many as `align`. */
        readonly header: readonly string[];
        readonly rows: readonly (readonly string[])[];
      }
    | { readonly kind: 'quote'; readonly blocks: readonly MarkdownBlock[] }
    | { readonly kind: 'rule' }
  );

export interface MarkdownOptions {
  /** More text is coming: hold back an end whose shape is not decided yet. */
  readonly streaming?: boolean;
}

/** A run of paragraphs starts a new block past this many characters, so a chunk stays cheap to lay out. */
const RUN_MAX = 1200;
const QUOTE_DEPTH_MAX = 4;
/** A table past these is not one to read, and every cell is a widget: what is beyond stays literal text. */
const TABLE_COLUMNS_MAX = 20;
const TABLE_CELLS_MAX = 1000;
/** A streamed line without an outer pipe is held as a possible table line up to this many characters. */
const TABLE_LINE_MAX = 200;

// `[^]*` where a line's rest is taken: `.` stops at U+2028, and the retries would be quadratic.
const FENCE = /^(\s*)(`{3,}(?=[^`]*$)|~{3,})\s*([^]*)$/;
const FENCE_END = /^\s*(`{3,}|~{3,})\s*$/;
const QUOTE = /^\s{0,3}>/;
const HEADING = /^\s{0,3}(#{1,6})\s+([^]*)$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+([^]*)$/;
const TASK = /^\[([ xX])\]\s+([^]*)$/;
const DELIMITER_CELL = /^:?-+:?$/;

/** A heading's text without the `#`s that may close it. */
export function headingText(rest: string): string {
  const text = rest.trimEnd();
  let end = text.length;
  while (text[end - 1] === '#') end--;
  return end < text.length && /\s/.test(text[end - 1] ?? '') ? text.slice(0, end).trimEnd() : text;
}

/** Where the pipes are that divide `row` into cells: not `\|`, and none inside inline code. */
function dividers(row: string): number[] {
  const spanEnd = codeSpanEnds(row);
  const special = /\\[|`]?|`+|\|/g;
  const found: number[] = [];
  for (let match = special.exec(row); match; match = special.exec(row)) {
    if (match[0] === '|') found.push(match.index);
    else if (match[0].startsWith('`')) {
      const end = spanEnd(match.index, match[0].length);
      if (end >= 0) special.lastIndex = end + match[0].length;
    }
  }
  return found;
}

/**
 * The cells of one table row, trimmed. `\|` is a pipe in a cell, and so is one inside inline code.
 */
export function splitTableRow(line: string): string[] {
  const row = line.trim().replace(/^\|/, '');
  const cells: string[] = [];
  let from = 0;
  const add = (end: number): void => {
    cells.push(row.slice(from, end).replace(/\\\|/g, '|').trim());
    from = end + 1;
  };
  for (const at of dividers(row)) add(at);
  // The closing pipe ends the last cell; without one the rest of the line is the last cell.
  if (cells.length === 0 || row.slice(from).trim() !== '') add(row.length);
  return cells;
}

/** The alignments of a table's delimiter line (`|:--|:-:|--:|`), or `null` when the line is none. */
export function tableAlignment(line: string): CellAlign[] | null {
  if (!/^[\s|:-]+$/.test(line) || !line.includes('|') || !line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (!cells.every((cell) => DELIMITER_CELL.test(cell))) return null;
  return cells.map((cell) => {
    if (!cell.endsWith(':')) return 'start';
    return cell.startsWith(':') ? 'center' : 'end';
  });
}

const cellMarkup = (cell: string): string => inlineMarkup(cell.replace(/<br\s*\/?>/gi, '\n'));

/** Exactly `columns` cells: a short row is filled, a long one keeps its rest in the last cell. */
function tableCells(line: string, columns: number): string[] {
  const cells = splitTableRow(line);
  if (cells.length > columns) cells.push(cells.splice(columns - 1).join(' | '));
  while (cells.length < columns) cells.push('');
  return cells.map(cellMarkup);
}

/** The alignments of the table whose header is `lines[index]`, or `null` when none starts there. */
function tableAt(lines: readonly string[], index: number): CellAlign[] | null {
  const header = lines[index] ?? '';
  if (!header.includes('|') || QUOTE.test(header) || ITEM.test(header)) return null;
  const align = tableAlignment(lines[index + 1] ?? '');
  if (align === null) return null;
  const missing = splitTableRow(header).length - align.length;
  // One pipe in a sentence over a one-column delimiter is no table; a miscounted wide one still is.
  if (missing !== 0 && align.length < 2) return null;
  if (align.length + Math.max(0, missing) > TABLE_COLUMNS_MAX) return null;
  for (let n = 0; n < missing; n++) align.push('start');
  return align;
}

/** Whether `lines[index]` starts a block that ends a running paragraph. */
function startsBlock(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? '';
  return (
    FENCE.test(line) ||
    QUOTE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    ITEM.test(line) ||
    tableAt(lines, index) !== null
  );
}

/** The marks of the code block that `lines` end in, or `null` when they do not end in one. */
function fenceLeftOpen(lines: readonly string[]): string | null {
  let fence: string | null = null;
  for (const line of lines) {
    if (fence === null) fence = FENCE.exec(line)?.[2] ?? null;
    else if (closesFence(line, fence)) fence = null;
  }
  return fence;
}

/** What closes the code block `text` ends in, or `null` when there is none: for text that something follows. */
export const openFence = (text: string): string | null => fenceLeftOpen(normalise(text).split('\n'));

/** A last line (trimmed) that is only a marker so far: the next characters tell what it starts. */
const UNDECIDED = /^(?:[-*+_]{1,3}|\d{1,9}[.)]?|#{1,6}|`+|~+|[-*+]\s+\[[ xX]?\]?|[\s|:-]*)$/;

/**
 * Take off a last line whose kind a streamed answer has not decided yet. `true` when it did: the line
 * before it is then complete.
 */
function dropUndecided(lines: string[]): boolean {
  const fence = fenceLeftOpen(lines);
  const last = (lines[lines.length - 1] ?? '').trim();
  // In code only a closing fence still being written matters.
  if (!(fence === null ? UNDECIDED : /^(?:`+|~+)$/).test(last)) return false;
  lines.pop();
  return true;
}

/**
 * Whether a streamed answer's last line, right after a table, may still become its next row. The first
 * cell of a row without an outer pipe arrives as plain text.
 */
const mayBeRow = (line: string): boolean => line.trim() !== '' && line.length <= TABLE_LINE_MAX;

/**
 * Cut a streamed answer's last line at its first divider: it may be the header of a table, which only
 * the line after it tells. The text before the pipe stays, so nothing on screen goes away again, and a
 * long line is a sentence and stays whole.
 */
function cutHeader(lines: string[]): boolean {
  const line = lines[lines.length - 1] ?? '';
  if (QUOTE.test(line) || ITEM.test(line)) return false;
  if (!line.trimStart().startsWith('|') && line.length > TABLE_LINE_MAX) return false;
  const at = line.includes('|') ? dividers(line)[0] : undefined;
  if (at === undefined) return false;
  lines.pop();
  if (line.slice(0, at).trim() !== '') lines.push(line.slice(0, at));
  return true;
}

function closesFence(line: string, fence: string): boolean {
  const end = FENCE_END.exec(line)?.[1];
  return end !== undefined && end[0] === fence[0] && end.length >= fence.length;
}

/**
 * `lines` as blocks. While `streaming`, the end that is not decided yet is taken off `lines` itself, so
 * a block's source is always what the block shows. `complete`: their last line has ended.
 */
function parse(
  lines: string[],
  offset: number,
  streaming: boolean,
  depth: number,
  complete = false,
): MarkdownBlock[] {
  const lastComplete = streaming && (dropUndecided(lines) || complete);
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  let at = offset;
  /** Close the block that began at the current line and ends before line `end`. */
  const take = (end: number): BlockBase => {
    const source = lines.slice(i, end).join('\n');
    const base = { start: at, source };
    at += source.length + 1;
    i = end;
    return base;
  };
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      take(i + 1);
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent = '', ticks = '', info = ''] = fence;
      let end = i + 1;
      while (end < lines.length && !closesFence(lines[end]!, ticks)) end++;
      const strip = new RegExp(`^\\s{0,${indent.length}}`);
      const text = lines
        .slice(i + 1, end)
        .map((each) => each.replace(strip, ''))
        .join('\n');
      const language = info.split(/\s/)[0] ?? '';
      blocks.push({ kind: 'code', ...take(Math.min(end + 1, lines.length)), language, text });
      continue;
    }

    if (QUOTE.test(line) && depth < QUOTE_DEPTH_MAX) {
      let end = i + 1;
      while (end < lines.length && QUOTE.test(lines[end]!)) end++;
      const inner = lines.slice(i, end).map((each) => each.replace(/^\s{0,3}>\s?/, ''));
      const growing = streaming && end === lines.length;
      const whole = inner.slice();
      const quoted = parse(inner, 0, growing, depth + 1, lastComplete);
      if (growing) {
        // What the quote held back is not shown here either.
        end = lines.length = i + inner.length;
        if (inner.length === 0) break;
        const cut = inner[inner.length - 1]!;
        if (cut !== whole[inner.length - 1]) lines[end - 1] = `> ${cut}`;
      }
      blocks.push({ kind: 'quote', ...take(end), blocks: quoted });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const markup = inlineMarkup(headingText(heading[2] ?? ''));
      blocks.push({ kind: 'heading', ...take(i + 1), level: heading[1]!.length, markup });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule', ...take(i + 1) });
      continue;
    }

    const align = tableAt(lines, i);
    if (align) {
      const header = tableCells(line, align.length);
      let end = i + 2;
      const last = i + Math.floor(TABLE_CELLS_MAX / align.length);
      while (end <= last && end < lines.length && lines[end]!.includes('|')) {
        if (!lines[end]!.trim().startsWith('|') && startsBlock(lines, end)) break;
        end++;
      }
      if (streaming && !lastComplete) {
        const next = lines[end] ?? '';
        if (end === lines.length && end > i + 2) end = lines.length = end - 1;
        else if (
          end === lines.length - 1 &&
          !next.includes('|') &&
          mayBeRow(next) &&
          !startsBlock(lines, end)
        )
          lines.length = end;
      }
      const rows = lines.slice(i + 2, end).map((row) => tableCells(row, align.length));
      blocks.push({ kind: 'table', ...take(end), align, header, rows });
      continue;
    }

    if (ITEM.test(line)) {
      let { end, items } = readList(lines, i);
      if (streaming && end === lines.length && cutHeader(lines)) ({ end, items } = readList(lines, i));
      blocks.push({ kind: 'list', ...take(end), items });
      continue;
    }

    const paragraphs: string[] = [];
    let end = i;
    let length = 0;
    let shown = i;
    while (end < lines.length && length < RUN_MAX) {
      const first = end;
      while (end < lines.length && lines[end]!.trim() !== '' && (end === i || !startsBlock(lines, end)))
        end++;
      if (streaming && end === lines.length && cutHeader(lines)) end = lines.length;
      if (end === first) {
        end = shown;
        break;
      }
      shown = end;
      const paragraph = lines.slice(first, end).join('\n').trimEnd();
      paragraphs.push(inlineMarkup(paragraph));
      length += paragraph.length;
      let next = end;
      while (next < lines.length && lines[next]!.trim() === '') next++;
      if (next === end || next >= lines.length || startsBlock(lines, next) || length >= RUN_MAX) break;
      end = next;
    }
    if (paragraphs.length === 0) break;
    blocks.push({ kind: 'text', ...take(end), markup: paragraphs.join('\n\n') });
  }
  return blocks;
}

function readList(lines: readonly string[], from: number): { end: number; items: MarkdownListItem[] } {
  const items: { depth: number; bullet: string; marker: string; text: string }[] = [];
  /** The marker columns of the open levels, outermost first. */
  const levels: number[] = [];
  let end = from;
  for (let index = from; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    const item = RULE.test(line) ? null : ITEM.exec(line);
    if (item) {
      const column = (item[1] ?? '').replace(/\t/g, '    ').length;
      while (levels.length > 1 && column < levels[levels.length - 1]!) levels.pop();
      const bullet = /\d/.test(item[2]!) ? item[2]! : '•';
      const outer = items.find((each) => each.depth === 0);
      // A bullet list after a numbered one, a blank line between them, is a list of its own.
      if (end < index && levels.length === 1 && column <= levels[0]! + 1) {
        if ((bullet === '•') !== (outer?.bullet === '•')) break;
      }
      // One stray space is not a level: agents align a list by eye.
      if (levels.length === 0 || column > levels[levels.length - 1]! + 1) levels.push(column);
      const task = TASK.exec(item[3] ?? '');
      items.push({
        depth: levels.length - 1,
        bullet,
        marker: task ? (task[1] === ' ' ? 'todo' : 'done') : bullet,
        text: task ? task[2]! : (item[3] ?? ''),
      });
    } else {
      const afterBlank = end < index;
      if (startsBlock(lines, index) || (afterBlank && !/^(?: {2}|\t)/.test(line))) break;
      items[items.length - 1]!.text += (afterBlank ? '\n\n' : '\n') + line.trim();
    }
    end = index + 1;
  }
  return {
    end,
    items: items.map(({ depth, marker, text }) => ({ depth, marker, markup: inlineMarkup(text.trimEnd()) })),
  };
}

const normalise = (text: string): string => (text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text);

/** A whole text as blocks, in order. */
export function markdownBlocks(text: string, options: MarkdownOptions = {}): MarkdownBlock[] {
  return parse(normalise(text).split('\n'), 0, options.streaming === true, 0);
}

/** The text a block's markup shows: its tags gone, what `escapeMarkup` wrote read back. */
const shownText = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');

const TASK_MARKS: Readonly<Record<string, string>> = { todo: '☐', done: '☑' };

function blockText(block: MarkdownBlock): string {
  switch (block.kind) {
    case 'text':
    case 'heading':
      return shownText(block.markup);
    case 'code':
      return block.text;
    case 'list':
      return block.items
        .map(
          ({ depth, marker, markup }) =>
            `${'  '.repeat(depth)}${TASK_MARKS[marker] ?? marker} ${shownText(markup)}`,
        )
        .join('\n');
    case 'table':
      return [block.header, ...block.rows].map((row) => row.map(shownText).join('\t')).join('\n');
    case 'quote':
      return plainText(block.blocks);
    case 'rule':
      return '';
  }
}

/** An answer as somebody reads it, without the Markdown signs: for a place that shows plain text only. */
export function plainText(blocks: readonly MarkdownBlock[]): string {
  return blocks
    .map(blockText)
    .filter((text) => text !== '')
    .join('\n\n');
}

/**
 * One answer that grows. `update` parses only from the last-but-one block on: a later chunk can still
 * change the last block, or join it to the one before, and nothing earlier.
 */
export class MarkdownDocument {
  #text = '';
  #streaming = false;
  #blocks: MarkdownBlock[] = [];

  get blocks(): readonly MarkdownBlock[] {
    return this.#blocks;
  }

  /** Read the text as it is now; returns the index of the first block that is not what it was. */
  update(text: string, streaming = false): number {
    const next = normalise(text);
    if (next === this.#text && streaming === this.#streaming) return this.#blocks.length;
    const keep = next.startsWith(this.#text) ? Math.max(0, this.#blocks.length - 2) : 0;
    const from = keep === 0 ? 0 : this.#blocks[keep]!.start;
    const tail = parse(next.slice(from).split('\n'), from, streaming, 0);
    let same = 0;
    for (; same < tail.length; same++) {
      const before = this.#blocks[keep + same];
      const after = tail[same]!;
      if (before?.kind !== after.kind || before.source !== after.source || before.start !== after.start)
        break;
    }
    this.#blocks = this.#blocks.slice(0, keep + same).concat(tail.slice(same));
    this.#text = next;
    this.#streaming = streaming;
    return keep + same;
  }
}

export interface ColumnNeed {
  /** The least width at which the column still reads. */
  readonly min: number;
  /** The width of its longest line, unwrapped. */
  readonly natural: number;
}

/**
 * The widths of a table's columns within `available`, or `null` when they do not fit side by side.
 *
 * Short columns get their text whole and the long ones share the rest equally. Equally, not by length:
 * how much longer a long cell is does not matter once it wraps, and it keeps the columns still while
 * rows arrive.
 */
export function fitColumns(columns: readonly ColumnNeed[], available: number): number[] | null {
  const widths = columns.map((column) => column.natural);
  const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
  if (sum(widths) <= available) return widths;
  if (sum(columns.map((column) => column.min)) > available) return null;
  // Raise one common limit until the columns, each cut at it but never under its minimum, fill the width.
  let low = 0;
  let high = available;
  while (high - low > 1) {
    const limit = (low + high) >> 1;
    const used = sum(columns.map((column) => Math.max(column.min, Math.min(column.natural, limit))));
    if (used <= available) low = limit;
    else high = limit;
  }
  const fitted = columns.map((column) => Math.max(column.min, Math.min(column.natural, low)));
  let rest = Math.floor(available - sum(fitted));
  for (let i = 0; i < fitted.length && rest > 0; i++) {
    if (columns[i]!.natural <= fitted[i]!) continue;
    fitted[i]! += 1;
    rest--;
  }
  return fitted;
}
