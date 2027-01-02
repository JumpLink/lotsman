/**
 * The kinds of blocks a fragment can hold (ADR 0065). Everything one kind needs apart from its widget is
 * in one entry of `BLOCK_KINDS`: how it is described to the agent, how it is checked, and how it reads as
 * text. A new kind is a new entry here and a new case in the widget.
 */

import { openFence, type CellAlign } from '../markdown.ts';
import type { ChartType } from './chart.ts';
import type { Checker } from './checker.ts';
import { SLIDERS_FORMAT, readSliders, slidersText, type SlidersBlock } from './sliders.ts';
import { FORM_FORMAT, formText, readForm, type FormBlock } from './form.ts';
import { _ } from '../i18n.ts';
import { PAGE_FORMAT } from './page.ts';

export const BLOCKS_MAX = 12;
const TEXT_MAX = 2_000;
const FIGURES_MAX = 8;
const COLUMNS_MAX = 6;
const ROWS_MAX = 50;
const BARS_MAX = 8;
const LABEL_MAX = 80;
const VALUE_MAX = 40;
const NOTE_MAX = 120;
const CELL_MAX = 200;
const SERIES_NAME_MAX = 40;
const UNIT_MAX = 12;
const BUTTONS_MAX = 4;
const BUTTON_MAX = 60;
/** Beyond it a scale has no exact steps any more. */
const NUMBER_MAX = 1e15;
/** Bars get a line of their own each; what lines need is room beside each other. */
const CHART_MAX: Readonly<Record<ChartType, { readonly series: number; readonly labels: number }>> = {
  bar: { series: 3, labels: 24 },
  line: { series: 4, labels: 60 },
};

export interface TextBlock {
  readonly kind: 'text';
  /** Markdown, as in an answer. */
  readonly text: string;
}

export interface Figure {
  readonly label: string;
  /** A number stays one, so that it is shown with the decimal sign of the language. */
  readonly value: string | number;
  readonly note?: string;
}

export interface FiguresBlock {
  readonly kind: 'figures';
  readonly items: readonly Figure[];
}

export interface TableBlock {
  readonly kind: 'table';
  readonly columns: readonly string[];
  /** One for each column. */
  readonly align: readonly CellAlign[];
  /** Each row has a cell for each column. */
  readonly rows: readonly (readonly (string | number)[])[];
}

export interface ProgressItem {
  readonly label: string;
  /** From 0 to `max`. */
  readonly value: number;
  readonly max: number;
}

export interface ProgressBlock {
  readonly kind: 'progress';
  readonly items: readonly ProgressItem[];
}

export interface ChartSeries {
  readonly name: string;
  /** One for each label. */
  readonly values: readonly number[];
}

export interface ChartBlock {
  readonly kind: 'chart';
  readonly type: ChartType;
  readonly unit?: string;
  readonly labels: readonly (string | number)[];
  readonly series: readonly ChartSeries[];
}

/** Short answers. The words are all there is: what a button sends, the person has read on it. */
export interface ButtonsBlock {
  readonly kind: 'buttons';
  /** Each one once. */
  readonly items: readonly string[];
}

/** Where the page stands in the fragment. What it is, a file beside the transcript, is not in the data (`page.ts`). */
export interface PageBlock {
  readonly kind: 'page';
}

export type FragmentBlock =
  | TextBlock
  | FiguresBlock
  | TableBlock
  | ProgressBlock
  | ChartBlock
  | ButtonsBlock
  | FormBlock
  | SlidersBlock
  | PageBlock;
export type BlockKind = FragmentBlock['kind'];
type Of<K extends BlockKind> = Extract<FragmentBlock, { kind: K }>;

interface KindEntry<K extends BlockKind> {
  /** For the agent: the fields with their limits, and an example. */
  readonly format: string;
  readonly fields: readonly string[];
  /** Reads the block; what is wrong goes to `checker`, and then the result is not used. */
  read(checker: Checker, value: Readonly<Record<string, unknown>>, path: string): Omit<Of<K>, 'kind'>;
  /** The block as Markdown. */
  text(block: Of<K>): string;
}

/**
 * Plain words as Markdown that reads as the same words: `2*3*4` has no italic 3. Only what would be a marker is
 * escaped, since a terminal shows the text as it is: not the `_` in `my_app`, nor the `~` in `~5`.
 */
const inline = (words: string): string =>
  words.replace(/[\\*`[]|~(?=~)|(?<=~)~|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '\\$&');

/** The same where a line or an item of a list begins, which could be a list, a heading, a quote or a rule. */
export const literalMarkdown = (words: string): string =>
  inline(words)
    .replace(/^(?:>|#{1,6}(?=\s|$)|[-+](?=[-\s]|$))/, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');

/** A table row of Markdown. A pipe in a cell would divide it. */
const row = (cells: readonly string[]): string =>
  `| ${cells.map((cell) => inline(cell).replace(/\|/g, '\\|')).join(' | ')} |`;

const DELIMITER: Readonly<Record<CellAlign, string>> = { start: ':--', center: ':-:', end: '--:' };

/**
 * `value` of a bar as a person reads it: a percentage when the whole is 100, else "3 / 5". `write` is `shownValue`
 * on a screen; the stored text has the numbers as the agent gave them.
 */
export const progressValue = (
  { value, max }: ProgressItem,
  write: (value: number) => string = String,
): string => (max === 100 ? `${write(value)} %` : `${write(value)} / ${write(max)}`);

/** A chart as the table that says the same, for its text and for "Show as table". */
export function chartTable({ unit, labels, series }: ChartBlock): TableBlock {
  return {
    kind: 'table',
    columns: ['', ...series.map(({ name }) => (unit === undefined ? name : `${name} (${unit})`))],
    align: ['start', ...series.map((): CellAlign => 'end')],
    rows: labels.map((label, index) => [label, ...series.map(({ values }) => values[index] ?? '')]),
  };
}

const tableText = ({ columns, align, rows }: Omit<TableBlock, 'kind'>): string =>
  [
    row(columns),
    `| ${align.map((each) => DELIMITER[each]).join(' | ')} |`,
    ...rows.map((cells) => row(cells.map(String))),
  ].join('\n');

const BLOCK_KINDS: { readonly [K in BlockKind]: KindEntry<K> } = {
  text: {
    format: `{"kind":"text","text":"Markdown, at most ${TEXT_MAX} characters"}`,
    fields: ['text'],
    read: (checker, value, path) => ({ text: checker.text(value['text'], `${path}.text`, TEXT_MAX) }),
    text: ({ text }) => {
      // Code that is not closed would take in every block after it.
      const fence = openFence(text);
      return fence === null ? text : `${text}\n${fence}`;
    },
  },

  figures: {
    format:
      '{"kind":"figures","items":[{"label":"Total","value":"410 €","note":"two people"}]} ' +
      `(1 to ${FIGURES_MAX} items; value is short text with its unit, at most ${VALUE_MAX} characters; ` +
      'note is optional)',
    fields: ['items'],
    read: (checker, value, path) => ({
      items: checker.list(value['items'], `${path}.items`, FIGURES_MAX, (item, at) => {
        const figure = checker.fields(item, at, ['label', 'value', 'note']) ?? {};
        const amount = figure['value'];
        return {
          label: checker.line(figure['label'], `${at}.label`, LABEL_MAX),
          value:
            typeof amount === 'number'
              ? checker.number(amount, `${at}.value`)
              : checker.line(amount, `${at}.value`, VALUE_MAX),
          ...(figure['note'] !== undefined
            ? { note: checker.line(figure['note'], `${at}.note`, NOTE_MAX) }
            : {}),
        };
      }),
    }),
    text: ({ items }) =>
      items
        .map(
          ({ label, value, note }) =>
            `- ${literalMarkdown(label)}: **${inline(String(value))}**${note ? ` (${inline(note)})` : ''}`,
        )
        .join('\n'),
  },

  table: {
    format:
      '{"kind":"table","columns":["Room","Price"],"rows":[["North",80],["South",95]],"align":["start","end"]} ' +
      `(1 to ${COLUMNS_MAX} columns, 1 to ${ROWS_MAX} rows, a cell is text without Markdown or a number; align is ` +
      'optional: start, center or end for each column, else numbers stand at the end)',
    fields: ['columns', 'rows', 'align'],
    read: (checker, value, path) => {
      const columns = checker.list(value['columns'], `${path}.columns`, COLUMNS_MAX, (item, at) =>
        checker.line(item, at, LABEL_MAX),
      );
      const rows = checker.list(value['rows'], `${path}.rows`, ROWS_MAX, (item, at) => {
        const cells = checker.list(item, at, COLUMNS_MAX, (cell, cellAt) => {
          if (typeof cell === 'number') return checker.number(cell, cellAt);
          // An empty cell is a fact in a table, not a mistake.
          return cell === '' ? '' : checker.line(cell, cellAt, CELL_MAX);
        });
        if (cells.length > 0 && columns.length > 0 && cells.length !== columns.length)
          checker.problem(at, `has ${cells.length} cells for ${columns.length} columns`);
        return cells;
      });
      const wanted = value['align'];
      if (wanted === undefined)
        return {
          columns,
          rows,
          align: columns.map((_column, index) =>
            rows.every((cells) => typeof cells[index] === 'number') ? 'end' : 'start',
          ),
        };
      const align = checker.list(wanted, `${path}.align`, COLUMNS_MAX, (item, at): CellAlign => {
        if (item === 'start' || item === 'center' || item === 'end') return item;
        checker.problem(at, 'must be "start", "center" or "end"');
        return 'start';
      });
      if (align.length > 0 && columns.length > 0 && align.length !== columns.length)
        checker.problem(`${path}.align`, `has ${align.length} entries for ${columns.length} columns`);
      return { columns, rows, align };
    },
    text: tableText,
  },

  progress: {
    format:
      '{"kind":"progress","items":[{"label":"Tests","value":3,"max":5}]} ' +
      `(1 to ${BARS_MAX} items; value from 0 to max; max is optional, 100 then means percent; ` +
      'the state as it is now, it does not move)',
    fields: ['items'],
    read: (checker, value, path) => ({
      items: checker.list(value['items'], `${path}.items`, BARS_MAX, (item, at) => {
        const bar = checker.fields(item, at, ['label', 'value', 'max']) ?? {};
        const label = checker.line(bar['label'], `${at}.label`, LABEL_MAX);
        const now = checker.number(bar['value'], `${at}.value`);
        const max = bar['max'] === undefined ? 100 : checker.number(bar['max'], `${at}.max`);
        if (max <= 0) checker.problem(`${at}.max`, 'must be more than 0');
        else if (now < 0 || now > max) checker.problem(`${at}.value`, `must be from 0 to ${max}`);
        return { label, value: now, max };
      }),
    }),
    text: ({ items }) =>
      items.map((item) => `- ${literalMarkdown(item.label)}: ${progressValue(item)}`).join('\n'),
  },

  chart: {
    format:
      '{"kind":"chart","type":"bar","unit":"€","labels":["Room","Food"],"series":[{"name":"Cost","values":[240,72]}]} ' +
      `(type "bar" to compare: up to ${CHART_MAX.bar.series} series and ${CHART_MAX.bar.labels} labels; "line" for a ` +
      `course: up to ${CHART_MAX.line.series} series and ${CHART_MAX.line.labels} labels, at least 2; each series has a ` +
      'number for each label; unit is optional and the same for all, so other units are another chart)',
    fields: ['type', 'unit', 'labels', 'series'],
    read: (checker, value, path) => {
      const given = value['type'];
      const type: ChartType = given === 'line' ? 'line' : 'bar';
      if (given !== type) checker.problem(`${path}.type`, 'must be "bar" or "line"');
      const most = CHART_MAX[type];
      const labels = checker.list(value['labels'], `${path}.labels`, most.labels, (item, at) =>
        typeof item === 'number' ? checker.number(item, at) : checker.line(item, at, LABEL_MAX),
      );
      if (type === 'line' && labels.length === 1)
        checker.problem(`${path}.labels`, 'a line needs at least 2; one value is a figure');
      const series = checker.list(value['series'], `${path}.series`, most.series, (item, at) => {
        const one = checker.fields(item, at, ['name', 'values']) ?? {};
        const values = checker.list(one['values'], `${at}.values`, most.labels, (number, numberAt) => {
          const read = checker.number(number, numberAt);
          if (Math.abs(read) > NUMBER_MAX) checker.problem(numberAt, 'is too large to draw');
          return read;
        });
        if (values.length > 0 && labels.length > 0 && values.length !== labels.length)
          checker.problem(`${at}.values`, `has ${values.length} numbers for ${labels.length} labels`);
        return { name: checker.line(one['name'], `${at}.name`, SERIES_NAME_MAX), values };
      });
      const unit = value['unit'];
      return {
        type,
        ...(unit !== undefined ? { unit: checker.line(unit, `${path}.unit`, UNIT_MAX) } : {}),
        labels,
        series,
      };
    },
    text: (chart) => tableText(chartTable(chart)),
  },

  buttons: {
    format:
      '{"kind":"buttons","items":["Look for a cheaper room","Plan it like this"]} ' +
      `(1 to ${BUTTONS_MAX} short answers, at most ${BUTTON_MAX} characters each, once in a fragment; a tap sends the ` +
      'title and these words as the next message of the person, in a turn of its own; it is no permission)',
    fields: ['items'],
    read: (checker, value, path) => {
      const items = checker.list(value['items'], `${path}.items`, BUTTONS_MAX, (item, at) =>
        checker.line(item, at, BUTTON_MAX),
      );
      items.forEach((item, index) => {
        if (item !== '' && items.indexOf(item) < index)
          checker.problem(`${path}.items[${index}]`, 'is there twice');
      });
      return { items };
    },
    text: ({ items }) => items.map((item) => `- ▸ ${inline(item)}`).join('\n'),
  },

  form: {
    format: FORM_FORMAT,
    fields: ['fields'],
    read: readForm,
    text: (form) => formText(form, inline),
  },

  sliders: {
    format: SLIDERS_FORMAT,
    fields: ['items', 'results', 'send'],
    read: readSliders,
    text: (sliders) => slidersText(sliders, inline),
  },

  page: {
    format: PAGE_FORMAT,
    fields: [],
    read: () => ({}),
    text: () => `- ▸ ${inline(_('HTML page'))}`,
  },
};

/** The blocks the person can change, so that somebody has to keep what they did. */
export type LiveBlock = ButtonsBlock | FormBlock | SlidersBlock;
export const isLive = (block: FragmentBlock): block is LiveBlock =>
  block.kind === 'buttons' || block.kind === 'form' || block.kind === 'sliders';

/** Those the person answers with. A fragment has one of them at most, so it is clear what was answered. */
export const isAnswerable = (block: FragmentBlock): block is LiveBlock =>
  isLive(block) && (block.kind !== 'sliders' || block.send === true);

export const BLOCK_KIND_NAMES = Object.keys(BLOCK_KINDS) as readonly BlockKind[];

/** The kinds a host has: without `pages` it cannot open one, and nobody is told of that kind. */
export const blockKinds = (pages: boolean): readonly BlockKind[] =>
  pages ? BLOCK_KIND_NAMES : BLOCK_KIND_NAMES.filter((kind) => kind !== 'page');

export const isBlockKind = (value: unknown): value is BlockKind =>
  typeof value === 'string' && Object.hasOwn(BLOCK_KINDS, value);

export const blockFormat = (kind: BlockKind): string => BLOCK_KINDS[kind].format;

/** Reads one block. `kind`: what it says it is, `null` when that is no kind there is. */
export function readBlock(
  checker: Checker,
  value: unknown,
  path: string,
  kinds: readonly BlockKind[],
): { readonly kind: BlockKind | null; readonly block: FragmentBlock | null } {
  const kind = (value as { readonly kind?: unknown } | null | undefined)?.kind;
  if (!isBlockKind(kind) || !kinds.includes(kind)) {
    checker.problem(`${path}.kind`, `must be one of ${kinds.join(', ')}`);
    return { kind: null, block: null };
  }
  const { fields, read } = BLOCK_KINDS[kind];
  const found = checker.fields(value, path, ['kind', ...fields]) ?? {};
  return { kind, block: { kind, ...read(checker, found, path) } as FragmentBlock };
}

export function blockText(block: FragmentBlock): string {
  const entry = BLOCK_KINDS[block.kind] as KindEntry<BlockKind>;
  return entry.text(block);
}
