/**
 * The usage indicator above the composer: context still free, the most relevant rate limit, the
 * session's cost (ADR 0017). A tap opens every figure: a popover on a wide window, a bottom sheet on
 * the phone, the same shells the config row's menus use.
 *
 * **It only renders.** What is folded, what counts as a warning and every sentence are decided in
 * `@lotsman/core`'s `usage-state.ts`; this file places a `UsageView`.
 *
 * **One line at 360 px.** A short level bar and three caption labels; the limit label is the long one
 * and is the one that ellipsizes. A part the agent did not report is hidden, so opencode's line has
 * no limit in it.
 */

import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  fmt,
  NO_USAGE_VIEW,
  type UsageRow,
  type UsageSection,
  type UsageSeverity,
  type UsageView,
} from '@lotsman/core';

import { openMenu, rootPage } from './config-row.ts';
import { CSS } from './css.ts';
import type { ScrollAreaFactory } from './scroll-area.ts';

/** Short enough to leave the labels room at 360 px, long enough to read a level off. */
const BAR_WIDTH_PX = 36;
/** Room for two accounts without scrolling: the second one is what the person looks for. */
const SHEET_MAX_HEIGHT_PX = 540;
const SEVERITY_CLASSES = ['warning', 'error'] as const;

function caption(): Gtk.Label {
  // `useMarkup: false` at construction: Pango parses on assignment, and a figure is no markup.
  return new Gtk.Label({ useMarkup: false, singleLineMode: true, cssClasses: ['caption'], visible: false });
}

/** Adwaita's own `warning` / `error` colour classes, so the colours follow the theme. */
function setSeverity(widget: Gtk.Widget, severity: UsageSeverity): void {
  for (const name of SEVERITY_CLASSES) widget.remove_css_class(name);
  if (severity !== 'normal') widget.add_css_class(severity);
}

/** The offset names a bar's block is styled by: Adwaita's `high` (accent), `low` (warning) and ours. */
const BAR_OFFSETS: Readonly<Record<UsageSeverity, string>> = {
  normal: Gtk.LEVEL_BAR_OFFSET_HIGH,
  warning: Gtk.LEVEL_BAR_OFFSET_LOW,
  error: 'lotsman-error',
};

/**
 * Colour a bar by the severity core decided, not by its own thresholds. A level bar names its block
 * after the first offset at or above the value; with one offset at the top, that is always the one
 * set here. The bar's defaults would colour a *low* value as a warning, which is right for free
 * context and wrong for a limit's used share.
 */
function paintBar(bar: Gtk.LevelBar, severity: UsageSeverity): void {
  for (const name of [...Object.values(BAR_OFFSETS), Gtk.LEVEL_BAR_OFFSET_FULL])
    bar.remove_offset_value(name);
  bar.add_offset_value(BAR_OFFSETS[severity], 1);
}

function levelBar(value: number, severity: UsageSeverity): Gtk.LevelBar {
  const bar = new Gtk.LevelBar({ minValue: 0, maxValue: 1, value, valign: Gtk.Align.CENTER });
  paintBar(bar, severity);
  return bar;
}

function rowWidget(row: UsageRow): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
  const head = new Gtk.Box({ spacing: 12 });
  head.append(new Gtk.Label({ label: row.label, useMarkup: false, xalign: 0, hexpand: true, wrap: true }));
  const value = new Gtk.Label({ label: row.value, useMarkup: false, xalign: 1, cssClasses: ['numeric'] });
  setSeverity(value, row.severity);
  head.append(value);
  box.append(head);
  if (row.level !== null) {
    const bar = levelBar(row.level, row.severity);
    bar.update_property([Gtk.AccessibleProperty.LABEL], [`${row.label}: ${row.value}`]);
    box.append(bar);
  }
  if (row.detail !== null) {
    box.append(
      new Gtk.Label({
        label: row.detail,
        useMarkup: false,
        xalign: 0,
        wrap: true,
        cssClasses: ['dim-label', 'caption'],
      }),
    );
  }
  return box;
}

function sectionWidget({ title, note, rows }: UsageSection): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  if (title !== null) {
    const head = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    const line = (label: string, cssClasses: string[]) =>
      new Gtk.Label({
        label,
        useMarkup: false,
        xalign: 0,
        wrap: true,
        wrapMode: Pango.WrapMode.WORD_CHAR,
        cssClasses,
      });
    head.append(line(title, ['heading']));
    if (note !== null) head.append(line(note, ['dim-label', 'caption']));
    box.append(head);
  }
  for (const row of rows) box.append(rowWidget(row));
  return box;
}

export interface UsageIndicatorOptions {
  /** What the sheet lists for a view, read on each open. */
  readonly sections: (view: UsageView) => readonly UsageSection[];
  readonly scrollArea?: ScrollAreaFactory;
}

export class UsageIndicator {
  readonly widget: Gtk.Button;
  readonly #bar = levelBar(0, 'normal');
  readonly #context = caption();
  readonly #limit = caption();
  readonly #cost = caption();
  #view: UsageView = NO_USAGE_VIEW;
  readonly #current: () => UsageView;
  readonly #options: UsageIndicatorOptions;
  /** The redraw at the view's `refreshAt`; 0 when none is pending. */
  #refresh = 0;

  /**
   * `current` is read again on every open and when a reset time passes, so a window past its reset is
   * gone from the line and the sheet without waiting for the agent to say anything.
   */
  constructor(current: () => UsageView, options: UsageIndicatorOptions) {
    this.#current = current;
    this.#options = options;
    this.#bar.widthRequest = BAR_WIDTH_PX;
    this.#bar.visible = false;
    this.#limit.ellipsize = Pango.EllipsizeMode.END;
    // `widthChars: 1` lets the label shrink below its natural width and ellipsize instead of widening
    // the row past 360 px.
    this.#limit.widthChars = 1;
    this.#limit.hexpand = true;
    // The context share may shrink the same way: no label on this line may set the window's width.
    this.#context.ellipsize = Pango.EllipsizeMode.END;
    this.#context.widthChars = 1;
    this.#limit.xalign = 0;
    const line = new Gtk.Box({ spacing: 8 });
    line.append(this.#bar);
    line.append(this.#context);
    line.append(this.#limit);
    line.append(this.#cost);
    // A plain button rather than a `Gtk.MenuButton`: the sheet is built on each tap from the view as it
    // is then, and on a phone it is a bottom sheet, which a MenuButton cannot hold.
    this.widget = new Gtk.Button({
      child: line,
      visible: false,
      marginStart: 12,
      marginEnd: 12,
      cssClasses: ['flat', CSS.usageLine],
    });
    this.widget.connect('clicked', () => {
      this.setView(this.#current());
      if (this.#view.visible) this.#open();
    });
  }

  /** Draw a decided view. */
  setView(view: UsageView): void {
    this.#view = view;
    this.#schedule(view.refreshAt);
    this.widget.visible = view.visible;
    if (!view.visible) return;
    this.#bar.visible = view.contextFree !== null;
    if (view.contextFree !== null) this.#bar.value = view.contextFree;
    paintBar(this.#bar, view.contextSeverity);
    this.#show(this.#context, view.context, view.contextSeverity);
    this.#show(this.#limit, view.limit, view.limitSeverity);
    this.#show(this.#cost, view.cost, 'normal');
    const label = fmt(_('Usage: {description}'), { description: view.description });
    this.widget.tooltipText = label;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  }

  /** Stop the pending redraw. The chat calls it on shutdown, so no timer outlives the widget. */
  dispose(): void {
    this.#schedule(null);
  }

  /** One timer, for the next reset; a new view replaces it. */
  #schedule(at: number | null): void {
    if (this.#refresh) {
      GLib.source_remove(this.#refresh);
      this.#refresh = 0;
    }
    if (at === null) return;
    // A second past the reset, so the view computed then is already past it; capped to GLib's uint range.
    const ms = Math.min(Math.max(0, at - Date.now()) + 1000, 2 ** 31 - 1);
    this.#refresh = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      this.#refresh = 0;
      this.setView(this.#current());
      return GLib.SOURCE_REMOVE;
    });
  }

  /** The view last drawn, for the headless probe. */
  get view(): UsageView {
    return this.#view;
  }

  #show(label: Gtk.Label, text: string | null, severity: UsageSeverity): void {
    label.visible = text !== null;
    label.label = text ?? '';
    setSeverity(label, severity);
  }

  /** Open the sheet, as a tap on the line does. `false` while there is nothing to show. */
  open(): boolean {
    if (!this.#view.visible) return false;
    this.#open();
    return true;
  }

  #open(): void {
    const sections = this.#options.sections(this.#view);
    openMenu(this.widget, (_close, nav) => {
      const body = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 16 });
      body.append(new Gtk.Label({ label: _('Usage'), useMarkup: false, xalign: 0, cssClasses: ['heading'] }));
      sections.forEach((section, index) => {
        if (index > 0) body.append(new Gtk.Separator());
        body.append(sectionWidget(section));
      });
      nav.add(rootPage(body, this.#options.scrollArea, SHEET_MAX_HEIGHT_PX));
    });
  }
}
