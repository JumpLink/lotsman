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

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  CONTEXT_FREE_WARNING,
  fmt,
  NO_USAGE_VIEW,
  type UsageRow,
  type UsageSeverity,
  type UsageView,
} from '@lotsman/core';

import { openMenu } from './config-row.ts';

/** Short enough to leave the labels room at 360 px, long enough to read a level off. */
const BAR_WIDTH_PX = 36;
const SHEET_MARGIN_PX = 12;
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

function levelBar(value: number, warnBelow: number | null): Gtk.LevelBar {
  const bar = new Gtk.LevelBar({ minValue: 0, maxValue: 1, value, valign: Gtk.Align.CENTER });
  // The defaults colour a *low* value as the warning one, which fits "free context" but not "limit
  // used"; so each bar gets the offsets of what it measures.
  bar.remove_offset_value(Gtk.LEVEL_BAR_OFFSET_LOW);
  bar.remove_offset_value(Gtk.LEVEL_BAR_OFFSET_HIGH);
  bar.remove_offset_value(Gtk.LEVEL_BAR_OFFSET_FULL);
  if (warnBelow !== null) bar.add_offset_value(Gtk.LEVEL_BAR_OFFSET_LOW, warnBelow);
  bar.add_offset_value(Gtk.LEVEL_BAR_OFFSET_HIGH, 1);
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
    // The context row measures what is free; a limit row what is used, so it is never "low".
    const bar = levelBar(row.level, row.kind === 'context' ? CONTEXT_FREE_WARNING : null);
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

export class UsageIndicator {
  readonly widget: Gtk.Button;
  readonly #bar = levelBar(0, CONTEXT_FREE_WARNING);
  readonly #context = caption();
  readonly #limit = caption();
  readonly #cost = caption();
  #view: UsageView = NO_USAGE_VIEW;

  /** `current` is read again on every open, so a window whose reset has passed is gone from the sheet. */
  constructor(current: () => UsageView) {
    this.#bar.widthRequest = BAR_WIDTH_PX;
    this.#bar.visible = false;
    this.#limit.ellipsize = Pango.EllipsizeMode.END;
    // `widthChars: 1` lets the label shrink below its natural width and ellipsize instead of widening
    // the row past 360 px.
    this.#limit.widthChars = 1;
    this.#limit.hexpand = true;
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
      cssClasses: ['flat'],
    });
    this.widget.connect('clicked', () => {
      this.setView(current());
      if (this.#view.visible) this.#open();
    });
  }

  /** Draw a decided view. */
  setView(view: UsageView): void {
    this.#view = view;
    this.widget.visible = view.visible;
    if (!view.visible) return;
    this.#bar.visible = view.contextFree !== null;
    if (view.contextFree !== null) this.#bar.value = view.contextFree;
    this.#show(this.#context, view.context, view.contextSeverity);
    this.#show(this.#limit, view.limit, view.limitSeverity);
    this.#show(this.#cost, view.cost, 'normal');
    const label = fmt(_('Usage: {description}'), { description: view.description });
    this.widget.tooltipText = label;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [label]);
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

  #open(): void {
    const rows = this.#view.rows;
    openMenu(this.widget, (_close, nav) => {
      const body = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 16,
        marginTop: SHEET_MARGIN_PX,
        marginBottom: SHEET_MARGIN_PX,
        marginStart: SHEET_MARGIN_PX,
        marginEnd: SHEET_MARGIN_PX,
      });
      body.append(new Gtk.Label({ label: _('Usage'), useMarkup: false, xalign: 0, cssClasses: ['heading'] }));
      for (const row of rows) body.append(rowWidget(row));
      nav.add(new Adw.NavigationPage({ child: body, title: _('Usage'), tag: 'root' }));
    });
  }
}
