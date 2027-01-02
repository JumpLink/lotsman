/**
 * The running-tasks strip above the composer: the agent's background jobs and subagents (ADR 0016).
 *
 * **Why it exists.** A backgrounded command is `completed` as a tool call the moment it detaches, and a
 * subagent is one dim "Running" word in the transcript; once the turn has ended the working bar is gone
 * too, so nothing on screen said the agent was still at work. The strip says it — "2 tasks running" —
 * and opens to one row per task: the agent's title, what it is and for how long, a still icon, and Stop
 * where the agent takes one.
 *
 * **It only renders.** What runs, what the summary says and what a state is called are decided in
 * `@lotsman/core`'s `agent-tasks.ts`, and when a short one may change the line in `task-strip-pace.ts`;
 * this file draws an `AgentTasksView`.
 *
 * A `Gtk.Expander` for the same reason the transcript's disclosures are one: keyboard handling and the
 * accessible expanded state come with it. Nothing in it moves: a task outlives a turn, and a spinner
 * that turns for as long as it runs kept the window redrawing at 60 frames a second (`taskIcon`).
 */

import Gtk from '@girs/gtk-4.0';
import GLib from '@girs/glib-2.0';
import {
  _,
  fmt,
  taskCaption,
  taskElapsed,
  taskIcon,
  TaskStripPace,
  type AgentTask,
  type AgentTasksView,
} from '@lotsman/core';

import { scrollArea, type ScrollAreaFactory } from './scroll-area.ts';

const ICON_PX = 16;
/** The times on screen are in minutes; twice a minute keeps them honest and draws a frame only on a change. */
const TIME_TICK_S = 30;

/**
 * A still icon, never a spinner: `taskIcon` says why. Hidden from assistive tech: the row's label says it.
 * `accessibleRole` is construct-only, so it goes in here rather than being set afterwards.
 */
function icon(): Gtk.Image {
  return new Gtk.Image({
    pixelSize: ICON_PX,
    valign: Gtk.Align.CENTER,
    cssClasses: ['dim-label'],
    accessibleRole: Gtk.AccessibleRole.PRESENTATION,
  });
}

function line(text: string, cssClasses: string[]): Gtk.Label {
  return new Gtk.Label({
    label: text,
    xalign: 0,
    hexpand: true,
    // One line each and ellipsized: at the 360 px phone floor a title can be longer than the row, and a
    // strip that wraps grows into the transcript it sits under.
    ellipsize: 3,
    singleLineMode: true,
    widthChars: 1,
    cssClasses,
  });
}

interface TaskRow {
  readonly widget: Gtk.Widget;
  /** Say the running time as of now. */
  readonly refresh: () => void;
}

function buildRow(
  task: AgentTask,
  onStop: (id: string) => void,
  onOpen: ((sessionId: string) => void) | undefined,
): TaskRow {
  const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 });
  const head = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8, hexpand: true });
  const state = icon();
  state.iconName = taskIcon(task);
  head.append(state);
  const text = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, hexpand: true });
  const caption = line('', ['dim-label', 'caption']);
  text.append(line(task.title, []));
  text.append(caption);
  head.append(text);
  const child = task.childSessionId;
  // A subagent with a session of its own has a page to go to (ADR 0051).
  let named: Gtk.Widget = row;
  if (child !== undefined && onOpen) {
    named = new Gtk.Button({ child: head, hexpand: true, cssClasses: ['flat'] });
    (named as Gtk.Button).connect('clicked', () => onOpen(child));
    row.append(named);
  } else row.append(head);
  if (task.canStop) {
    const stop = new Gtk.Button({
      iconName: 'media-playback-stop-symbolic',
      tooltipText: fmt(_('Stop {title}'), { title: task.title }),
      sensitive: !task.stopping,
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat', 'circular'],
    });
    stop.connect('clicked', () => onStop(task.id));
    row.append(stop);
  }
  // The title alone in the tooltip: the full text when the row ellipsized it.
  row.tooltipText = task.title;
  const refresh = () => {
    const now = taskCaption(task, Date.now());
    if (caption.label === now) return;
    caption.label = now;
    named.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [fmt(_('{title}: {state}'), { title: task.title, state: now })],
    );
  };
  refresh();
  return { widget: row, refresh };
}

/** The tallest the open list grows before it scrolls. */
const TASK_LIST_MAX_HEIGHT_PX = 160;

export class TaskStrip {
  readonly widget: Gtk.Expander;
  readonly #summary = line('', []);
  readonly #headIcon = icon();
  /** How long the oldest task has run. */
  readonly #time = new Gtk.Label({ cssClasses: ['dim-label', 'numeric'] });
  readonly #rows = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    marginTop: 6,
    marginStart: 4,
  });
  #view: AgentTasksView | null = null;
  #drawn: TaskRow[] = [];
  #timer = 0;
  readonly #pace = new TaskStripPace();
  /** The look the pace asked for: once, and only while something is about to change. */
  #again = 0;
  readonly #onStop: (id: string) => void;
  readonly #onOpen: ((sessionId: string) => void) | undefined;

  /**
   * `scroller`: the host's touch scroller for the open list; absent, a `Gtk.ScrolledWindow`. `onOpen`: show a
   * subagent's own session; absent, its row only names it.
   */
  constructor(
    onStop: (id: string) => void,
    scroller?: ScrollAreaFactory,
    onOpen?: (sessionId: string) => void,
  ) {
    this.#onStop = onStop;
    this.#onOpen = onOpen;
    const head = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 });
    head.append(this.#headIcon);
    head.append(this.#summary);
    head.append(this.#time);
    // Capped, so five subagents opened on a 360 px phone cannot push the composer off the screen.
    const list = scrollArea(scroller, this.#rows, {
      propagateNaturalHeight: true,
      maxContentHeight: TASK_LIST_MAX_HEIGHT_PX,
    });
    this.widget = new Gtk.Expander({
      labelWidget: head,
      child: list,
      expanded: false,
      visible: false,
      // A strip that resized the window would move what the pointer was aiming at, as in the transcript.
      resizeToplevel: false,
      cssClasses: ['caption'],
    });
    // Only while it is on screen: a chat in the background has nobody to tell the time.
    this.widget.connect('map', () => {
      this.#refresh();
      this.#timer ||= GLib.timeout_add_seconds(GLib.PRIORITY_LOW, TIME_TICK_S, () => {
        this.#refresh();
        return GLib.SOURCE_CONTINUE;
      });
    });
    this.widget.connect('unmap', () => {
      if (this.#timer) GLib.source_remove(this.#timer);
      this.#timer = 0;
    });
  }

  #refresh(): void {
    const oldest = this.#view?.running[0];
    const time = oldest ? taskElapsed(oldest.startedAt, Date.now()) : '';
    if (this.#time.label !== time) this.#time.label = time;
    for (const row of this.#drawn) row.refresh();
  }

  /** What runs now in `chat`. A task that has only just started is drawn later, or never. */
  setView(tasks: AgentTasksView, chat: string | null = null): void {
    if (this.#again) GLib.source_remove(this.#again);
    this.#again = 0;
    const { view, againInMs } = this.#pace.next(tasks, chat, Date.now());
    if (againInMs !== null)
      this.#again = GLib.timeout_add(GLib.PRIORITY_DEFAULT, againInMs, () => {
        this.#again = 0;
        this.setView(tasks, chat);
        return GLib.SOURCE_REMOVE;
      });
    this.#draw(view);
  }

  /** Draw a decided view. Rebuilt rather than diffed: a handful of rows at most. */
  #draw(view: AgentTasksView): void {
    this.#view = view;
    this.widget.visible = view.visible;
    if (!view.visible) {
      // Closed again for the next time, so a strip that comes back does not open over the composer.
      this.widget.expanded = false;
      return;
    }
    this.#summary.label = view.summary;
    this.widget.tooltipText = view.summary;
    // The head shows activity if anything runs, not whatever the first task happens to be doing. A line that
    // says what ended keeps the icon it had.
    const head = view.running.find((task) => task.state === 'running') ?? view.running[0];
    if (head) this.#headIcon.iconName = taskIcon(head);
    let child = this.#rows.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#rows.remove(child);
      child = next;
    }
    this.#drawn = view.running.map((task) => buildRow(task, this.#onStop, this.#onOpen));
    for (const row of this.#drawn) this.#rows.append(row.widget);
    this.#refresh();
  }

  /** The view last drawn, for the headless probe. */
  get view(): AgentTasksView | null {
    return this.#view;
  }
}
