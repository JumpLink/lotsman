/**
 * The running-tasks strip above the composer: the agent's background jobs and subagents (ADR 0016).
 *
 * **Why it exists.** A backgrounded command is `completed` as a tool call the moment it detaches, and a
 * subagent is one dim "Running" word in the transcript; once the turn has ended the working bar is gone
 * too, so nothing on screen said the agent was still at work. The strip says it — "2 tasks running" —
 * and opens to one row per task: the agent's title, its last step, a still icon.
 *
 * **It only renders.** What runs, what the summary says and what a state is called are decided in
 * `@lotsman/core`'s `agent-tasks.ts`; this file draws an `AgentTasksView`.
 *
 * A `Gtk.Expander` for the same reason the transcript's disclosures are one: keyboard handling and the
 * accessible expanded state come with it. Nothing in it moves: a task outlives a turn, and a spinner
 * that turns for as long as it runs kept the window redrawing at 60 frames a second (`taskIcon`).
 */

import Gtk from '@girs/gtk-4.0';
import { _, fmt, taskIcon, taskStateLabel, type AgentTask, type AgentTasksView } from '@lotsman/core';

import { scrollArea, type ScrollAreaFactory } from './scroll-area.ts';

const ICON_PX = 16;

/**
 * A still icon, never a spinner: `taskIcon` says why. Hidden from assistive tech: the row's label says it.
 * `accessibleRole` is construct-only, so it goes in here rather than being set afterwards.
 */
function activity(task: AgentTask): Gtk.Widget {
  return new Gtk.Image({
    iconName: taskIcon(task),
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

function buildRow(task: AgentTask): Gtk.Widget {
  const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 });
  row.append(activity(task));
  const text = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, hexpand: true });
  const state = taskStateLabel(task);
  const caption = task.lastStep ?? state;
  text.append(line(task.title, []));
  text.append(line(caption, ['dim-label', 'caption']));
  row.append(text);
  // The title alone in the tooltip: the full text when the row ellipsized it.
  row.tooltipText = task.title;
  row.update_property(
    [Gtk.AccessibleProperty.LABEL],
    [
      task.lastStep === null
        ? fmt(_('{title}: {state}'), { title: task.title, state })
        : fmt(_('{title}: {state}, {step}'), { title: task.title, state, step: task.lastStep }),
    ],
  );
  return row;
}

/** The tallest the open list grows before it scrolls. */
const TASK_LIST_MAX_HEIGHT_PX = 160;

export class TaskStrip {
  readonly widget: Gtk.Expander;
  readonly #summary = line('', []);
  readonly #headIcon = new Gtk.Box();
  readonly #rows = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    marginTop: 6,
    marginStart: 4,
  });
  #view: AgentTasksView | null = null;

  /** `scroller`: the host's touch scroller for the open list; absent, a `Gtk.ScrolledWindow`. */
  constructor(scroller?: ScrollAreaFactory) {
    const head = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8 });
    head.append(this.#headIcon);
    head.append(this.#summary);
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
  }

  /** Draw a decided view. Rebuilt rather than diffed: a handful of rows at most. */
  setView(view: AgentTasksView): void {
    this.#view = view;
    this.widget.visible = view.visible;
    if (!view.visible) {
      // Closed again for the next time, so a strip that comes back does not open over the composer.
      this.widget.expanded = false;
      return;
    }
    this.#summary.label = view.summary;
    this.widget.tooltipText = view.summary;
    let child = this.#headIcon.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#headIcon.remove(child);
      child = next;
    }
    // The head shows activity if anything runs, not whatever the first task happens to be doing.
    const head = view.running.find((task) => task.state === 'running') ?? view.running[0];
    if (head) this.#headIcon.append(activity(head));
    child = this.#rows.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#rows.remove(child);
      child = next;
    }
    for (const task of view.running) this.#rows.append(buildRow(task));
  }

  /** The view last drawn, for the headless probe. */
  get view(): AgentTasksView | null {
    return this.#view;
  }
}
