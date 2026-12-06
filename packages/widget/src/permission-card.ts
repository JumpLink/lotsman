/**
 * The permission question as a card in the transcript, where the agent asked it.
 *
 * **A card, not a dialog, so a question can never be waiting out of sight.** An agent that reads three
 * files asks three questions at once; behind a modal the second and third stayed queued with nothing on
 * screen, and their tool lines sat at "pending" until the turn ended. Every question is a card on
 * arrival, each answered by its own id (`PermissionDesk` `stack`).
 *
 * This file renders and nothing else: which options exist, what an answer means and what a dismissal
 * is stay in `@lotsman/core`. No button takes the focus and none is the default — a stray Enter must not
 * allow anything, the rule `permission-dialog.ts` keeps.
 */
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, changesText, fmt, type PermissionQuestion } from '@lotsman/core';

import { CSS } from './css.ts';
import { shortenHome, toolIcon } from './tool-line.ts';

function text(label: string, cssClasses: readonly string[]): Gtk.Label {
  return new Gtk.Label({
    label,
    useMarkup: false,
    xalign: 0,
    hexpand: true,
    ellipsize: Pango.EllipsizeMode.MIDDLE,
    tooltipText: label,
    cssClasses: [...cssClasses],
  });
}

/** How many lines of a change a card shows before it cuts. */
const CHANGE_PREVIEW_LINES = 12;

/** What the card offers: allow once, allow always (this chat), decline. Missing kinds are simply absent. */
export function buildPermissionCard(
  question: PermissionQuestion,
  onAnswer: (optionId: string | null) => void,
): Gtk.Widget {
  const { view } = question;
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: ['card', CSS.toolCard, CSS.confirmCard],
  });
  const head = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 10 });
  head.append(new Gtk.Image({ iconName: toolIcon(view.kind), pixelSize: 16 }));
  head.append(text(view.tool, [CSS.toolTitle]));
  card.append(head);
  // A subagent's question is asked here, in its parent's chat (ADR 0016): say whose it is.
  if (view.subagent !== undefined) {
    card.append(text(fmt(_('Subagent: {name}'), { name: view.subagent }), [CSS.dim, 'caption']));
  }

  const home = GLib.get_home_dir();
  const where = view.locations[0];
  if (where !== undefined) {
    card.append(text(shortenHome(where, home), [CSS.dim, CSS.mono, 'caption']));
  }
  // The change, when the tool line cannot show it: a subagent's call is not in this transcript, and an
  // AIR request's raw input has lost the file text. A few lines; the tool line has the rest.
  const changes = changesText(view);
  if (changes !== null) {
    card.append(
      new Gtk.Label({
        label: changes,
        useMarkup: false,
        xalign: 0,
        wrap: true,
        wrapMode: Pango.WrapMode.WORD_CHAR,
        lines: CHANGE_PREVIEW_LINES,
        ellipsize: Pango.EllipsizeMode.END,
        cssClasses: [CSS.mono, 'caption'],
      }),
    );
  }

  const once = view.options.find((option) => option.kind === 'allow_once');
  const always = view.options.find((option) => option.kind === 'allow_always');
  const reject = view.options.find((option) => option.kind === 'reject_once');

  const buttons = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    halign: Gtk.Align.END,
  });
  const button = (label: string, optionId: string | null, css: string[] = []): Gtk.Button => {
    const widget = new Gtk.Button({ label, cssClasses: css });
    widget.set_focus_on_click(false);
    widget.connect('clicked', () => onAnswer(optionId));
    return widget;
  };
  // With no rejecting option the agent offered, "Decline" answers nothing — the fail-closed dismissal.
  buttons.append(button(_('Decline'), reject?.optionId ?? null));
  if (once) buttons.append(button(_('Allow'), once.optionId, ['suggested-action']));
  card.append(buttons);
  if (always) {
    // Same right edge as the two buttons above, the same weight as a button: not a loose caption.
    const lasting = button(_('Always in this chat'), always.optionId);
    lasting.halign = Gtk.Align.END;
    card.append(lasting);
  }
  return card;
}

/** Where cards go: the transcript's column, in place of the old modal. Same shape as `PermissionDialog`. */
export interface CardHost {
  addCard(card: Gtk.Widget): () => void;
}

export class PermissionCards {
  readonly #host: CardHost;
  readonly #open = new Map<string, () => void>();
  readonly #calls = new Map<string, string>();
  readonly #onWaiting: (toolCallIds: ReadonlySet<string>) => void;

  constructor(host: CardHost, onWaiting: (toolCallIds: ReadonlySet<string>) => void = () => {}) {
    this.#host = host;
    this.#onWaiting = onWaiting;
  }

  #report(): void {
    this.#onWaiting(new Set(this.#calls.values()));
  }

  /** The ids of the questions still on screen. */
  get questions(): string[] {
    return [...this.#open.keys()];
  }

  show(question: PermissionQuestion): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      let remove: (() => void) | null = null;
      const finish = (id: string | null): void => {
        if (!this.#open.delete(question.id)) return;
        this.#calls.delete(question.id);
        remove?.();
        this.#report();
        resolve(id);
      };
      remove = this.#host.addCard(buildPermissionCard(question, finish));
      this.#open.set(question.id, () => finish(null));
      if (question.view.toolCallId !== undefined) this.#calls.set(question.id, question.view.toolCallId);
      this.#report();
    });
  }

  /** Take every card down; each question reads as dismissed, which the core fails closed. */
  close(): void {
    for (const finish of [...this.#open.values()]) finish();
  }
}
