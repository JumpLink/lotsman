/**
 * A Markdown table: a grid where the columns fit, one entry per row where they do not.
 *
 * **Why rows on a phone, and not a grid that scrolls sideways.** Agents put sentences in tables. At
 * 360 px a scrolled grid shows a column and a half, so a row is never seen whole and its first cell,
 * the one that says what the row is about, is the one scrolled away. Entries of `header: value` keep a
 * row together, wrap like the text around them and need no gesture, so nothing competes with the
 * transcript's own scrolling. A small table still fits as a grid at 360 px and stays one.
 *
 * **The width decides, in `measure`.** Not an `Adw.BreakpointBin`: a breakpoint applies after an
 * allocation, so the first height would be the wrong shape's, and `TranscriptView.showEarlier` measures
 * rows before they are drawn. Both shapes exist, only one is mapped; an entry is a single label, so the
 * second shape costs one label per row.
 *
 * **Layout managers on a `Gtk.Box`, not `Gtk.Widget` subclasses**: a widget subclass has to unparent its
 * children in `dispose`, which GJS cannot run while the garbage collector frees the widget.
 */

import Gdk from '@girs/gdk-4.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, _n, fitColumns, fmt, type CellAlign, type ColumnNeed, type MarkdownBlock } from '@lotsman/core';

import { CSS } from './css.ts';

/** Its place in a text does not matter here: a fragment has tables too (`fragment-card.ts`). */
export type TableBlock = Omit<Extract<MarkdownBlock, { kind: 'table' }>, 'start' | 'source'>;

/** A cell's side padding, both sides together (`.lotsman-md-cell`). */
const CELL_PADDING_PX = 24;
/** A column narrower than this many characters is no column to read a sentence in. */
const COLUMN_MIN_CHARS = 12;
/** A longer word than this may break rather than widen its column. */
const WORD_MAX_CHARS = 20;

/** What the columns of one table need, shared by its rows so they line up. */
class Columns {
  readonly #cells: Gtk.Label[][];
  #needs: ColumnNeed[] = [];
  readonly #fits = new Map<number, number[] | null>();

  constructor(count: number) {
    this.#cells = Array.from({ length: count }, () => []);
  }

  add(cells: readonly Gtk.Label[]): void {
    cells.forEach((cell, index) => this.#cells[index]?.push(cell));
  }

  /** Read the cells again. Once per pass of the table's own measuring, before any row asks. */
  refresh(): void {
    const needs = this.#cells.map((cells): ColumnNeed => {
      const metrics = cells[0]?.get_pango_context().get_metrics(null, null);
      const char = (metrics?.get_approximate_char_width() ?? 0) / Pango.SCALE;
      let natural = 0;
      let chars = COLUMN_MIN_CHARS;
      for (const cell of cells) {
        natural = Math.max(natural, cell.measure(Gtk.Orientation.HORIZONTAL, -1)[1]);
        for (const word of cell.get_text().split(/\s+/)) chars = Math.max(chars, word.length);
      }
      const least = Math.ceil(Math.min(chars, WORD_MAX_CHARS) * char) + CELL_PADDING_PX;
      return { min: Math.min(natural, least), natural };
    });
    const same =
      needs.length === this.#needs.length &&
      needs.every((need, i) => need.min === this.#needs[i]!.min && need.natural === this.#needs[i]!.natural);
    if (same) return;
    this.#needs = needs;
    this.#fits.clear();
  }

  get natural(): number {
    return this.#needs.reduce((sum, need) => sum + need.natural, 0);
  }

  /** The column widths at this table width, or `null` when the table needs entries instead. */
  fit(width: number): number[] | null {
    let fit = this.#fits.get(width);
    if (fit === undefined) {
      fit = fitColumns(this.#needs, width);
      this.#fits.set(width, fit);
    }
    return fit;
  }
}

function* childrenOf(widget: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield child;
}

const place = (child: Gtk.Widget, x: number, width: number, height: number): void =>
  child.size_allocate(new Gdk.Rectangle({ x, y: 0, width, height }), -1);

/** One row of the grid: its cells at the table's shared column widths. */
const RowLayout = GObject.registerClass(
  { GTypeName: 'LotsmanTableRowLayout' },
  class RowLayout extends Gtk.LayoutManager {
    columns: Columns | null = null;

    vfunc_get_request_mode(_widget: Gtk.Widget): Gtk.SizeRequestMode {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(
      widget: Gtk.Widget,
      orientation: Gtk.Orientation,
      forSize: number,
    ): [number, number, number, number] {
      const natural = this.columns?.natural ?? 0;
      if (orientation === Gtk.Orientation.HORIZONTAL) return [0, natural, -1, -1];
      const widths = this.columns?.fit(forSize < 0 ? natural : forSize) ?? null;
      let height = 0;
      let index = 0;
      for (const cell of childrenOf(widget))
        height = Math.max(height, cell.measure(orientation, widths?.[index++] ?? -1)[0]);
      return [height, height, -1, -1];
    }

    vfunc_allocate(widget: Gtk.Widget, width: number, height: number, _baseline: number): void {
      const widths = this.columns?.fit(width);
      if (!widths) return;
      const mirrored = widget.get_direction() === Gtk.TextDirection.RTL;
      let x = 0;
      let index = 0;
      for (const cell of childrenOf(widget)) {
        const own = widths[index++] ?? 0;
        place(cell, mirrored ? width - x - own : x, own, height);
        x += own;
      }
    }
  },
);

/** The two shapes of a table, first the grid and then the entries; the width picks the mapped one. */
const TableLayout = GObject.registerClass(
  { GTypeName: 'LotsmanTableLayout' },
  class TableLayout extends Gtk.LayoutManager {
    columns: Columns | null = null;

    vfunc_get_request_mode(_widget: Gtk.Widget): Gtk.SizeRequestMode {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
    }

    vfunc_measure(
      widget: Gtk.Widget,
      orientation: Gtk.Orientation,
      forSize: number,
    ): [number, number, number, number] {
      const { columns } = this;
      const grid = widget.get_first_child();
      const entries = widget.get_last_child();
      if (!columns || !grid || !entries) return [0, 0, -1, -1];
      columns.refresh();
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const least = entries.measure(orientation, -1)[0];
        return [least, Math.max(least, columns.natural), -1, -1];
      }
      const width = forSize < 0 ? columns.natural : forSize;
      const height = (columns.fit(width) ? grid : entries).measure(orientation, width)[0];
      return [height, height, -1, -1];
    }

    vfunc_allocate(widget: Gtk.Widget, width: number, height: number, _baseline: number): void {
      const grid = widget.get_first_child();
      const entries = widget.get_last_child();
      if (!this.columns || !grid || !entries) return;
      const wide = this.columns.fit(width) !== null;
      grid.set_child_visible(wide);
      entries.set_child_visible(!wide);
      place(wide ? grid : entries, 0, width, height);
    }
  },
);

const X_ALIGN: Record<CellAlign, number> = { start: 0, center: 0.5, end: 1 };
const JUSTIFY: Record<CellAlign, Gtk.Justification> = {
  start: Gtk.Justification.LEFT,
  center: Gtk.Justification.CENTER,
  end: Gtk.Justification.RIGHT,
};

export class MarkdownTable {
  readonly widget: Gtk.Box;
  readonly #grid: Gtk.Box;
  readonly #entries: Gtk.Box;
  readonly #columns: Columns;
  readonly #onLabel: (label: Gtk.Label) => void;
  #block: TableBlock;

  constructor(block: TableBlock, onLabel: (label: Gtk.Label) => void) {
    this.#onLabel = onLabel;
    this.#block = { ...block, rows: [] };
    this.#columns = new Columns(block.align.length);
    const vertical = { orientation: Gtk.Orientation.VERTICAL };
    this.#grid = new Gtk.Box({ ...vertical, accessibleRole: Gtk.AccessibleRole.TABLE });
    this.#entries = new Gtk.Box({ ...vertical, accessibleRole: Gtk.AccessibleRole.LIST });
    const layout = new TableLayout();
    layout.columns = this.#columns;
    this.widget = new Gtk.Box({
      layoutManager: layout,
      // As wide as its text: a small table stretched over the column tears its rows apart.
      halign: Gtk.Align.START,
      overflow: Gtk.Overflow.HIDDEN,
      cssClasses: ['card', CSS.mdCard],
    });
    this.widget.append(this.#grid);
    this.widget.append(this.#entries);
    this.#addRow(block.header, true);
    this.update(block);
  }

  /** Take a table that grew: new rows are added, the ones drawn stay. `false` when it is another table. */
  update(block: TableBlock): boolean {
    const old = this.#block;
    const same = (a: readonly string[], b: readonly string[] | undefined): boolean =>
      a.length === b?.length && a.every((cell, i) => cell === b[i]);
    if (!same(old.align, block.align) || !same(old.header, block.header)) return false;
    if (!old.rows.every((row, i) => same(row, block.rows[i]))) return false;
    this.#block = block;
    for (const row of block.rows.slice(old.rows.length)) {
      this.#addRow(row, false);
      this.#addEntry(row);
    }
    // The columns may have moved, and a drawn row would keep the height it cached for the old ones.
    for (const row of childrenOf(this.#grid)) row.queue_resize();
    const [columns, rows] = [block.align.length, block.rows.length];
    const label = fmt(_('Table: {columns}, {rows}'), {
      columns: fmt(_n('{count} column', '{count} columns', columns), { count: columns }),
      rows: fmt(_n('{count} row', '{count} rows', rows), { count: rows }),
    });
    for (const shape of [this.#grid, this.#entries])
      shape.update_property([Gtk.AccessibleProperty.LABEL], [label]);
    return true;
  }

  #label(markup: string, align: CellAlign, role: Gtk.AccessibleRole, cssClasses: string[]): Gtk.Label {
    const label = new Gtk.Label({
      label: markup,
      useMarkup: true,
      wrap: true,
      wrapMode: Pango.WrapMode.WORD_CHAR,
      selectable: true,
      xalign: X_ALIGN[align],
      yalign: 0,
      justify: JUSTIFY[align],
      accessibleRole: role,
      cssClasses,
    });
    this.#onLabel(label);
    return label;
  }

  #addRow(cells: readonly string[], header: boolean): void {
    const layout = new RowLayout();
    layout.columns = this.#columns;
    const row = new Gtk.Box({
      layoutManager: layout,
      accessibleRole: Gtk.AccessibleRole.ROW,
      cssClasses: [header ? CSS.mdTableHead : CSS.mdTableRow],
    });
    const role = header ? Gtk.AccessibleRole.COLUMN_HEADER : Gtk.AccessibleRole.CELL;
    const labels = cells.map((cell, i) =>
      this.#label(cell, this.#block.align[i] ?? 'start', role, [CSS.mdCell]),
    );
    for (const label of labels) row.append(label);
    this.#columns.add(labels);
    this.#grid.append(row);
  }

  /** The row as one label: its first cell is what it is about, the others follow under their headers. */
  #addEntry(cells: readonly string[]): void {
    const lines = cells.flatMap((cell, i) => {
      if (cell === '') return [];
      const value = i === 0 ? `<b>${cell}</b>` : cell;
      const header = this.#block.header[i] ?? '';
      return header === '' ? [value] : [`<span alpha="70%">${header}:</span> ${value}`];
    });
    const entry = this.#label(lines.join('\n'), 'start', Gtk.AccessibleRole.LIST_ITEM, [
      CSS.mdCell,
      CSS.mdTableEntry,
    ]);
    this.#entries.append(entry);
  }
}
