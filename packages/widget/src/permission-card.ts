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
import { shortenHome, toolIcon, wordsOfApp, type ToolPresentation, type ToolPresenter } from './tool-line.ts';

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

/** How tall a card's input or change may grow before it scrolls, in pixels: a 360 px phone. */
const PREVIEW_MAX_HEIGHT = 240;
/** On the talk view, where the large control has to stay in sight as well. */
const TALK_PREVIEW_MAX_HEIGHT = 110;
/** How much of a raw input a card shows; the rest is cut with a note. */
const INPUT_CHARS = 8000;

function capInput(input: string): string {
  return input.length <= INPUT_CHARS ? input : `${input.slice(0, INPUT_CHARS)}\n…`;
}

/** Agent text in a monospace label that scrolls once it is taller than `maxHeight`. */
function scrolled(body: string, maxHeight: number): Gtk.Widget {
  const label = new Gtk.Label({
    label: body,
    useMarkup: false,
    xalign: 0,
    yalign: 0,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    cssClasses: [CSS.mono, 'caption'],
  });
  return new Gtk.ScrolledWindow({
    child: label,
    hscrollbarPolicy: Gtk.PolicyType.NEVER,
    propagateNaturalHeight: true,
    maxContentHeight: maxHeight,
  });
}

/** Text that must be read whole before an answer, so it wraps instead of losing its middle. */
function whole(label: string, cssClasses: readonly string[]): Gtk.Label {
  return new Gtk.Label({
    label,
    useMarkup: false,
    xalign: 0,
    hexpand: true,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    cssClasses: [...cssClasses],
  });
}

/**
 * What the card offers: allow once, allow always (this chat), decline. Missing kinds are simply absent.
 * `talk`: for the talk view, where nobody may be looking closely: "Decline" and "Allow" look the same.
 */
export function buildPermissionCard(
  question: PermissionQuestion,
  onAnswer: (optionId: string | null) => void,
  showInput = false,
  words: ToolPresentation | null = null,
  talk = false,
): Gtk.Widget {
  const { view } = question;
  const maxHeight = talk ? TALK_PREVIEW_MAX_HEIGHT : PREVIEW_MAX_HEIGHT;
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: ['card', CSS.toolCard, CSS.confirmCard],
  });
  const head = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 10 });
  head.append(new Gtk.Image({ iconName: words?.icon ?? toolIcon(view.kind), pixelSize: 16 }));
  head.append(words ? whole(words.title, [CSS.toolTitle]) : text(view.tool, [CSS.toolTitle]));
  card.append(head);
  // The app's words say what it is for; what is really called stays under them, with its input.
  if (words) {
    if (words.subtitle !== undefined) card.append(whole(words.subtitle, ['caption']));
    card.append(whole(view.tool, [CSS.dim, CSS.mono, 'caption']));
  }
  // A subagent's question is asked here, in its parent's chat (ADR 0016): say whose it is.
  if (view.subagent !== undefined) {
    card.append(text(fmt(_('Subagent: {name}'), { name: view.subagent }), [CSS.dim, 'caption']));
  } else if (view.foreign === true) {
    card.append(text(_('From another session'), [CSS.dim, 'caption']));
  }
  if (view.answering !== undefined) {
    card.append(text(fmt(_('While answering {session}'), { session: view.answering }), [CSS.dim, 'caption']));
  }

  const home = GLib.get_home_dir();
  const where = view.locations[0];
  if (where !== undefined) {
    card.append(text(shortenHome(where, home), [CSS.dim, CSS.mono, 'caption']));
  }
  // **The raw input, when no tool line shows the call** (guardrail 2): a subagent's or another
  // session's call has no line in this transcript, and an MCP or fetch call must not be approved on its
  // title alone. Capped, in a scroller.
  if (showInput) {
    const input = view.rawInput === null ? _('The agent did not send the input.') : capInput(view.rawInput);
    card.append(scrolled(input, maxHeight));
  }
  // The change, whole, in a scroller: for a subagent no tool line has the rest, and an AIR request's
  // raw input has lost the file text.
  const changes = changesText(view);
  if (changes !== null) card.append(scrolled(changes, maxHeight));
  else if (showInput && view.changeNotShown === true) {
    card.append(text(_('The change is not shown: the agent did not send it.'), [CSS.dim, 'caption']));
  }

  const once = view.options.find((option) => option.kind === 'allow_once');
  const always = view.options.find((option) => option.kind === 'allow_always');
  const reject = view.options.find((option) => option.kind === 'reject_once');

  // Two answers, side by side and the same size, across the whole card: a question is answered with
  // a thumb, and two small buttons in a corner made the decline the harder one to hit.
  const buttons = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    homogeneous: true,
    marginTop: 4,
  });
  const button = (label: string, optionId: string | null, css: string[] = []): Gtk.Button => {
    const widget = new Gtk.Button({ label, hexpand: true, cssClasses: css });
    widget.set_focus_on_click(false);
    widget.connect('clicked', () => onAnswer(optionId));
    return widget;
  };
  // With no rejecting option the agent offered, "Decline" answers nothing — the fail-closed dismissal.
  buttons.append(button(_('Decline'), reject?.optionId ?? null));
  if (once) buttons.append(button(_('Allow'), once.optionId, talk ? [] : ['suggested-action']));
  card.append(buttons);
  // The lasting answer is the rare one, so it is a flat line under the two: still a full-size
  // target, but not a third button competing with the choice above it.
  if (always) card.append(button(_('Always in this chat'), always.optionId, ['flat', CSS.cardQuietAction]));
  return card;
}

/** Where cards go: the transcript's column, in place of the old modal. Same shape as `PermissionDialog`. */
export interface CardHost {
  addCard(card: Gtk.Widget): () => void;
  /** Whether the transcript has a tool line for this call, which then shows its input and change. */
  hasToolLine?(toolCallId: string): boolean;
}

export class PermissionCards {
  readonly #host: CardHost;
  readonly #open = new Map<string, (id?: string | null) => void>();
  readonly #calls = new Map<string, string>();
  readonly #cards = new Map<string, Gtk.Widget>();
  readonly #onWaiting: (toolCallIds: ReadonlySet<string>) => void;
  readonly #presenter: ToolPresenter | undefined;

  constructor(
    host: CardHost,
    onWaiting: (toolCallIds: ReadonlySet<string>) => void = () => {},
    presenter?: ToolPresenter,
  ) {
    this.#host = host;
    this.#presenter = presenter;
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
        this.#cards.delete(question.id);
        remove?.();
        this.#report();
        resolve(id);
      };
      const { view } = question;
      const lined = view.toolCallId !== undefined && this.#host.hasToolLine?.(view.toolCallId) === true;
      const showInput = view.subagent !== undefined || view.foreign === true || !lined;
      const words = this.#words(question);
      const card = buildPermissionCard(question, finish, showInput || words !== null, words);
      this.#cards.set(question.id, card);
      remove = this.#host.addCard(card);
      this.#open.set(question.id, (id = null) => finish(id));
      if (question.view.toolCallId !== undefined) this.#calls.set(question.id, question.view.toolCallId);
      this.#report();
    });
  }

  #words(question: PermissionQuestion): ToolPresentation | null {
    return wordsOfApp(question.view, this.#presenter, (line) => console.warn(`lotsman: ${line}`));
  }

  /** A second card for an open question, on the talk view. No tool line stands above it, so it shows the input. */
  talkCard(question: PermissionQuestion): Gtk.Widget {
    const answer = (optionId: string | null): void => this.settle(question.id, optionId);
    return buildPermissionCard(question, answer, true, this.#words(question), true);
  }

  /** The card of an open question, for a jump to it (ADR 0034). */
  card(questionId: string): Gtk.Widget | null {
    return this.#cards.get(questionId) ?? null;
  }

  /** Answer one open question from elsewhere (another device); a no-op once it is gone. */
  settle(questionId: string, optionId: string | null): void {
    this.#open.get(questionId)?.(optionId);
  }

  /** Take every card down; each question reads as dismissed, which the core fails closed. */
  close(): void {
    // A copy: each `finish` takes its own entry out of the map this would otherwise be walking.
    for (const finish of Array.from(this.#open.values())) finish();
  }
}
