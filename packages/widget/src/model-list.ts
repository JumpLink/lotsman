/**
 * Draws the model list in groups (`core/model-list.ts` decides them): the search, the models in use and
 * recent, then one row per provider that opens.
 *
 * **Rows are built a few per frame.** About 450 of them in one go hold the main loop for many frames, and a
 * folded group builds none until it is opened. What the person did last is built first, and its first rows in
 * the same call, so an opened group or a search never shows an empty list for a frame. Measured with
 * `app/tests/probes/model-list.ts`.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  _,
  freeMark,
  modelCount,
  modelListTopTitle,
  MODELS_SHOWN_FIRST,
  moreModels,
  modelSpoken,
  modelSubtitle,
  searchModels,
  type ModelGroup,
  type ModelList,
  type ModelRow,
} from '@lotsman/core';
import { boxedList, choiceRow } from './menu-rows.ts';
import { releaseSoon } from './release.ts';

/** How long building rows may take of one frame (16 ms), which also has to lay them out and draw them. */
const BUILD_MS = 4;
/** The smallest thing a finger hits. A search entry is 34 px by itself. */
const TOUCH_PX = 44;

type Job = () => void;

/** Builds rows in slices, on the frame clock of `widget`. */
class Slices {
  readonly #widget: Gtk.Widget;
  #jobs: Job[] = [];
  #tick = 0;
  #running = false;

  constructor(widget: Gtk.Widget) {
    this.#widget = widget;
  }

  /** Do `jobs` before what still waits, the first of them now unless one of these jobs asks for them. */
  start(jobs: readonly Job[]): void {
    this.#jobs = [...jobs, ...this.#jobs];
    if (this.#running) return;
    this.#slice();
    this.#goOn();
  }

  /** Do `jobs` after everything else, from the next frame on. */
  later(jobs: readonly Job[]): void {
    this.#jobs.push(...jobs);
    this.#goOn();
  }

  /** Forget those of `jobs` that were not done yet. */
  drop(jobs: readonly Job[]): void {
    const gone = new Set(jobs);
    this.#jobs = this.#jobs.filter((job) => !gone.has(job));
  }

  #goOn(): void {
    if (this.#tick !== 0 || this.#jobs.length === 0) return;
    this.#tick = this.#widget.add_tick_callback(() => {
      this.#slice();
      if (this.#jobs.length > 0) return GLib.SOURCE_CONTINUE;
      this.#tick = 0;
      return GLib.SOURCE_REMOVE;
    });
  }

  #slice(): void {
    const until = GLib.get_monotonic_time() + BUILD_MS * 1000;
    this.#running = true;
    do this.#jobs.shift()?.();
    while (this.#jobs.length > 0 && GLib.get_monotonic_time() < until);
    this.#running = false;
  }
}

/**
 * The list with its search field. `pick` gets the index of a value of the control the list was made of.
 * `pageHeight` is how much of it the page shows before it scrolls.
 */
export function modelListView(
  list: ModelList,
  pick: (index: number) => void,
  pageHeight: number,
): Gtk.Widget {
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  const slices = new Slices(box);
  const entry = new Gtk.SearchEntry({ placeholderText: _('Search'), heightRequest: TOUCH_PX });
  entry.update_property([Gtk.AccessibleProperty.LABEL], [_('Search all models')]);
  box.append(entry);

  const groups = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  let found = linkedList();
  const none = new Gtk.Label({ label: _('No model found'), useMarkup: false, cssClasses: ['dim-label'] });
  found.visible = none.visible = false;
  for (const part of [groups, found, none]) box.append(part);

  if (list.top.length > 0) {
    const top = linkedList();
    const title = modelListTopTitle(list);
    top.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    for (const row of list.top) top.append(modelRow(row, true, pick));
    groups.append(new Gtk.Label({ label: title, useMarkup: false, xalign: 0, cssClasses: ['heading'] }));
    groups.append(top);
  }
  const providers = linkedList();
  groups.append(providers);
  // From the next frame on: the one that opens the menu has the menu itself to build.
  slices.later(list.groups.map((group) => () => providers.append(groupRow(group, slices, pick))));

  let filling: readonly Job[] = [];
  const clear = (): void => {
    slices.drop(filling);
    filling = [];
    // A list of its own per search: taking many rows out of the one on screen is a layout for each.
    const before = found;
    found = linkedList();
    box.insert_child_after(found, before);
    box.remove(before);
    slices.later(takeApart(before));
  };
  entry.connect('search-changed', () => {
    clear();
    const rows = searchModels(list, entry.text);
    // The page stands on its lower edge: with fewer hits it got lower, and the field moved down under the
    // person's fingers. So it stays as high as it was when the search began.
    if (rows === null) box.heightRequest = -1;
    else if (groups.visible) box.heightRequest = Math.min(box.get_height(), pageHeight);
    groups.visible = rows === null;
    found.visible = rows !== null && rows.length > 0;
    none.visible = rows?.length === 0;
    if (rows === null) return;
    const target = found;
    filling = rowJobs(rows, true, pick, slices, {
      add: (row) => target.append(row),
      remove: (row) => target.remove(row),
    });
    slices.start(filling);
    entry.announce(
      rows.length === 0 ? none.label : modelCount(rows.length),
      Gtk.AccessibleAnnouncementPriority.MEDIUM,
    );
  });
  // Enter goes to the results and picks nothing: the first one can be a model nobody meant.
  entry.connect('activate', () => void (found.visible && found.child_focus(Gtk.DirectionType.TAB_FORWARD)));
  // An arrow key does not leave a text field by itself, nor a list at its end.
  const keys = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
  keys.connect('key-pressed', (_keys, key) => {
    if (key !== Gdk.KEY_Down) return Gdk.EVENT_PROPAGATE;
    const next = found.visible ? found : groups;
    return next.child_focus(Gtk.DirectionType.TAB_FORWARD);
  });
  entry.add_controller(keys);
  return box;
}

/** Let go of a list that left the window, a row at a time: whole, it is one long job for `releaseSoon`. */
function takeApart(list: Gtk.ListBox): Job[] {
  const jobs: Job[] = [];
  for (let row = list.get_first_child(); row; row = row.get_next_sibling()) {
    const gone = row;
    jobs.push(() => {
      list.remove(gone);
      releaseSoon(gone);
    });
  }
  return [...jobs, () => releaseSoon(list)];
}

/** A list whose arrow keys go on into the next list instead of stopping at its end. */
function linkedList(): Gtk.ListBox {
  const list = boxedList();
  list.connect('keynav-failed', (_list, direction) => {
    const { UP, DOWN, TAB_BACKWARD, TAB_FORWARD } = Gtk.DirectionType;
    if (direction !== UP && direction !== DOWN) return false;
    return list.get_root()?.child_focus(direction === UP ? TAB_BACKWARD : TAB_FORWARD) ?? false;
  });
  return list;
}

function groupRow(group: ModelGroup, slices: Slices, pick: (index: number) => void): Adw.ExpanderRow {
  const row = new Adw.ExpanderRow({
    title: group.title,
    subtitle: modelCount(group.rows.length),
    useMarkup: false,
    titleLines: 1,
  });
  let filled = false;
  const fill = (): void => {
    if (filled || !row.expanded) return;
    filled = true;
    const into = {
      add: (model: Gtk.Widget) => row.add_row(model),
      remove: (model: Gtk.Widget) => row.remove(model),
    };
    slices.start(rowJobs(group.rows, false, pick, slices, into));
  };
  row.connect('notify::expanded', fill);
  row.expanded = !group.folded;
  return row;
}

/** The first of `rows`, and a row that adds the others when it is pressed. */
function rowJobs(
  rows: readonly ModelRow[],
  withProvider: boolean,
  pick: (index: number) => void,
  slices: Slices,
  list: { add(row: Gtk.Widget): void; remove(row: Gtk.Widget): void },
): Job[] {
  const job = (model: ModelRow) => () => list.add(modelRow(model, withProvider, pick));
  const left = rows.slice(MODELS_SHOWN_FIRST);
  const jobs = rows.slice(0, MODELS_SHOWN_FIRST).map(job);
  if (left.length === 0) return jobs;
  const more = (): void => {
    const row = choiceRow(moreModels(left.length), null, false);
    row.connect('activated', () => {
      const [first, ...others] = left;
      const next = modelRow(first!, withProvider, pick);
      list.add(next);
      // The focus goes on in the new rows, not back to the top.
      next.grab_focus();
      list.remove(row);
      releaseSoon(row);
      slices.start(others.map(job));
    });
    list.add(row);
  };
  return [...jobs, more];
}

function modelRow(model: ModelRow, withProvider: boolean, pick: (index: number) => void): Adw.ActionRow {
  const row = choiceRow(model.name, modelSubtitle(model, withProvider), model.current);
  // Names of one family differ at their end, which is what one line cuts off at 360 px.
  row.titleLines = 2;
  const mark = freeMark(model);
  if (mark !== null) {
    const label = new Gtk.Label({ label: mark, useMarkup: false, cssClasses: ['dim-label', 'caption'] });
    row.add_suffix(label);
  }
  row.update_property(
    [Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION],
    [model.name, modelSpoken(model)],
  );
  row.connect('activated', () => pick(model.index));
  return row;
}
