/**
 * What an agent showed (ADR 0065) as one card in its column: title, what to take from it, and the blocks one
 * below the other, at every width. The data is checked (`readFragment`), so nothing here can fail on it.
 *
 * **All of an agent's words go in as text** (`escapeMarkup`, or a label without markup), and as Markdown only
 * where the format says so: in a `text` block, through the reader of answers.
 *
 * **Nothing here moves by itself or changes.** A fragment is the state at one moment; a new state is a new
 * fragment. That is why there is no `update`, and why the bars are drawn once. Only the person changes how it
 * looks: a chart can be read as a table, and buttons, forms and sliders have files of their own
 * (`fragment-buttons.ts`, `fragment-form.ts`, `fragment-sliders.ts`).
 */

import GObject from '@girs/gobject-2.0';
import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  chartTable,
  escapeMarkup,
  figureColumns,
  progressValue,
  shownValue,
  isLive,
  type LiveBlock,
  type Figure,
  type Fragment,
  type FragmentBlock,
  type ProgressItem,
} from '@lotsman/core';

import { buildChart } from './chart-view.ts';
import { copyButton } from './code-view.ts';
import { CSS } from './css.ts';
import { MarkdownTable } from './markdown-table.ts';
import { MarkdownView } from './markdown-view.ts';

type Of<K extends FragmentBlock['kind']> = Extract<FragmentBlock, { kind: K }>;

/** The transcript guards the labels of a whole row itself (`TextGuard`); only what grows does it alone. */
const noGuard = (): void => undefined;

/** Between two figures of a row; between two rows it is less, since each ends with a note or air. */
const COLUMN_GAP_PX = 16;
const ROW_GAP_PX = 14;

/** A figure needs this many characters of its value's size, or a price already breaks. */
const FIGURE_MIN_CHARS = 9;

/** An amount up to this length stays on one line, and the label beside it breaks instead. */
const VALUE_WHOLE_CHARS = 16;

/**
 * `copied`: what the button in the title's line copies. It is there, since the caption above can be missing.
 * `answer`: builds what the person answers with, for whoever keeps its state.
 */
export function buildFragmentCard(
  { title, summary, blocks }: Fragment,
  copied: string,
  answer: (block: LiveBlock) => Gtk.Widget,
): Gtk.Widget {
  const card = column(14, ['card', CSS.mdCard, CSS.fragment]);
  // A table's header would paint over the round corners.
  card.overflow = Gtk.Overflow.HIDDEN;
  const head = column(4, [CSS.fragmentInset]);
  const top = new Gtk.Box({ cssClasses: [CSS.fragmentHead] });
  const heading = text(title, ['heading'], Gtk.AccessibleRole.HEADING);
  heading.update_property([Gtk.AccessibleProperty.LEVEL], [3]);
  heading.hexpand = true;
  top.append(heading);
  const copy = copyButton(_('Copy answer'), () => copied);
  copy.valign = Gtk.Align.START;
  top.append(copy);
  head.append(top);
  head.append(text(summary, [CSS.fragmentSummary]));
  card.append(head);
  for (const block of blocks) card.append(isLive(block) ? answer(block) : buildBlock(block));
  return card;
}

function buildBlock(block: Exclude<FragmentBlock, LiveBlock>): Gtk.Widget {
  switch (block.kind) {
    case 'text': {
      const view = new MarkdownView(noGuard);
      view.update(block.text, false);
      view.widget.add_css_class(CSS.fragmentInset);
      return view.widget;
    }
    case 'figures':
      return buildFigures(block);
    case 'table':
      return buildTable(block);
    case 'progress':
      return buildProgress(block);
    case 'chart':
      return buildChart(block, () => buildTable(chartTable(block)));
    case 'page':
      // No host opens one yet (ADR 0066): only the fact is said.
      return text(_('HTML page'), [CSS.dim, CSS.fragmentInset]);
  }
}

/** The grid of an answer's table over the whole width of the card, whose frame is also the table's. */
function buildTable({ columns, align, rows }: Of<'table'>): Gtk.Widget {
  const cells = (row: readonly (string | number)[]): string[] =>
    row.map((cell) => escapeMarkup(shownValue(cell)));
  const { widget } = new MarkdownTable(
    { kind: 'table', align: [...align], header: cells(columns), rows: rows.map(cells) },
    noGuard,
  );
  widget.halign = Gtk.Align.FILL;
  widget.add_css_class(CSS.fragmentTable);
  return widget;
}

/** For figures of one width, as many in a row as fit. */
export const figuresBox = (): Gtk.Box =>
  new Gtk.Box({ layoutManager: new FiguresLayout(), accessibleRole: Gtk.AccessibleRole.LIST });

function buildFigures({ items }: Of<'figures'>): Gtk.Widget {
  const box = figuresBox();
  box.add_css_class(CSS.fragmentInset);
  for (const item of items) box.append(buildFigure(item).widget);
  return box;
}

/** What it is, then how much: the order in which it is read aloud, and the eye goes to the large one anyway. */
export function buildFigure({ label, value, note }: Figure): {
  readonly widget: Gtk.Widget;
  readonly value: Gtk.Label;
} {
  const widget = column(0, [], Gtk.AccessibleRole.LIST_ITEM);
  widget.append(text(label, [CSS.dim, 'caption']));
  const amount = text(shownValue(value), [CSS.fragmentValue, 'numeric']);
  widget.append(amount);
  if (note !== undefined) widget.append(text(note, [CSS.dim, 'caption']));
  return { widget, value: amount };
}

function buildProgress({ items }: Of<'progress'>): Gtk.Widget {
  const list = column(12, [CSS.fragmentInset], Gtk.AccessibleRole.LIST);
  for (const item of items) list.append(buildBar(item));
  return list;
}

function buildBar(item: ProgressItem): Gtk.Widget {
  const words = new Gtk.Box({ spacing: 12 });
  const label = text(item.label, []);
  label.hexpand = true;
  words.append(label);
  const amount = progressValue(item, shownValue);
  const value = text(amount, [CSS.dim, 'numeric']);
  value.wrap = amount.length > VALUE_WHOLE_CHARS;
  value.xalign = 1;
  value.valign = Gtk.Align.END;
  words.append(value);
  const bar = new Gtk.LevelBar({ minValue: 0, maxValue: item.max, value: item.value });
  // Their colours say "low" and "full", and whether much is good is not ours to say.
  for (const name of [Gtk.LEVEL_BAR_OFFSET_LOW, Gtk.LEVEL_BAR_OFFSET_HIGH, Gtk.LEVEL_BAR_OFFSET_FULL])
    bar.remove_offset_value(name);
  bar.update_property(
    [Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.VALUE_TEXT],
    [item.label, amount],
  );
  const row = column(6, [], Gtk.AccessibleRole.LIST_ITEM);
  row.append(words);
  row.append(bar);
  return row;
}

const column = (
  spacing: number,
  cssClasses: string[],
  accessibleRole: Gtk.AccessibleRole = Gtk.AccessibleRole.GENERIC,
): Gtk.Box => new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing, cssClasses, accessibleRole });

/** An agent's words as they are. A long one may break, or it would be the least width of the window. */
function text(
  words: string,
  cssClasses: string[],
  accessibleRole: Gtk.AccessibleRole = Gtk.AccessibleRole.LABEL,
): Gtk.Label {
  const label = new Gtk.Label({
    label: words,
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    selectable: true,
    xalign: 0,
    cssClasses,
    accessibleRole,
  });
  return label;
}

function* childrenOf(widget: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield child;
}

/**
 * Figures in columns of one width, as many as fit (`figureColumns`). Not a `Gtk.FlowBox`: that one makes each
 * figure a stop of the Tab key, and takes the number of columns from the widest text.
 */
const FiguresLayout = GObject.registerClass(
  { GTypeName: 'LotsmanFiguresLayout' },
  class FiguresLayout extends Gtk.LayoutManager {
    vfunc_get_request_mode(_widget: Gtk.Widget): Gtk.SizeRequestMode {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(
      widget: Gtk.Widget,
      orientation: Gtk.Orientation,
      forSize: number,
    ): [number, number, number, number] {
      const figures = [...childrenOf(widget)];
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const least = Math.max(0, ...figures.map((figure) => figure.measure(orientation, -1)[0]));
        const wide = this.#least(widget) * 2 * figures.length;
        return [least, Math.max(least, wide), -1, -1];
      }
      const { heights } = this.#grid(widget, figures, forSize < 0 ? Number.MAX_SAFE_INTEGER : forSize);
      const height = heights.reduce((sum, each) => sum + each, ROW_GAP_PX * Math.max(0, heights.length - 1));
      return [height, height, -1, -1];
    }

    vfunc_allocate(widget: Gtk.Widget, width: number, _height: number, _baseline: number): void {
      const figures = [...childrenOf(widget)];
      const { columns, own, heights } = this.#grid(widget, figures, width);
      const mirrored = widget.get_direction() === Gtk.TextDirection.RTL;
      let y = 0;
      figures.forEach((figure, index) => {
        const at = index % columns;
        const row = Math.floor(index / columns);
        if (at === 0 && row > 0) y += (heights[row - 1] ?? 0) + ROW_GAP_PX;
        const x = at * (own + COLUMN_GAP_PX);
        const area = { x: mirrored ? width - x - own : x, y, width: own, height: heights[row] ?? 0 };
        figure.size_allocate(new Gdk.Rectangle(area), -1);
      });
    }

    /** The least width of a column, at the text size of now. */
    #least(widget: Gtk.Widget): number {
      const value = widget.get_first_child()?.get_first_child()?.get_next_sibling();
      const metrics = value?.get_pango_context().get_metrics(null, null);
      return Math.ceil(((metrics?.get_approximate_char_width() ?? 0) / Pango.SCALE) * FIGURE_MIN_CHARS);
    }

    #grid(widget: Gtk.Widget, figures: readonly Gtk.Widget[], width: number) {
      const columns = figureColumns(figures.length, width, this.#least(widget), COLUMN_GAP_PX);
      const own = Math.floor((width - COLUMN_GAP_PX * (columns - 1)) / columns);
      const heights: number[] = [];
      figures.forEach((figure, index) => {
        const row = Math.floor(index / columns);
        const height = figure.measure(Gtk.Orientation.VERTICAL, own)[0];
        heights[row] = Math.max(heights[row] ?? 0, height);
      });
      return { columns, own, heights };
    }
  },
);
