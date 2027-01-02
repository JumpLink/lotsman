/**
 * The menu of a transcript row: copy, select, and "Reset to here" (ADR 0044).
 *
 * **Three ways in, one menu**: a right click, a long press on a touch screen, and the keyboard's menu key
 * (or Shift+F10) on the text that has the focus. It is a popover at the pointer on a wide window and a
 * bottom sheet on a phone, as every other menu here (`openMenu`).
 *
 * **It takes the place of the label's own menu**, so what that offered is here too: "Copy" takes the
 * selection when there is one and the whole message otherwise. A long press used to select a word, which
 * is "Select text" now, on a sheet of its own (`select-text.ts`). The menu GTK shows over a link (open it, copy its address) stays.
 *
 * The controllers sit on the column in the capture phase: the labels claim both gestures for themselves.
 * This file draws and finds the row; whether the row can be reset to is the caller's.
 */

import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';
import Adw from '@girs/adw-1';
import Pango from '@girs/pango-1.0';

import { _, markdownBlocks, plainText, type ResetRow, type TranscriptItem } from '@lotsman/core';

import { openMenu, rootPage } from './config-row.ts';
import { boxedList } from './menu-rows.ts';
import { CSS } from './css.ts';
import type { ScrollAreaFactory } from './scroll-area.ts';
import { openSelectText } from './select-text.ts';
import type { TranscriptView } from './transcript-view.ts';

export interface RowMenuHooks {
  /** Where the menu opens: a widget that outlives the row, which is rebuilt while an answer streams. */
  readonly anchor: Gtk.Widget;
  /** Whether this chat has a conversation that could be reset at all; a read-only copy has not. */
  readonly offersReset: () => boolean;
  /** What to say about the row at `index`. Asked when the menu opens; it must not start the agent. */
  readonly resetRow: (index: number) => Promise<ResetRow>;
  readonly reset: (index: number) => void;
  readonly scrollArea?: ScrollAreaFactory | undefined;
}

/** A press a little shorter than the label's own, so that this one is there first (`TextGuard`). */
const LONG_PRESS_FACTOR = 0.9;

export class RowMenu {
  readonly #view: TranscriptView;
  readonly #hooks: RowMenuHooks;

  constructor(view: TranscriptView, hooks: RowMenuHooks) {
    this.#view = view;
    this.#hooks = hooks;
    const column = view.column;

    const click = new Gtk.GestureClick({
      button: Gdk.BUTTON_SECONDARY,
      propagationPhase: Gtk.PropagationPhase.CAPTURE,
    });
    click.connect('pressed', (_gesture, _count, x, y) => {
      const target = column.pick(x, y, Gtk.PickFlags.DEFAULT);
      if (labelOf(target)?.get_current_uri()) return;
      if (this.#open(target, { x, y }, false)) click.set_state(Gtk.EventSequenceState.CLAIMED);
    });
    column.add_controller(click);

    const press = new Gtk.GestureLongPress({
      touchOnly: true,
      delayFactor: LONG_PRESS_FACTOR,
      propagationPhase: Gtk.PropagationPhase.CAPTURE,
    });
    press.connect('pressed', (_gesture, x, y) => {
      const target = column.pick(x, y, Gtk.PickFlags.DEFAULT);
      // Holding a button is that button's business.
      if (target?.get_ancestor(Gtk.Button.$gtype)) return;
      if (this.#open(target, { x, y }, true)) press.set_state(Gtk.EventSequenceState.CLAIMED);
    });
    column.add_controller(press);

    const keys = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    keys.connect('key-pressed', (_controller, keyval, _code, state) => {
      const shifted = (state & Gdk.ModifierType.SHIFT_MASK) !== 0;
      if (keyval !== Gdk.KEY_Menu && !(shifted && keyval === Gdk.KEY_F10)) return Gdk.EVENT_PROPAGATE;
      return this.#open(column.get_root()?.get_focus() ?? null, null, false)
        ? Gdk.EVENT_STOP
        : Gdk.EVENT_PROPAGATE;
    });
    column.add_controller(keys);
  }

  /** Open the menu for the row `target` is in; `at` in the column's coordinates. False when it is in none. */
  #open(target: Gtk.Widget | null, at: { x: number; y: number } | null, touch: boolean): boolean {
    const found = this.#view.rowOf(target);
    const item = found ? this.#view.items[found.index] : undefined;
    if (!found || !item) return false;
    const { index } = found;
    const label = labelOf(target);
    const copied = selectionOf(label) ?? textOf(item);
    // Read now: the row can be built again while the menu is open.
    const pressed = label && at ? paragraphAt(label, this.#view.column, at) : '';
    const { anchor } = this.#hooks;

    openMenu(
      anchor,
      (close, nav) => {
        const list = boxedList();
        const add = (title: string, icon: string, act: () => void): Adw.ActionRow => {
          const row = new Adw.ActionRow({ title, useMarkup: false, activatable: true, subtitleLines: 0 });
          row.add_prefix(new Gtk.Image({ iconName: icon }));
          row.connect('activated', () => {
            close();
            act();
          });
          list.append(row);
          return row;
        };
        if (copied !== '') add(_('Copy'), 'edit-copy-symbolic', () => anchor.get_clipboard().set(copied));
        // A caption (who and when, a tool's state) is no text of the message.
        if (touch && label && !label.has_css_class('caption'))
          add(_('Select text'), 'edit-select-all-symbolic', () => {
            openSelectText(anchor, readable(item), pressed);
          });
        if (this.#hooks.offersReset()) {
          const row = add(_('Reset to here'), 'edit-undo-symbolic', () => this.#hooks.reset(index));
          const show = ({ enabled, subtitle }: ResetRow): void => {
            // Without a press, but not insensitive: the reason has to stay readable and reachable.
            row.activatable = enabled;
            row.subtitle = subtitle;
            row.update_state([Gtk.AccessibleState.DISABLED], [!enabled]);
            if (enabled) row.remove_css_class(CSS.rowOff);
            else row.add_css_class(CSS.rowOff);
          };
          show({ enabled: false, subtitle: '' });
          void this.#hooks.resetRow(index).then(show);
        }
        nav.add(rootPage(list, this.#hooks.scrollArea));
      },
      this.#pointAt(at, label ?? found.row),
    );
    return true;
  }

  /** The place the popover points to, in the anchor's coordinates: the pointer, or the focused text. */
  #pointAt(at: { x: number; y: number } | null, widget: Gtk.Widget): Gdk.Rectangle {
    const { anchor } = this.#hooks;
    const [ok, x, y] = at
      ? this.#view.column.translate_coordinates(anchor, at.x, at.y)
      : widget.translate_coordinates(anchor, 0, 0);
    const width = at ? 1 : widget.get_width();
    // A long answer reaches past the pane; the menu belongs where it can be seen.
    const inside = (value: number, size: number): number => Math.min(Math.max(value, 0), size - 1);
    return new Gdk.Rectangle({
      x: ok ? inside(x, anchor.get_width()) : 0,
      y: ok ? inside(y, anchor.get_height()) : 0,
      width,
      height: 1,
    });
  }
}

/** The label at or above `widget`: a press lands on it, or on what it draws inside. */
function labelOf(widget: Gtk.Widget | null): Gtk.Label | null {
  if (widget instanceof Gtk.Label) return widget;
  return (widget?.get_ancestor(Gtk.Label.$gtype) as Gtk.Label | null | undefined) ?? null;
}

/** The paragraph of `label` at a point of `column`; one label holds a run of them. */
function paragraphAt(label: Gtk.Label, column: Gtk.Widget, at: { x: number; y: number }): string {
  const [ok, x, y] = column.translate_coordinates(label, at.x, at.y);
  const [left, top] = label.get_layout_offsets();
  const [, index] = label
    .get_layout()
    .xy_to_index(Math.round((x - left) * Pango.SCALE), Math.round((y - top) * Pango.SCALE));
  // Pango counts bytes.
  const bytes = new TextEncoder().encode(label.get_text());
  const before = new TextDecoder().decode(bytes.subarray(0, ok ? index : 0));
  const start = before.lastIndexOf('\n') + 1;
  return label.get_text().slice(start).split('\n', 1)[0]!;
}

function selectionOf(label: Gtk.Label | null): string | null {
  if (!label) return null;
  const [selected, start, end] = label.get_selection_bounds();
  // Offsets count characters, not UTF-16 units.
  return selected ? Array.from(label.get_text()).slice(start, end).join('') : null;
}

function textOf(item: TranscriptItem): string {
  return item.kind === 'thought' || item.kind === 'tool' ? (item.detail ?? item.summary) : item.text;
}

/** The message as it reads on screen; "Copy" keeps the Markdown an agent wrote. */
function readable(item: TranscriptItem): string {
  return item.kind === 'agent' ? plainText(markdownBlocks(item.text)) : textOf(item);
}
