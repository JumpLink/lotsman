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
/** A backslash escape, or a code span closed by as many backticks as opened it. */
const LITERAL = /\\([!-/:-@[-`{-~])|(`+)(?!`)([^\n]*?[^`\n])\2(?!`)/g;
const LINK = /!?\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()\u0000]|\([^\s()\u0000]*\))+)(?:\s+"[^"\n]*")?\)/g;

/** Inline code's background: a neutral grey at low alpha, which sits on light and dark alike. */
const codeSpan = (code: string): string =>
  `<span background="#808080" background_alpha="14%"><tt>${escapeMarkup(code)}</tt></span>`;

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
  const text = clean
    .replace(LITERAL, (_whole, escaped: string | undefined, _ticks, code: string) =>
      hold(
        escaped === undefined
          ? codeSpan(/^ .*\S.* $/.test(code) ? code.slice(1, -1) : code)
          : escapeMarkup(escaped),
      ),
    )
    .replace(LINK, (_whole, label: string, url: string) =>
      hold(`<a href="${escapeAttr(url)}">${emphasis(escapeMarkup(label))}</a>`),
    );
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

const FENCE = /^(\s*)(`{3,}(?=[^`]*$)|~{3,})\s*(.*)$/;
const FENCE_END = /^\s*(`{3,}|~{3,})\s*$/;
const QUOTE = /^\s{0,3}>/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const DELIMITER_CELL = /^:?-+:?$/;

/**
 * The cells of one table row, trimmed. `\|` is a pipe in a cell, and so is one inside inline code.
 */
export function splitTableRow(line: string): string[] {
  const row = line.trim().replace(/^\|/, '');
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    const char = row[i]!;
    if (char === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (char === '`') {
      const ticks = /^`+/.exec(row.slice(i))![0];
      const end = row.indexOf(ticks, i + ticks.length);
      const span = end < 0 ? ticks : row.slice(i, end + ticks.length);
      cell += span.replace(/\\\|/g, '|');
      i += span.length - 1;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  // The closing pipe ends the last cell; without one the rest of the line is the last cell.
  if (cell.trim() !== '' || cells.length === 0) cells.push(cell.trim());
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

/** A last line that is only a marker so far: what it starts is not known before the next characters. */
const UNDECIDED = /^\s*(?:[-*+_]{1,3}|\d{1,9}[.)]?|#{1,6}|`+|~+|[-*+]\s+\[[ xX]?\]?)?\s*$/;

/** `lines` without the end that a streamed answer has not decided yet. */
function decidedLines(lines: readonly string[]): readonly string[] {
  let fence: string | null = null;
  for (const line of lines) {
    if (fence === null) fence = FENCE.exec(line)?.[2] ?? null;
    else if (closesFence(line, fence)) fence = null;
  }
  const last = lines[lines.length - 1] ?? '';
  // In code only a closing fence still being written matters.
  if (fence !== null) return /^\s*(?:`+|~+)$/.test(last) ? lines.slice(0, -1) : lines;
  const bare = (index: number): string => (lines[index] ?? '').replace(/^\s{0,3}(?:>\s?)+/, '').trim();
  let end = lines.length;
  if (UNDECIDED.test(last) || UNDECIDED.test(bare(end - 1)) || bare(end - 1).startsWith('|')) end--;
  // A first row of pipes is a table's header or a line of text; the line after it tells.
  if (end > 0 && bare(end - 1).startsWith('|') && !bare(end - 2).startsWith('|')) end--;
  return lines.slice(0, end);
}

function closesFence(line: string, fence: string): boolean {
  const end = FENCE_END.exec(line)?.[1];
  return end !== undefined && end[0] === fence[0] && end.length >= fence.length;
}

function parse(all: readonly string[], offset: number, streaming: boolean, depth: number): MarkdownBlock[] {
  const lines = streaming ? decidedLines(all) : all;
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
      blocks.push({ kind: 'quote', ...take(end), blocks: parse(inner, 0, false, depth + 1) });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const markup = inlineMarkup(heading[2] ?? '');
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
      while (end < lines.length && lines[end]!.includes('|')) {
        if (!lines[end]!.trim().startsWith('|') && startsBlock(lines, end)) break;
        end++;
      }
      const rows = lines.slice(i + 2, end).map((row) => tableCells(row, align.length));
      blocks.push({ kind: 'table', ...take(end), align, header, rows });
      continue;
    }

    if (ITEM.test(line)) {
      const { end, items } = readList(lines, i);
      blocks.push({ kind: 'list', ...take(end), items });
      continue;
    }

    const paragraphs: string[] = [];
    let end = i;
    let length = 0;
    while (end < lines.length && length < RUN_MAX) {
      const first = end;
      while (end < lines.length && lines[end]!.trim() !== '' && (end === i || !startsBlock(lines, end)))
        end++;
      if (end === first) break;
      const paragraph = lines.slice(first, end).join('\n').trimEnd();
      paragraphs.push(inlineMarkup(paragraph));
      length += paragraph.length;
      let next = end;
      while (next < lines.length && lines[next]!.trim() === '') next++;
      if (next === end || next >= lines.length || startsBlock(lines, next) || length >= RUN_MAX) break;
      end = next;
    }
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
