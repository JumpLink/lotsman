/**
 * A chart of a fragment (ADR 0065): bars that lie on their side, or lines. What the numbers mean for the
 * drawing is `chart.ts` in core; here is only where it goes and how it is painted.
 *
 * **One widget for the whole picture.** It is painted when its size, the text size or the style changes and not
 * again, so it costs a transcript nothing while it rests. There is nothing to hover or to drag: a finger cannot
 * hover, and a drag belongs to the transcript. The exact numbers are in the table, one press away.
 *
 * **Colour is never the only sign.** Lines differ in their dashes and marks too, bars stand in the order of the
 * names above them, and every bar has its number.
 */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GObject from '@girs/gobject-2.0';
import Graphene from '@girs/graphene-1.0';
import Gsk from '@girs/gsk-4.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  barRange,
  CHART_COLORS,
  CHART_SURFACE,
  chartNumber,
  chartPortion,
  fmt,
  lineScale,
  placedLabels,
  shownValue,
  type ChartBlock,
} from '@lotsman/core';

import { CSS } from './css.ts';

const NATURAL_WIDTH_PX = 480;
const BAR_PX = 12;
const BAR_ROUND_PX = 4;
/** Between two labels with their bars, and between a label and the bars under it. */
const GROUP_GAP_PX = 12;
const LABEL_GAP_PX = 2;
/** Between a bar and its number, or a scale and its lines. */
const TEXT_GAP_PX = 6;
/** Labels up to this part of the width stand beside their bars, longer ones above them. */
const BESIDE_PART = 0.36;

const LINE_PX = 2;
/** How high the lines may go, in lines of text: with large text the scale needs the room as well. */
const PLOT_TEXT_LINES = 9;
const GRID_STEPS = 4;
const MARK_PX = 4;
/** Closer together than this the marks would hide the line; then only its end has one. */
const MARK_ROOM_PX = 14;
const DASHES: readonly (readonly number[])[] = [[], [7, 4], [2, 3], [9, 3, 2, 3]];

type Mark = (path: Gsk.PathBuilder, x: number, y: number, size: number) => void;
const polygon = (path: Gsk.PathBuilder, ...points: readonly (readonly [number, number])[]): void => {
  points.forEach(([x, y], index) => (index === 0 ? path.move_to(x, y) : path.line_to(x, y)));
  path.close();
};
/** One shape for each series, about equally heavy to the eye. */
const MARKS: readonly Mark[] = [
  (path, x, y, size) => path.add_circle(new Graphene.Point({ x, y }), size),
  (path, x, y, size) => path.add_rect(box(x - size * 0.9, y - size * 0.9, size * 1.8, size * 1.8)),
  (path, x, y, size) =>
    polygon(path, [x, y - size * 1.3], [x + size * 1.3, y], [x, y + size * 1.3], [x - size * 1.3, y]),
  (path, x, y, size) =>
    polygon(path, [x, y - size * 1.2], [x + size * 1.2, y + size], [x - size * 1.2, y + size]),
];

const box = (x: number, y: number, width: number, height: number): Graphene.Rect =>
  new Graphene.Rect().init(x, y, width, height);

function rgba(text: string, alpha = 1): Gdk.RGBA {
  const color = new Gdk.RGBA();
  color.parse(text);
  color.alpha = alpha;
  return color;
}

const faded = (color: Gdk.RGBA, alpha: number): Gdk.RGBA =>
  new Gdk.RGBA({ red: color.red, green: color.green, blue: color.blue, alpha: color.alpha * alpha });

const mode = (): 'light' | 'dark' => (Adw.StyleManager.get_default().dark ? 'dark' : 'light');

interface Placed {
  readonly layout: Pango.Layout;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly dim: boolean;
}
interface Bar {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly series: number;
  /** Which end is the value's and round; the other one stands on zero. */
  readonly end: 'left' | 'right';
}
/** Everything that is painted, for one width. */
interface Plan {
  readonly height: number;
  readonly texts: readonly Placed[];
  readonly bars: readonly Bar[];
  /** Each series as points, for lines. */
  readonly lines: readonly (readonly (readonly [number, number])[])[];
  readonly grid: readonly { readonly rect: Graphene.Rect; readonly strong: boolean }[];
}

/**
 * Paint `widget` again when the style changes, but only while it is on screen: a handler that outlived its row
 * would keep it alive.
 */
function followStyle(widget: Gtk.Widget): void {
  const style = Adw.StyleManager.get_default();
  let watching: number[] = [];
  widget.connect('map', () => {
    if (watching.length > 0) return;
    const redraw = (): void => widget.queue_draw();
    watching = [style.connect('notify::dark', redraw), style.connect('notify::high-contrast', redraw)];
  });
  widget.connect('unmap', () => {
    for (const id of watching) style.disconnect(id);
    watching = [];
  });
}

/**
 * One series alone has the accent, several the fixed colours. The accent is the widget's own CSS colour
 * (`.lotsman-chart`), and the colour of text its parent's: a widget has no other way to ask for two.
 */
const colorOf = (widget: Gtk.Widget, series: number, count: number): Gdk.RGBA =>
  count === 1 ? widget.get_color() : rgba(CHART_COLORS[mode()][series % 4]!);

function drawLine(
  snapshot: Gtk.Snapshot,
  points: readonly (readonly [number, number])[],
  series: number,
  color: Gdk.RGBA,
): void {
  const path = new Gsk.PathBuilder();
  points.forEach(([x, y], index) => (index === 0 ? path.move_to(x, y) : path.line_to(x, y)));
  const stroke = new Gsk.Stroke(LINE_PX);
  stroke.set_line_join(Gsk.LineJoin.ROUND);
  const dashes = DASHES[series % DASHES.length]!;
  if (dashes.length > 0) stroke.set_dash([...dashes]);
  snapshot.append_stroke(path.to_path(), stroke, color);
}

/** With a ring in the colour of the card, so that it stays a mark where lines cross. */
function drawMark(snapshot: Gtk.Snapshot, x: number, y: number, series: number, color: Gdk.RGBA): void {
  for (const [size, fill] of [
    [MARK_PX + 1.5, rgba(CHART_SURFACE[mode()])],
    [MARK_PX, color],
  ] as const) {
    const path = new Gsk.PathBuilder();
    MARKS[series % MARKS.length]!(path, x, y, size);
    snapshot.append_fill(path.to_path(), Gsk.FillRule.WINDING, fill);
  }
}

class ChartPlot extends Gtk.Widget {
  static readonly GTypeName = 'LotsmanChartPlot';

  readonly #chart: ChartBlock;
  #plan: Plan | null = null;
  #planned = '';

  constructor(chart: ChartBlock) {
    super({
      accessibleRole: Gtk.AccessibleRole.IMG,
      hexpand: true,
      canTarget: false,
      cssClasses: [CSS.chart],
    });
    followStyle(this);
    this.#chart = chart;
    const names = chart.series.map(({ name }) => named(name, chart.unit)).join(', ');
    const label = fmt(chart.type === 'bar' ? _('Bar chart: {names}') : _('Line chart: {names}'), { names });
    this.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  }

  override vfunc_get_request_mode(): Gtk.SizeRequestMode {
    return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH;
  }

  override vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
    if (orientation === Gtk.Orientation.HORIZONTAL) return [0, NATURAL_WIDTH_PX, -1, -1];
    const { height } = this.#planFor(forSize < 0 ? NATURAL_WIDTH_PX : forSize);
    return [height, height, -1, -1];
  }

  /** The plan for `width`, kept until the width or the text size is another one. */
  #planFor(width: number): Plan {
    const key = `${width} ${this.get_pango_context().get_serial()} ${this.get_direction()}`;
    if (this.#plan === null || key !== this.#planned) {
      this.#plan = this.#chart.type === 'bar' ? this.#planBars(width) : this.#planLines(width);
      this.#planned = key;
    }
    return this.#plan;
  }

  #text(words: string): { readonly layout: Pango.Layout; readonly width: number; readonly height: number } {
    const layout = this.create_pango_layout(words);
    const [width, height] = layout.get_pixel_size();
    return { layout, width, height };
  }

  #planBars(width: number): Plan {
    const { labels, series } = this.#chart;
    const names = labels.map((label) => this.#text(shownValue(label)));
    const amounts = series.map(({ values }) => values.map((value) => this.#text(chartNumber(value))));
    const widest = Math.max(...names.map((name) => name.width));
    const beside = widest <= width * BESIDE_PART;
    const left = beside ? widest + TEXT_GAP_PX * 2 : 0;
    // Beyond each end of the bars there is room for the longest number that can stand there.
    const room = { left: 0, right: 0 };
    series.forEach(({ values }, s) =>
      values.forEach((value, index) => {
        const side = value < 0 ? 'left' : 'right';
        room[side] = Math.max(room[side], amounts[s]![index]!.width + TEXT_GAP_PX);
      }),
    );
    const range = barRange(series.flatMap(({ values }) => values));
    const usable = Math.max(0, width - left - room.left - room.right);
    const at = (value: number): number => left + room.left + chartPortion(value, range) * usable;
    const zero = at(0);

    const texts: Placed[] = [];
    const bars: Bar[] = [];
    const grid: Plan['grid'][number][] = [];
    let y = 0;
    names.forEach((name, index) => {
      if (index > 0) y += GROUP_GAP_PX;
      if (!beside) {
        name.layout.set_width(width * Pango.SCALE);
        name.layout.set_wrap(Pango.WrapMode.WORD_CHAR);
        const [, height] = name.layout.get_pixel_size();
        texts.push({ layout: name.layout, x: 0, y, width, dim: false });
        y += height + LABEL_GAP_PX;
      }
      const top = y;
      series.forEach(({ values }, s) => {
        const value = values[index] ?? 0;
        const amount = amounts[s]![index]!;
        const height = Math.max(BAR_PX, amount.height);
        const tip = at(value);
        const long = Math.abs(tip - zero);
        if (value !== 0)
          bars.push({
            x: Math.min(tip, zero),
            y: y + (height - BAR_PX) / 2,
            // Something is not nothing, however small.
            width: Math.max(1, long),
            series: s,
            end: value < 0 ? 'left' : 'right',
          });
        texts.push({
          layout: amount.layout,
          x: value < 0 ? tip - TEXT_GAP_PX - amount.width : tip + TEXT_GAP_PX,
          y: y + (height - amount.height) / 2,
          width: amount.width,
          dim: false,
        });
        y += height;
      });
      // Through the labels it would read as a letter of them.
      if (!beside) grid.push({ rect: box(zero - 0.5, top, 1, y - top), strong: true });
      if (beside)
        texts.push({
          layout: name.layout,
          x: 0,
          y: top + (y - top - name.height) / 2,
          width: name.width,
          dim: false,
        });
    });
    if (beside) grid.push({ rect: box(zero - 0.5, 0, 1, y), strong: true });
    const plan: Plan = { height: Math.ceil(y), texts, bars, lines: [], grid };
    return this.get_direction() === Gtk.TextDirection.RTL ? mirrored(plan, width) : plan;
  }

  #planLines(width: number): Plan {
    const { labels, series } = this.#chart;
    const scale = lineScale(
      series.flatMap(({ values }) => values),
      GRID_STEPS,
    );
    const ticks = scale.ticks.map((tick) => this.#text(chartNumber(tick)));
    const line = ticks[0]!.height;
    const left = Math.max(...ticks.map((tick) => tick.width)) + TEXT_GAP_PX;
    const top = Math.ceil(line / 2);
    const high = line * PLOT_TEXT_LINES;
    const y = (value: number): number => top + (1 - chartPortion(value, scale)) * high;
    // Room for a mark on the first and the last point.
    const from = left + MARK_PX + 2;
    const wide = Math.max(1, width - from - MARK_PX - 2);
    const x = (index: number): number => from + (index / Math.max(1, labels.length - 1)) * wide;

    const texts: Placed[] = ticks.map((tick, index) => ({
      layout: tick.layout,
      x: left - TEXT_GAP_PX - tick.width,
      y: y(scale.ticks[index]!) - line / 2,
      width: tick.width,
      dim: true,
    }));
    const across = width - left;
    // Clear of the lowest number of the scale, so that the first label may stand under it.
    const under = top + high + top + 2;
    const names = labels.map((label) => {
      const name = this.#text(shownValue(label));
      const most = Math.floor(across * 0.45);
      if (name.width <= most) return name;
      name.layout.set_width(most * Pango.SCALE);
      name.layout.set_ellipsize(Pango.EllipsizeMode.END);
      return { ...name, width: most };
    });
    for (const placed of placedLabels(
      names.map((name) => name.width),
      x,
      width,
      TEXT_GAP_PX * 2,
    )) {
      const name = names[placed.index]!;
      texts.push({
        layout: name.layout,
        x: placed.x,
        y: under,
        width: name.width,
        dim: true,
      });
    }
    // The line of zero is the one to compare with, else the lowest.
    const strong = scale.ticks.includes(0) ? 0 : scale.min;
    return {
      height: Math.ceil(under + line),
      texts,
      bars: [],
      lines: series.map(({ values }) => values.map((value, index) => [x(index), y(value)] as const)),
      grid: scale.ticks.map((tick) => ({
        rect: box(left, Math.round(y(tick)), across, 1),
        strong: tick === strong,
      })),
    };
  }

  override vfunc_snapshot(snapshot: Gtk.Snapshot): void {
    const plan = this.#planFor(this.get_width());
    const count = this.#chart.series.length;
    const ink = this.get_parent()?.get_color() ?? this.get_color();
    const sharp = Adw.StyleManager.get_default().highContrast;
    const quiet = faded(ink, sharp ? 0.9 : 0.65);
    for (const { rect, strong } of plan.grid)
      snapshot.append_color(faded(ink, sharp ? (strong ? 1 : 0.5) : strong ? 0.3 : 0.12), rect);
    for (const bar of plan.bars) {
      const area = box(bar.x, bar.y, bar.width, BAR_PX);
      const round = Math.min(BAR_ROUND_PX, bar.width);
      const corner = (rounded: boolean): Graphene.Size =>
        new Graphene.Size({ width: rounded ? round : 0, height: rounded ? round : 0 });
      const [atLeft, atRight] = [bar.end === 'left', bar.end === 'right'];
      snapshot.push_rounded_clip(
        new Gsk.RoundedRect().init(area, corner(atLeft), corner(atRight), corner(atRight), corner(atLeft)),
      );
      snapshot.append_color(colorOf(this, bar.series, count), area);
      snapshot.pop();
    }
    plan.lines.forEach((points, series) => drawLine(snapshot, points, series, colorOf(this, series, count)));
    plan.lines.forEach((points, series) => {
      const room = points.length > 1 ? points[1]![0] - points[0]![0] : Infinity;
      for (const [x, y] of room >= MARK_ROOM_PX ? points : points.slice(-1))
        drawMark(snapshot, x, y, series, colorOf(this, series, count));
    });
    for (const { layout, x, y, dim } of plan.texts) {
      snapshot.save();
      snapshot.translate(new Graphene.Point({ x: Math.round(x), y: Math.round(y) }));
      snapshot.append_layout(layout, dim ? quiet : ink);
      snapshot.restore();
    }
  }
}

GObject.registerClass({ GTypeName: ChartPlot.GTypeName }, ChartPlot);

/** The same picture for a language that is read from the right. */
function mirrored(plan: Plan, width: number): Plan {
  return {
    ...plan,
    texts: plan.texts.map((text) => ({ ...text, x: width - text.x - text.width })),
    bars: plan.bars.map((bar) => ({
      ...bar,
      x: width - bar.x - bar.width,
      end: bar.end === 'left' ? 'right' : 'left',
    })),
    grid: plan.grid.map(({ rect, strong }) => ({
      rect: box(width - rect.get_x() - rect.get_width(), rect.get_y(), rect.get_width(), rect.get_height()),
      strong,
    })),
  };
}

/** What a name in the legend looks like in the picture. */
class ChartKey extends Gtk.Widget {
  static readonly GTypeName = 'LotsmanChartKey';

  readonly #type: ChartBlock['type'];
  readonly #series: number;
  readonly #count: number;

  constructor({ type, series }: ChartBlock, index: number) {
    super({
      widthRequest: type === 'line' ? 28 : BAR_PX,
      heightRequest: BAR_PX,
      valign: Gtk.Align.CENTER,
      accessibleRole: Gtk.AccessibleRole.PRESENTATION,
      canTarget: false,
      cssClasses: [CSS.chart],
    });
    followStyle(this);
    this.#type = type;
    this.#series = index;
    this.#count = series.length;
  }

  override vfunc_snapshot(snapshot: Gtk.Snapshot): void {
    const [width, height] = [this.get_width(), this.get_height()];
    const color = colorOf(this, this.#series, this.#count);
    if (this.#type === 'line') {
      const middle = height / 2;
      drawLine(
        snapshot,
        [
          [0, middle],
          [width, middle],
        ],
        this.#series,
        color,
      );
      drawMark(snapshot, width / 2, middle, this.#series, color);
      return;
    }
    const area = box(0, 0, width, height);
    const round = new Gsk.RoundedRect();
    round.init_from_rect(area, 3);
    snapshot.push_rounded_clip(round);
    snapshot.append_color(color, area);
    snapshot.pop();
  }
}

GObject.registerClass({ GTypeName: ChartKey.GTypeName }, ChartKey);

const named = (name: string, unit: string | undefined): string =>
  unit === undefined ? name : `${name} (${unit})`;

const caption = (label: string): Gtk.Label =>
  new Gtk.Label({
    label,
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    xalign: 0,
    cssClasses: ['caption', CSS.dim],
  });

/** What is drawn and in which unit. One series needs no key: there is nothing to tell it from. */
function buildLegend(chart: ChartBlock): Gtk.Widget {
  const { series, unit } = chart;
  if (series.length === 1) return caption(named(series[0]!.name, unit));
  const legend = new Adw.WrapBox({ childSpacing: 14, lineSpacing: 4 });
  series.forEach(({ name }, index) => {
    const entry = new Gtk.Box({ spacing: 6 });
    entry.append(new ChartKey(chart, index));
    entry.append(caption(name));
    legend.append(entry);
  });
  if (unit !== undefined) legend.append(caption(fmt(_('in {unit}'), { unit })));
  return legend;
}

/**
 * The chart with its legend, and a button that puts the table in its place. `table` is built with the first
 * press: most charts are never asked for it.
 */
export function buildChart(chart: ChartBlock, table: () => Gtk.Widget): Gtk.Widget {
  const block = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  const picture = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: [CSS.fragmentInset],
  });
  picture.append(buildLegend(chart));
  picture.append(new ChartPlot(chart));
  block.append(picture);

  let shown: Gtk.Widget | null = null;
  const button = new Gtk.Button({
    halign: Gtk.Align.START,
    cssClasses: ['flat', 'caption', CSS.dim, CSS.chartSwitch],
  });
  const face = new Adw.ButtonContent();
  button.child = face;
  const offer = (): void => {
    const drawn = shown?.visible !== true;
    face.label = drawn ? _('Show as table') : _('Show as chart');
    face.iconName = drawn ? 'view-list-symbolic' : 'go-previous-symbolic';
  };
  offer();
  button.connect('clicked', () => {
    if (shown === null) {
      shown = table();
      shown.visible = false;
      block.insert_child_after(shown, picture);
    }
    shown.visible = !shown.visible;
    picture.visible = !shown.visible;
    offer();
  });
  block.append(button);
  return block;
}
