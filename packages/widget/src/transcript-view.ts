/**
 * The conversation: a transcript of records drawn as a conversation.
 *
 * **Every piece of text in here reaches a `Gtk.Label` with `useMarkup: false`, and that is the whole
 * reason this file has a rule instead of a habit.** GTK parses a label's text as Pango markup the
 * moment the property is assigned, and refuses a string it cannot parse *silently* — the row renders
 * empty, with a Gtk-WARNING on a stderr nobody reads. The text here is the agent's own words and its
 * tool titles, which in practice contain `Array<T>`, `a < b`, `<<<<<<< HEAD` and bare `&`. The flag
 * goes in the **constructor**: the parse happens on assignment, so a later `set_use_markup(false)` is
 * too late (measured, and `css.ts` carries the same warning about a different property). Every label
 * in this file is built by the one function that does it, which is why there is no second place to
 * forget. **The one exception is the agent's answer** (`agent-message.ts`), whose labels are Pango markup
 * from `core/markdown.ts`: it escapes every agent byte before it adds a tag of its own, so the rule's
 * point (agent text is never parsed as markup) still holds.
 *
 * **The disclosure is a `Gtk.Expander`, and it is that because of a measurement, not a preference.**
 * The first version built the same line by hand — a flat `Gtk.Button` plus a `Gtk.Revealer` — which
 * looked equivalent and was not: `Gtk.Button`'s `'clicked'` fires for a *mouse* click, while the
 * keyboard reaches a focused button through `gtk_widget_activate()`, and that emits `'activate'`
 * only. Measured here: after `button.activate()`, `clicked=0, activate=1`, so Enter and Space on a
 * focused tool row did nothing at all. Hand-rolling the interaction means re-deriving GTK's own,
 * and getting it subtly wrong; `Gtk.Expander` is that interaction, already keyboard- and
 * screen-reader-correct, and it maintains the `EXPANDED` accessible state by itself. A line with
 * nothing behind it is not a disclosure at all and gets no expander — see `buildDisclosure`.
 *
 * **`Gtk.Expander`'s own title label is not used** — `labelWidget` is, and the widget is the same
 * `buildLabel` every other piece of agent text goes through. That is what keeps the markup rule
 * above enforced in this file rather than delegated to a widget whose internals it cannot check;
 * `useMarkup` stays `false` in the one place that constructs a label.
 *
 * **The width cap is an `Adw.Clamp` because nothing in CSS can do it.** GTK 4 removed `max-width` —
 * the parser rejects it with *"No property named …"* and the stylesheet still loads — and
 * `max-width-chars` on a label that also ellipsizes caps nothing (measured, in troedler). The clamp
 * is the only mechanism here that caps a natural width without also ellipsizing, and HIG's explicit
 * advice for a text-heavy surface. 720 px is the plan's number; it happens to equal the sidebar
 * breakpoint, which is a coincidence — one caps the pane, the other is a measure.
 *
 * **The person's messages are bubbles and the agent's answers are not**, which is `agent-message.ts`'s
 * own argument: a bubble suits a line somebody typed, and the answer is the body text of the page. An
 * answer carries a caption above it — the agent's name and the time the message was recorded — and a
 * tool call is a card (icon, title, status capsule). Both are read from what the record holds; a line
 * older lotsman wrote has no kind, so see `tool-line.ts` for what the icon is then a guess from, and for
 * how a host's `toolPresenter` may retitle its own calls. A host line is a plain row. An answer's caption and a code block carry a copy button; there are
 * no other per-item controls. Everything on screen is something the transcript actually holds; a control that points at nothing is the one thing this
 * window's own header forbids.
 */

import { ChatBackground } from './chat-background.ts';
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';
import System from 'system';

import {
  endsInFailure,
  type EntryNotice,
  type FragmentAnswer,
  type TranscriptEntry,
  type TurnFailure,
} from '@lotsman/session';

import {
  CONFIRMATION_HOST_TYPE,
  confirmationForCard,
  type Confirmation,
  type ConfirmationBook,
  _,
  fmt,
  followLanded,
  followTarget,
  followOnAppend,
  isAtBottom,
  resolveFollow,
  shouldRetryFollow,
  stoppedForMemory,
  createThrottle,
  TranscriptProjection,
  anchoredValue,
  earlierWindowStart,
  fillStep,
  openWindowStart,
  trimmedWindowStart,
  wantsEarlier,
  TRANSCRIPT_FILL_MS,
  TRANSCRIPT_FIRST_ROWS,
  type AdjustmentSignal,
  type Throttle,
  type ToolItem,
  type TranscriptItem,
  answerText,
  type AgentItem,
  startOf,
  type LiveBlock,
  type FragmentAnswers,
  steeredCaption,
  deliveryLabel,
  sendAgainLabel,
  type Undelivered,
  failureText,
  linksIn,
  takesFullWidth,
  type ChatPages,
} from '@lotsman/core';
import { AgentMessage, buildFragmentMessage } from './agent-message.ts';
import { CONTENT_MAX_WIDTH_PX } from './constants.ts';
import { buildConfirmationCard } from './confirmation-card.ts';
import { buildCodeCard } from './code-view.ts';
import { CSS } from './css.ts';
import { FragmentButtons, type AnswerState } from './fragment-buttons.ts';
import { FragmentForm, startDraft } from './fragment-form.ts';
import { FragmentPage } from './fragment-page.ts';
import { FragmentSliders } from './fragment-sliders.ts';
import { previewTexture } from './image-attachment.ts';
import { fixedPicture, thumbSize } from './image-strip.ts';
import { buildMediaStrip } from './media-preview.ts';
import { mediaRefsOfInput, type MediaRef } from './media-refs.ts';
import { releaseSoon } from './release.ts';
import {
  shortenHome,
  parseToolLine,
  toolDetail,
  toolRow,
  TOOL_FALLBACK_ICON,
  type ToolLine,
  type ToolPresenter,
  type ToolRow,
} from './tool-line.ts';
import { WorkingNote, type NoteKind } from './working-note.ts';

/**
 * The conversation's measure is `CONTENT_MAX_WIDTH_PX`, not a constant of this file.
 *
 * **The composer shares it, and sharing is the point.** The entry you type into and the answer above
 * it are one column; a transcript capped at 720 under an entry capped at 700 puts the cursor nowhere
 * near what it is answering. `constants.ts` carries the number and the reasoning. This file's clamp is
 * the mechanism — `Adw.Clamp`, because it is the only thing here that caps a natural width without
 * also ellipsizing.
 */

/**
 * Gap between two items in the column, in logical pixels.
 *
 * **Larger than any item's own internal padding, and it is the only gap there is.** It was 4 px
 * against a 10 px `margin-bottom` on `.lotsman-bubble`, which made the rhythm the sum of two numbers
 * in two files — and only bubbles paid the margin, so the space under an answer and the space under
 * a tool card were different for no reason anybody chose. The margin is gone (`css.ts`) and this is
 * the whole measure: one turn should read as one block with air around it, which at this text size
 * is about one blank line.
 *
 * **It is a margin on the row (`.lotsman-gap`), not the column's spacing**, because one kind of
 * neighbour gets none: a tool call or a thought that follows another one. A run of them is one piece
 * of work, and at a blank line apart five calls were five separate things on a phone screen. The
 * margin is part of what `measure` reports, so `showEarlier` still knows a row's whole height.
 */
function isMachinery(item: TranscriptItem | undefined): boolean {
  return item?.kind === 'tool' || item?.kind === 'thought';
}
/** How long after a session switch the dropped transcript is collected (`#collectDropped`). */
const COLLECT_AFTER_MS = 1000;
/**
 * How long the scroll position must rest near the top before the older page is built. A kinetic scroll
 * sets the position from its own tracker on every tick, so an anchor written mid-fling would be
 * overwritten and the text would jump; waiting for it to settle keeps the anchor.
 */
const EARLIER_SETTLE_MS = 150;

/**
 * What the transcript needs of its scroller: a widget that holds one child and has a vertical
 * adjustment. `Gtk.ScrolledWindow` is one; a host on a touch screen may hand over a phone-style
 * scroll view with the same two members.
 */
export interface TranscriptScroller extends Gtk.Widget {
  child: Gtk.Widget | null;
  get_vadjustment(): Gtk.Adjustment | null;
}

/** Builds the scroller around the clamped column. The host owns the policy; the view owns the follow. */
export type ScrollerFactory = (child: Gtk.Widget) => TranscriptScroller;

/**
 * Makes one selectable label scroll under a finger instead of selecting (a touch host's hook). A host
 * with a touch library passes its own; absent, labels stay as GTK builds them.
 */
export type TextGuard = (label: Gtk.Label) => void;

/** Rows per box of `OlderRows`, and boxes made at once. */
const OLDER_BOX_ROWS = 10;
const OLDER_BOXES = 5;

/**
 * Where rows go that are built above the ones on screen, newest first.
 *
 * **GTK restyles every widget that follows an inserted one in the same parent**, children included. A
 * row put at the top of the column so cost about 40 ms with 150 rows under it, whatever was in the row.
 * So the boxes are made empty, ahead of the rows, and a row joins at most `OLDER_BOX_ROWS` others.
 * The topmost box stays empty until it is needed: then it takes the next boxes, and moves nobody.
 */
class OlderRows {
  readonly widget = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  #top = this.widget;
  #free: Gtk.Box[] = [];
  #inBox = 0;

  prepend(row: Gtk.Widget): void {
    if (this.#free.length === 0) {
      const boxes = Array.from(
        { length: OLDER_BOXES + 1 },
        () => new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL }),
      );
      for (const box of boxes) this.#top.append(box);
      this.#top = boxes.shift()!;
      this.#free = boxes;
    }
    this.#free.at(-1)!.prepend(row);
    if (++this.#inBox < OLDER_BOX_ROWS) return;
    this.#free.pop();
    this.#inBox = 0;
  }
}

/** Take a row out for good: it is never shown again, and waits for no collection (`release.ts`). */
function dropRow(row: Gtk.Widget): void {
  (row.get_parent() as Gtk.Box).remove(row);
  releaseSoon(row);
}

const monotonicMs = (): number => GLib.get_monotonic_time() / 1000;

/** Between a field that needs the person and the edge of the view. */
const REVEAL_GAP_PX = 12;

/** Every selectable label at or below `widget`. */
function selectableLabels(widget: Gtk.Widget, into: Gtk.Label[] = []): Gtk.Label[] {
  if (widget instanceof Gtk.Label && widget.selectable) into.push(widget);
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    selectableLabels(child, into);
  }
  return into;
}

export class TranscriptView {
  /** Pack this where the conversation goes. A `Gtk.ScrolledWindow` around a clamped column. */
  readonly widget: Gtk.Widget;

  readonly #scroller: TranscriptScroller;
  readonly #textGuard: TextGuard | undefined;

  /**
   * The scroller, for a helper that keeps its end anchored (the keyboard inset): a
   * `Gtk.ScrolledWindow`, or the host's phone-style scroll view. Whether the helper can take the
   * latter is `keyboard-inset.ts`'s question, not this view's.
   */
  get scroller(): TranscriptScroller {
    return this.#scroller;
  }
  readonly #column: Gtk.Box;
  /**
   * Rows currently in the column, in order, so the last one can be replaced in place: the items from
   * `#first` to the end. Older items have no widget until the reader asks for them (`showEarlier`); the
   * window's rules and the measurements behind it are in `core/transcript-window.ts`.
   */
  #rows: Gtk.Widget[] = [];
  /** The index of the item `#rows[0]` draws. */
  #first = 0;
  /** "Show earlier messages", the column's first child, shown while `#first > 0`. */
  readonly #earlier: Gtk.Button;
  /** Holds the rows built after the open, above the ones it built; the column's second child. */
  #older = new OlderRows();
  /** The item the window should reach back to; below `#first` while older rows are still being built. */
  #fillTo = 0;
  /** The tick callback that builds them a few per frame, or 0. */
  #fillTick = 0;
  /** When the reader last moved the view (monotonic, ms). */
  #movedAt = 0;
  /** Whether the chat is on screen; a hidden one keeps its changed rows in `#stale` (`setShown`). */
  #shown = true;
  /** The pending near-the-top check (`EARLIER_SETTLE_MS`), or 0. */
  #earlierTimer = 0;
  /**
   * A collection is queued for the rows the last `setEntries` dropped.
   *
   * **GJS frees a dropped widget only when the JS garbage collector runs**, and that collector counts
   * only its own heap, not the GTK memory behind each wrapper. Switching chats drops a whole transcript
   * (about 35 MB for 1,750 synthetic rows), so six or seven switches piled up before a collection came,
   * and glibc kept the high-water mark after it: the dev window sat at 1.1 GB, 900 MB of it malloc
   * heap. Collecting once after each switch keeps it flat (`LOTSMAN_PROBE_CHURN=1` in the idle-load
   * probe). It costs about 165 ms on the phone, on top of an open that builds every row anyway.
   */
  #collectQueued = 0;
  /**
   * The entries behind those rows, and the items they projected to.
   *
   * **Why this file keeps the transcript instead of only the rows.** An arriving chunk is *not* a new
   * bubble: `toTranscriptItems` merges a run of adjacent chunks of one kind into one message (its file
   * header, decision 1), so the second chunk of an answer changes the last item instead of adding one.
   * A view that only held widgets could not tell those two cases apart and would draw every chunk as its
   * own bubble. Keeping the entries makes the two paths computable — and it is the same array
   * `setEntries` was given, so there is one source of truth rather than a widget list that has to be
   * diffed against a record it no longer holds.
   */
  #projection = new TranscriptProjection();
  /** The projection's items; the same array, updated in place by each `push`. */
  #items: readonly TranscriptItem[] = this.#projection.items;
  /**
   * Rows whose item changed and whose widget is not rebuilt yet, by index.
   *
   * **Redrawn on a throttle, not per chunk.** A streamed answer extends its last block with every chunk,
   * and Pango lays that block out again. `#redraw` coalesces them to one per `REDRAW_INTERVAL_MS`; the
   * items (and so `hasToolLine`) are always current, only the widgets lag.
   */
  readonly #stale = new Set<number>();
  /** The answers among `#rows`, by their row: a grown one is updated in place, not built again. */
  readonly #answers = new WeakMap<Gtk.Widget, AgentMessage>();
  /** What the person answers a fragment with, by its row (`#answerState`). */
  readonly #answering = new WeakMap<
    Gtk.Widget,
    { readonly id: string; readonly blocks: readonly { update(state: AnswerState): void }[] }
  >();
  /** The page of a fragment, by its row. Its state is the desk's. */
  readonly #paged = new WeakMap<Gtk.Widget, FragmentPage>();
  readonly #pages: { readonly desk: ChatPages; readonly session: () => string | null } | undefined;
  readonly #leavePages: () => void;
  /**
   * What is typed in forms or set on sliders, and not sent, since rows far from the view are dropped. By time and
   * id: a session's own ids may come again in another one, and this view shows them all.
   */
  readonly #drafts = new Map<string, string[]>();
  /** A slider is being moved: the chat stays where it is. */
  #held = false;
  /** The answers on record, those in the queue and the one that is being sent: by the fragment's id. */
  #answered: FragmentAnswers = new Map();
  #waitingAnswers: FragmentAnswers = new Map();
  #sendingAnswer: FragmentAnswer | null = null;
  /** Why the person cannot write here, or `undefined`. */
  #closed: string | undefined;
  readonly #onAnswer: ((answer: FragmentAnswer, text: string) => void) | undefined;
  /** A turn is running, so the newest item, if it is an answer, may still grow (`setStreaming`). */
  #streaming = false;
  /** Whether the next redraw owes a follow to the end — sampled when the chunks arrived. */
  #followOwed = false;
  readonly #redraw: Throttle = createThrottle(
    () => this.#drawStale(),
    (run, delayMs) => {
      const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
        run();
        return GLib.SOURCE_REMOVE;
      });
      return () => GLib.source_remove(id);
    },
  );
  /** Tool calls whose permission card is open: their row says so rather than "pending". */
  #waiting: ReadonlySet<string> = new Set();
  /**
   * The running turn's sentence (`ComposerView.turnNote`), small and dim under the newest row like a
   * typing indicator. Not an item: it is not part of the record, and it goes when the turn ends.
   */
  readonly #turnNote = new WorkingNote();
  /** Under a failed turn that is the newest thing said: the message once more, after a model change too. */
  readonly #again = new Gtk.Button({ label: _('Send again'), halign: Gtk.Align.CENTER, marginTop: 8 });
  #canSendAgain = false;
  readonly #onSendEarlier: ((at: string) => void) | undefined;
  /** The marks as drawn, by item index: a message that was not delivered, or has no answer. */
  #marks = new Map<number, DeliveryMark>();
  /**
   * No turn has run since the last rows came, so a last message without an answer has none coming. False
   * from a new prompt on: its row is drawn a moment before the turn is said to run.
   */
  #atRest = true;
  /** Who the agent bubbles are captioned with; set from the open record, before its entries. */
  #agentName = '';
  /**
   * The queued follow-the-end idle, or `null`. One at a time — and that is a rule about *ownership*,
   * not about how many idles are scheduled; see `#scrollToEnd`.
   *
   * `GLib.Source` ids are positive integers and `0` is `GLib.SOURCE_REMOVE`, so `0` is deliberately
   * not the "nothing pending" marker: it is a return value, never a handle.
   *
   * **It is cleared as well as cancelled, because the field is the ownership of the idle.** A handle
   * this class no longer owns is a handle it will hand to `GLib.source_remove` again: `set_value` fires
   * `changed` synchronously, so a follow that lands short can install its own retry idle from inside the
   * previous one, and a removal that leaves the number behind is the next `source_remove`'s target. GLib
   * is loud about that — `Source ID 21 was not found when attempting to remove it`, measured on a
   * stand-in turn at `LOTSMAN_STANDIN_DELAY_MS=50`, before `#scrollToEnd` started clearing the field.
   */
  #scrollSource: number | null = null;
  /**
   * True while a scroll-to-end is still owed because the adjustment could not be read yet.
   *
   * **This is the flag that fixes the defect, and it exists because the previous version's comment
   * promised a retry that nothing performed.** `setEntries` runs from the window's constructor —
   * `#applyDevHooks` opens `LOTSMAN_APP_SESSION`, and a click can land before the first frame — so the
   * scrolled window is not allocated yet, `upper` and `page_size` are both `0`, and the one idle that
   * used to do the scrolling read them, found no end, and gave up silently.
   *
   * Measured on GTK 4.22.5 (`scripts/probes/scroll-settle.mjs`): armed before `present()`, `upper`
   * stays `0` across three consecutive `PRIORITY_LOW` idles; the identical call after `present()`
   * reads the real numbers on its **first** idle and lands exactly on the end, with `upper` not moving
   * afterwards. So the layout is never "one frame behind" — the reading was simply taken before the
   * window existed and then thrown away, and what is needed is a retry keyed to the window's own
   * first layout. `scripts/probes/widget-signals.mjs` is what found the signal that carries it.
   */
  #followPending = false;
  /** Retries spent on the current follow, bounded by `shouldRetryFollow`. */
  #followAttempts = 0;
  /**
   * Whether the reader is currently following the newest end.
   *
   * **The one place the plan's §6 rule is remembered across events**, and it exists because
   * position alone cannot answer "is this person reading?". A window narrowed mid-turn re-wraps every
   * bubble into a taller column; a view that was at the end is now short of it, and re-deriving
   * "were they at the bottom?" from the new numbers would read as *no* — so the stream would stop
   * following, having invented a reader who never scrolled. Tracking the intent from the reader's own
   * scroll events keeps the two cases apart: a deliberate scroll up clears it, a resize does not.
   *
   * **The remembered answer, not the rule.** `resolveFollow` in `core/scroll.ts` is what decides what
   * becomes, from the adjustment's numbers and the two flags below; this file only holds it between
   * notifications, and sets it directly in the two places that are not notifications at all:
   * `setEntries` (opening a session *is* a request to see its newest entry) and `appendEntries`
   * (`followOnAppend`, before anything is appended — see its own comment), and `followEnd`.
   */
  #following = true;
  /**
   * True only while this class is calling `set_value` itself.
   *
   * **`set_value` is a scroll, and `value-changed` cannot tell whose it is.** Our own scroll is issued
   * against the `upper` of the moment, and if the layout re-wraps before it lands — which it does at a
   * narrow width, because a bubble becomes several lines taller — the position we asked for is no longer
   * the end, so "where are we?" says *not at the bottom* and the follow is switched off **by the very act
   * of trying to follow**. After that nothing re-arms it, because every later `changed` finds the follow
   * state false.
   *
   * The symptom is the one this file was written to kill and it is width-dependent, which is what made it
   * survive: `isAtBottom` has a 24 px tolerance (`core/scroll.ts`), so at 1024 px the shortfall of a short
   * bubble stays inside the band and the stream keeps following, while at 360 px the same shortfall is a
   * full line and the view stops one bubble short and stays there. Measured at 360×720 mid-stream, with
   * zero warnings: the newest bubble cut off at the composer's edge while the status line read "Working —
   * the agent is answering".
   *
   * So the flag is set around our own write (`#tryFollow`) and handed to `resolveFollow` as
   * `selfScroll`, because the widget is the only party that knows it is the one holding the adjustment.
   * It is wiring, not a rule: nothing in this file reads it.
   */
  #selfScrolling = false;
  /**
   * The last scroll position this class saw, so a `changed` can be read as *what* changed.
   *
   * `GtkAdjustment::changed` does not say which property moved, and the two cases must be answered
   * oppositely: the layout re-measuring means a follow is owed, a person scrolling means it is not.
   * Comparing against this is the whole discriminator — see `resolveFollow`, and the `changed` connection
   * in the constructor.
   */
  #lastValue = 0;
  /** The host's hook for its own tool calls (`LotsmanChatOptions.toolPresenter`), or none. */
  readonly #toolPresenter: ToolPresenter | undefined;
  #book: ConfirmationBook | null = null;
  #unsubscribe: (() => void) | null = null;
  readonly #leaveScroller: () => void;
  /** The source that refreshes pending cards' age, or 0. */
  #ageTick = 0;

  constructor(
    options: {
      readonly toolPresenter?: ToolPresenter;
      readonly scroller?: ScrollerFactory;
      readonly textGuard?: TextGuard;
      /**
       * Send the person's last message once more, or `goOn` with the work a stop for memory cut off. Absent:
       * a failed turn offers no button.
       */
      readonly onSendAgain?: (goOn: boolean) => void;
      /** Send a message that never reached the agent, by the `at` of its line. Absent: it is only marked. */
      readonly onSendEarlier?: (at: string) => void;
      /** Answer a fragment: `text` is the message. Absent: it can only be read. */
      readonly onAnswer?: (answer: FragmentAnswer, text: string) => void;
      /** Where a fragment's page is opened, and the session shown. Absent: its card says that it cannot be here. */
      readonly pages?: { readonly desk: ChatPages; readonly session: () => string | null };
    } = {},
  ) {
    this.#canSendAgain = options.onSendAgain !== undefined;
    this.#onSendEarlier = options.onSendEarlier;
    this.#onAnswer = options.onAnswer;
    this.#pages = options.pages;
    this.#leavePages =
      options.pages?.desk.subscribe(() => {
        for (const row of this.#rows) this.#paged.get(row)?.update();
      }) ?? (() => undefined);
    this.#again.connect('clicked', () => options.onSendAgain?.(stoppedForMemory(this.#items)));
    this.#textGuard = options.textGuard;
    this.#toolPresenter = options.toolPresenter;
    this.#column = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      // The clamp caps the *content*; these margins are what stops the first and last item from
      // touching the pane's own edges once it has. Taller than wide, because the pane's vertical
      // neighbours are a header bar and the composer card, while sideways there is only the clamp's
      // own empty space — at the 360 px floor the clamp hands over the full width and 12 px is all
      // the inset the text can afford.
      marginTop: 2,
      marginBottom: 18,
      marginStart: 12,
      marginEnd: 12,
    });
    this.#earlier = new Gtk.Button({
      label: _('Show earlier messages'),
      halign: Gtk.Align.CENTER,
      visible: false,
      cssClasses: ['flat', CSS.dim],
    });
    this.#earlier.connect('clicked', () => this.showEarlier());
    this.#column.append(this.#earlier);
    this.#column.append(this.#older.widget);

    const clamp = new Adw.Clamp({
      child: this.#column,
      maximumSize: CONTENT_MAX_WIDTH_PX,
      tighteningThreshold: CONTENT_MAX_WIDTH_PX,
    });
    this.#scroller =
      options.scroller?.(clamp) ??
      new Gtk.ScrolledWindow({
        child: clamp,
        hexpand: true,
        vexpand: true,
        // `hscrollbarPolicy: NEVER`, not `AUTOMATIC`. The column can never be wider than the clamp,
        // so a horizontal bar can only mean a layout bug — and a bug is better seen as clipped text,
        // which is obvious, than as a scrollbar a person tries to use.
        hscrollbarPolicy: Gtk.PolicyType.NEVER,
      });

    // The pattern (#323) lies under the scroller, which stays the overlay that takes input.
    const overlay = new Gtk.Overlay({ child: new ChatBackground(), hexpand: true, vexpand: true });
    overlay.add_overlay(this.#scroller);
    this.widget = overlay;

    // **Follow the layout instead of guessing when it settles.** This is the whole fix for the
    // "newest bubble cut off at the composer's edge" defect, and `GtkAdjustment::changed` is the
    // signal that carries the news.
    //
    // Two other signals were tried and measured first, and both are wrong —
    // `scripts/probes/widget-signals.mjs` is the record:
    //
    // - `GtkScrolledWindow::size-allocate` **throws in this binding**: `GObject.signal_lookup` finds no
    //   such signal, and `connect()` raises
    //   `No signal 'size-allocate' on object 'GtkScrolledWindow'`. It exists in C
    //   (`gtk_widget_signals[SIZE_ALLOCATE]`) but is not introspectable, so a constructor that connects
    //   to it dies before there is a window to report it on.
    // - `notify::page_size` **never fires.** The probe counts 0 on present and 0 on a resize, where
    //   `page_size` demonstrably falls from 561 to 261. A follow built on it silently never re-arms,
    //   which is this defect in its purest form: with the window made shorter, the adjustment reported
    //   `end = 479` against `value = 299` — 180 px short — and nothing in this file was even told.
    //   `notify::upper` does fire, but only for `upper`, and a window made *shorter* does not move it.
    //
    // `changed` is the documented "any property changed" signal, and the probe counts it firing on
    // both events (1 -> 2 across that resize).
    //
    // **A `changed` handler that re-armed unconditionally would yank a reader who scrolled up**, since
    // scrolling moves the value and that is a `changed` too. Which case this is — and whether the move
    // was ours or the reader's — is `resolveFollow`'s to answer from the adjustment's numbers; this file
    // only connects the two signals and applies what comes back. That is what keeps the plan's section 6
    // rule intact: the follow only ever fires for the follow state, and that state is only cleared by a
    // position that is not the end.
    const adjustment = this.#scroller.get_vadjustment();
    const changed = adjustment?.connect('changed', () => {
      this.#onAdjustment('changed');
    });

    // The reader's own scrolling, recorded as it happens. `appendEntries` samples `#atBottom` before
    // every append — this is not the only place the answer comes from, it is the place that knows about a
    // scroll with **no** append behind it, which is exactly what a person reading does. Without it a
    // reader who scrolled up and then a resize that made the content taller would look like one
    // continuous "following" state, and the next chunk would yank them back down.
    const moved = adjustment?.connect('value-changed', () => {
      this.#onAdjustment('value-changed');
      if (this.#selfScrolling) return;
      this.#movedAt = monotonicMs();
      if (this.#first > 0) this.#checkEarlierSoon();
    });
    this.#column.connect('map', () => this.#fill());
    // The adjustment is no widget: it stays the scroller's to the end, and its handlers hold this view (`release.ts`).
    this.#leaveScroller = () => {
      if (changed !== undefined) adjustment?.disconnect(changed);
      if (moved !== undefined) adjustment?.disconnect(moved);
    };
  }

  /** The chat is over: no timer and no handler of this view may come back to widgets that are let go. */
  release(): void {
    this.#leaveScroller();
    this.#leavePages();
    this.#redraw.cancel();
    this.#stopFill();
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    for (const source of [this.#earlierTimer, this.#collectQueued, this.#ageTick, this.#scrollSource ?? 0])
      if (source) GLib.source_remove(source);
    this.#earlierTimer = this.#collectQueued = this.#ageTick = 0;
    this.#scrollSource = null;
  }

  /** Build the older page once the reader has come to rest near the top (`wantsEarlier`). */
  #checkEarlierSoon(): void {
    if (this.#earlierTimer) GLib.source_remove(this.#earlierTimer);
    this.#earlierTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EARLIER_SETTLE_MS, () => {
      this.#earlierTimer = 0;
      const adjustment = this.#scroller.get_vadjustment();
      if (adjustment && wantsEarlier(this.#first, adjustment.get_value(), adjustment.get_page_size()))
        this.showEarlier();
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Reach one page further back; the rows are built over the next frames (`#fill`). */
  showEarlier(): void {
    if (this.#fillTo >= this.#first) this.#fillTo = earlierWindowStart(this.#first);
    this.#fill();
  }

  /**
   * Build the rows between `#fillTo` and `#first`, a few per frame, when `fillStep` allows it. The frame
   * that is due now is left alone: after an open it is the one that shows the conversation.
   */
  #fill(): void {
    if (this.#fillTick || this.#fillTo >= this.#first || !this.#column.get_mapped()) return;
    let due = true;
    this.#fillTick = this.#column.add_tick_callback(() => {
      if (due) {
        due = false;
        return GLib.SOURCE_CONTINUE;
      }
      const step = fillStep({
        first: this.#first,
        target: this.#fillTo,
        width: this.#column.get_width(),
        followPending: this.#followPending,
        restedMs: monotonicMs() - this.#movedAt,
        settleMs: EARLIER_SETTLE_MS,
      });
      if (step === 'build') this.#buildEarlier();
      // Hidden: a tick would keep the frame clock running for nothing. `map` starts it again.
      if (step !== 'done' && this.#column.get_mapped()) return GLib.SOURCE_CONTINUE;
      this.#fillTick = 0;
      return GLib.SOURCE_REMOVE;
    });
  }

  #stopFill(): void {
    if (this.#fillTick) this.#column.remove_tick_callback(this.#fillTick);
    this.#fillTick = 0;
  }

  /**
   * Build older rows above the ones on screen for up to `TRANSCRIPT_FILL_MS`, at least one, and keep the
   * text the reader is looking at where it is.
   *
   * **The new rows are measured before the frame, not corrected after it.** Their height for the
   * column's current width is added to the adjustment in the same call, so the first frame that draws
   * them already has the old text at the old place; a correction on the next `changed` would show one
   * frame of the new rows where the old text was, and the follow path documents that a `set_value`
   * made inside that allocation is lost to the screen anyway.
   */
  #buildEarlier(): void {
    const width = this.#column.get_width();
    const until = monotonicMs() + TRANSCRIPT_FILL_MS;
    let added = 0;
    do {
      const index = this.#first - 1;
      const item = this.#items[index];
      if (!item) break;
      const row = this.#buildRow(index, item);
      this.#older.prepend(row);
      this.#guardText(row);
      this.#rows.unshift(row);
      this.#first = index;
      added += row.measure(Gtk.Orientation.VERTICAL, width)[0];
    } while (this.#first > this.#fillTo && monotonicMs() < until);
    if (this.#first === 0 && this.#earlier.visible) {
      // The button goes away with the last row, and its height with it.
      added -= this.#earlier.get_height();
      this.#earlier.visible = false;
    }
    const adjustment = this.#scroller.get_vadjustment();
    if (!adjustment) return;
    const upper = adjustment.get_upper() + added;
    const pageSize = adjustment.get_page_size();
    this.#selfScrolling = true;
    try {
      adjustment.set_upper(upper);
      adjustment.set_value(anchoredValue(adjustment.get_value(), added, upper, pageSize));
    } finally {
      this.#selfScrolling = false;
    }
  }

  /**
   * Hand one notification from the adjustment to the decision, then apply what it says.
   *
   * **This method is the whole of the wiring, and it is deliberately that short.** The adjustment's three
   * numbers plus the state this class carries between notifications are the entire input; whether that
   * means "the reader scrolled up" or "the layout grew" or "we scrolled ourselves" is decided in
   * `core/scroll.ts`, where a test can reach it — under Node there is no adjustment at all, and the rules
   * that keep a following view following through a re-wrap would otherwise only ever be checked on a
   * display.
   *
   * The order of the assignments is the contract: the decision is computed from the state *before* this
   * notification, so `lastValue` is written from the result rather than from the adjustment directly.
   *
   * **A missing adjustment reads as `0`/`0`/`0`.** A scrolled window with no vertical adjustment cannot
   * have been scrolled anywhere, and `isAtBottom(0, 0, 0)` is the same "following" answer `#atBottom`
   * gives for one — so the two paths cannot disagree about a window that does not exist yet.
   */
  #onAdjustment(signal: AdjustmentSignal): void {
    const adjustment = this.#scroller.get_vadjustment();
    const update = resolveFollow({
      following: this.#following,
      selfScroll: this.#selfScrolling,
      lastValue: this.#lastValue,
      signal,
      value: adjustment?.get_value() ?? 0,
      upper: adjustment?.get_upper() ?? 0,
      pageSize: adjustment?.get_page_size() ?? 0,
    });
    this.#following = update.following;
    this.#lastValue = update.lastValue;
    // Re-arm before the attempt, and reset the retry count with it: a layout that has just moved the end
    // is a fresh reason to pay an owed scroll, not a continuation of whatever ran out before it.
    if (update.rearmFollow) {
      this.#followPending = true;
      this.#followAttempts = 0;
    }
    if (update.attemptFollow) this.#followAfterAllocation();
  }

  /** The name above each agent bubble. Takes effect for rows built after it, so set it before `setEntries`. */
  /**
   * Where confirmation cards read their state and send their answers (`AgentSession.confirmations`).
   * The view keeps a card live: every change to the book rebuilds the row it belongs to in place, and
   * while one is pending the age under it is refreshed once a minute.
   */
  setConfirmations(book: ConfirmationBook): void {
    this.#unsubscribe?.();
    this.#book = book;
    this.#unsubscribe = book.subscribe((confirmation) => this.#refreshCard(confirmation));
  }

  #refreshCard(confirmation: Confirmation): void {
    // Built rows only: an older card is drawn from the book's current state when its page is built.
    for (let index = this.#first; index < this.#items.length; index++) {
      const item = this.#items[index];
      if (item?.kind === 'host' && cardId(item.data, item.type) === confirmation.id) this.#replaceRow(index);
    }
    if (this.#book?.pending().length && this.#ageTick === 0) {
      this.#ageTick = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
        const waiting = this.#book?.pending() ?? [];
        for (const pending of waiting) this.#refreshCard(pending);
        if (waiting.length > 0) return GLib.SOURCE_CONTINUE;
        this.#ageTick = 0;
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  setAgentName(name: string): void {
    this.#agentName = name;
  }

  /**
   * Replace the transcript with these entries.
   *
   * Rebuilt, not diffed, for the reason `SessionList.setSessions` is: the row count is somebody's own
   * history, not a feed, and a hand-patched list cannot leave a stale index behind — which is the
   * bug it gets.
   *
   * An empty transcript draws nothing, and that is a decision to correct once. The first version
   * justified it with "the window already has an empty state" — true for a window with **no session
   * open**, which is `Adw.StatusPage` in `window.ts`, and false for a session that *is* open and holds
   * no turns (`lotsman start` with no prompt does exactly that, so it is not hypothetical). There the
   * pane is blank, which reads as a load failure rather than as a conversation that has not started.
   * `window.ts` now puts a sentence in that case; this file stays out of it, because the empty state
   * and the empty *transcript* are two different questions and only the window knows which pane is
   * showing.
   *
   * **This one scrolls to the end; `appendEntries` does not.** Opening a session is a request to see it,
   * and the newest entry is what the person asked for. A chunk arriving into a conversation already
   * open is not a request at all — see `appendEntries`; the person sending is one — see `followEnd`.
   */
  setEntries(entries: readonly TranscriptEntry[]): void {
    this.#projection = new TranscriptProjection();
    this.#projection.push(entries);
    this.#atRest = true;
    this.#redrawAll();
  }

  /**
   * The conversation was reset (ADR 0044): the message sent at `at` and every row after it go. `false`
   * when no such message is here.
   */
  cutAt(at: string): boolean {
    const index = this.#items.findIndex((item) => item.kind === 'user' && item.at === at);
    if (index < 0) return false;
    this.#projection.cut(index);
    this.#redrawAll();
    return true;
  }

  /** Every row of the current projection anew, the view at its end. */
  #redrawAll(): void {
    this.#redraw.cancel();
    this.#stopFill();
    this.#stale.clear();
    this.#followOwed = false;
    if (this.#earlierTimer) GLib.source_remove(this.#earlierTimer);
    this.#earlierTimer = 0;
    for (const row of this.#rows) dropRow(row);
    if (this.#rows.length > 0) this.#collectDropped();
    this.#column.remove(this.#older.widget);
    releaseSoon(this.#older.widget);
    this.#older = new OlderRows();
    this.#column.insert_child_after(this.#older.widget, this.#earlier);
    this.#rows = [];
    this.#items = this.#projection.items;
    this.#marks = this.#marksNow();
    this.#answered = this.#projection.answered;
    // The newest rows now and the rest of the window over the next frames (`#fill`); what is older than
    // the window is built a page at a time when the reader scrolls up.
    this.#first = openWindowStart(this.#items.length, TRANSCRIPT_FIRST_ROWS);
    this.#fillTo = openWindowStart(this.#items.length);
    this.#earlier.visible = this.#first > 0;
    for (let index = this.#first; index < this.#items.length; index++) {
      const item = this.#items[index];
      if (item) this.#appendRow(index, item);
    }
    // Opening a session *is* a request to see its newest entry, so it re-arms the follow the resize
    // path reads. Without this, opening a session at a narrow width while `#following` was false from
    // a previous session's scroll would leave the newest bubble below the fold on purpose.
    this.#keepNoteLast();
    this.#following = true;
    this.#scrollToEnd();
    this.#fill();
  }

  /**
   * One second after the switch, at default priority. **Not a low-priority idle**: that was starved by
   * the open's own frames and the scroll to the end, and in one probe run it never came before the next
   * switch, so six re-opens grew 215 MB as if nothing collected. A second is past the open's frames.
   */
  #collectDropped(): void {
    if (this.#collectQueued) return;
    this.#collectQueued = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COLLECT_AFTER_MS, () => {
      this.#collectQueued = 0;
      System.gc();
      return GLib.SOURCE_REMOVE;
    });
  }

  /**
   * The person just sent or dictated a message: bring the view to the end and follow again.
   *
   * Sending is a request to see what was sent, wherever the reader had scrolled to. Called by the
   * surface at the person's own act (the entry's Send, a dictation's text), never for a prompt a
   * host or a task sends: that one arrives like any other entry and moves no reader.
   */
  followEnd(): void {
    this.#following = true;
    this.#scrollToEnd();
  }

  /**
   * Add entries that just arrived, and do not steal the view.
   *
   * **Two cases, and the difference is not cosmetic.** An arriving chunk usually *extends* the last
   * bubble (that is what `toTranscriptItems`' merging means), so this rebuilds that row in place — on
   * the `#redraw` throttle, not per chunk; a `plan` update or a tool call adds rows, and those are
   * appended at once. Only rows the projection reports as changed are rebuilt: the streaming one, and
   * the row of a tool call an update moved on. A *finished* message is never touched, so an open
   * disclosure does not collapse under the reader.
   *
   * **Whether to follow is decided before anything is appended**, because the question is "where was
   * the view a moment ago" and after the append it is unanswerable — the newest row has already moved
   * the end. `isAtBottom` is in `core/scroll.ts` precisely because that rule (plan §6: auto-scroll only
   * when already at the bottom) has to be testable without a display. The remembered intent
   * (`#following`) counts beside the position: `followOnAppend`.
   */
  appendEntries(entries: readonly TranscriptEntry[]): void {
    if (entries.length === 0) return;
    // The position alone forgot a follow that was still owed, and a dictated message landed below
    // the screen: the rule and its incident are `followOnAppend`.
    const follow = followOnAppend({ following: this.#following, atBottom: this.#atBottom() });
    // Kept in the field the resize path reads, so a reader who was following keeps following
    // across a re-wrap and a reader who scrolled up stays where they are. See `#following`.
    this.#following = follow;
    const previous = this.#first + this.#rows.length;
    const changed = this.#projection.push(entries);
    if (entries.some((entry) => entry.kind === 'user')) this.#atRest = false;
    if (entries.some((entry) => entry.kind === 'user' || entry.delivery !== undefined)) {
      this.#renderMarks();
      this.#answered = this.#projection.answered;
      this.#renderAnswers();
    }
    if (changed.length === 0) return;
    // A changed row that already exists is redrawn on the throttle: usually the streaming bubble, or the
    // row of a tool call an update finished. A new row is appended now, so the column's order and
    // `#rows` always match the items; the projection merges runs, it never splits or reorders them. A
    // changed item older than the window has no row; it is drawn current when its page is built.
    for (const index of changed) if (index < previous && index >= this.#first) this.#stale.add(index);
    const added = this.#items.length > previous;
    if (added) {
      // Whatever an answer still held back for its next chunk is final once something follows it.
      if (previous > this.#first && this.#isAnswer(previous - 1)) this.#stale.add(previous - 1);
      // The row before a new one is finished: draw it before the new row lands under it.
      this.#redraw.flush();
      this.#drawStale();
      for (let index = previous; index < this.#items.length; index++) {
        const item = this.#items[index];
        if (item) this.#appendRow(index, item);
      }
      if (follow) {
        this.#trim();
        this.#scrollToEnd();
      }
      return;
    }
    if (follow) this.#followOwed = true;
    this.#redraw.request();
  }

  /**
   * Drop the oldest rows once a following view has outgrown its window (`trimmedWindowStart`), so a
   * conversation that streams all day keeps the cost of a fresh open. At the end nothing on screen moves:
   * GTK clamps the scroll position to the shorter column's end. The widgets go with the next collection.
   */
  #trim(): void {
    const next = trimmedWindowStart(this.#first, this.#items.length, true);
    if (next === this.#first) return;
    for (const row of this.#rows.splice(0, next - this.#first)) dropRow(row);
    for (const index of this.#stale) if (index < next) this.#stale.delete(index);
    this.#first = next;
    this.#fillTo = Math.max(this.#fillTo, next);
    this.#earlier.visible = true;
  }

  /**
   * Whether the chat is on screen. A hidden one leaves its changed rows undrawn, however often a running
   * turn changes them, and draws them once when it is shown. New rows are still added as they come: they
   * are few, and their order among the cards (`addCard`) is the order they arrived in.
   */
  setShown(shown: boolean): void {
    this.#shown = shown;
    if (shown) this.#drawStale();
  }

  /** Rebuild every row whose item changed since the last redraw, then pay an owed follow. */
  #drawStale(): void {
    if (!this.#shown) return;
    for (const index of this.#stale) this.#replaceRow(index);
    this.#stale.clear();
    if (this.#followOwed) {
      this.#followOwed = false;
      this.#scrollToEnd();
    }
  }

  /**
   * Put a card at the end of the column and follow it, for a question that waits on the person
   * (`permission-card.ts`). Not an item: it is not part of the record, and it goes away when answered.
   * Returns what takes it down again.
   */
  addCard(card: Gtk.Widget): () => void {
    card.add_css_class(CSS.gap);
    this.#column.append(card);
    this.#guardText(card);
    this.#scrollToEnd();
    return () => {
      if (card.get_parent() !== this.#column) return;
      dropRow(card);
    };
  }

  /**
   * Scroll a card into view and give it the keyboard focus (ADR 0034): the target of a jump from a
   * notification or the question list. The card itself takes the focus, never one of its buttons, so a
   * stray Enter after the jump answers nothing. On an idle, after the allocation (see `#scrollToEnd`).
   */
  revealCard(card: Gtk.Widget): boolean {
    if (card.get_parent() !== this.#column) return false;
    this.#followPending = false;
    GLib.idle_add(GLib.PRIORITY_LOW, () => {
      const adjustment = this.#scroller.get_vadjustment();
      // `translate_coordinates`, not `compute_point`: the latter needs graphene, which no package here imports.
      const [ok, , y] = card.translate_coordinates(this.#column, 0, 0);
      if (adjustment && ok) {
        const top = Math.max(0, y - 12);
        adjustment.set_value(Math.min(top, adjustment.get_upper() - adjustment.get_page_size()));
      }
      card.focusable = true;
      card.grab_focus();
      return GLib.SOURCE_REMOVE;
    });
    return true;
  }

  /** Whether a tool line for this call is in the transcript (`CardHost.hasToolLine`). */
  hasToolLine(toolCallId: string): boolean {
    return this.#items.some((item) => item.kind === 'tool' && item.call?.toolCallId === toolCallId);
  }

  /** The calls a permission card is open for; a call that waits on the person must not read as stuck. */
  setWaiting(toolCallIds: ReadonlySet<string>): void {
    const before = this.#waiting;
    this.#waiting = toolCallIds;
    for (let index = this.#first; index < this.#items.length; index++) {
      const item = this.#items[index];
      const id = item?.kind === 'tool' ? item.call?.toolCallId : null;
      if (id && before.has(id) !== toolCallIds.has(id)) this.#replaceRow(index);
    }
  }

  /**
   * Whether a turn is running. While one is, the newest answer holds back an end whose shape its next
   * chunk decides (`markdownBlocks`' `streaming`); when it ends, that rest is drawn.
   */
  setStreaming(streaming: boolean): void {
    if (streaming === this.#streaming) return;
    this.#streaming = streaming;
    this.#atRest = !streaming;
    this.#renderMarks();
    const last = this.#items.length - 1;
    if (last < this.#first || !this.#isAnswer(last)) return;
    this.#stale.add(last);
    if (followOnAppend({ following: this.#following, atBottom: this.#atBottom() })) this.#followOwed = true;
    this.#redraw.request();
  }

  /** Build the row for `items[index]`, with the gap its neighbour above earns it. */
  #buildRow(index: number, item: TranscriptItem): Gtk.Widget {
    let row: Gtk.Widget;
    if (item.kind === 'agent' && item.fragment) {
      row = this.#buildFragment(item, item.fragment, this.#followsAgent(index));
    } else if (item.kind === 'agent') {
      const answer = new AgentMessage(item.at, this.#agentName, (label) => this.#textGuard?.(label));
      answer.update(item.text, this.#growing(index));
      row = answer.widget;
      this.#answers.set(row, answer);
    } else {
      row = buildItem(item, this.#toolPresenter, this.#book, this.#waiting);
      const mark = this.#marks.get(index);
      if (mark && item.kind === 'user')
        row = withDeliveryMark(row, mark, () => this.#onSendEarlier?.(item.at));
    }
    this.#spaceRow(index, row);
    return row;
  }

  #buildFragment(
    item: AgentItem,
    { id, data, page: name }: NonNullable<AgentItem['fragment']>,
    follows: boolean,
  ): Gtk.Widget {
    const blocks: { update(state: AnswerState): void }[] = [];
    const answer = (values: readonly string[]): void =>
      this.#onAnswer?.({ fragment: id, values }, answerText(data, values));
    let page: FragmentPage | null = null;
    const row = buildFragmentMessage(item, data, this.#agentName, follows, (block) => {
      if (block.kind === 'page') {
        const session = this.#pages?.session() ?? null;
        const card = { session: session ?? '', fragment: id, title: data.title, agent: this.#agentName };
        page = new FragmentPage(data.title, name === undefined ? null : { ...card, name }, this.#pages?.desk);
        return page.widget;
      }
      const live = this.#buildLive(block, data.title, `${item.at} ${id} ${blocks.length}`, answer);
      live.update(this.#answerState(id));
      blocks.push(live);
      return live.widget;
    });
    if (blocks.length > 0) this.#answering.set(row, { id, blocks });
    if (page) this.#paged.set(row, page);
    return row;
  }

  #buildLive(block: LiveBlock, title: string, key: string, answer: (values: readonly string[]) => void) {
    if (block.kind === 'buttons') return new FragmentButtons(block, title, answer);
    const draft = this.#drafts.get(key) ?? (block.kind === 'form' ? startDraft(block) : startOf(block));
    this.#drafts.set(key, draft);
    if (block.kind === 'form')
      return new FragmentForm(block, title, draft, answer, (field) => this.#reveal(field));
    return new FragmentSliders(block, title, draft, answer, (moving) => void (this.#held = moving));
  }

  /** Scroll as far as it takes to see `widget`, once what changed with it has its place. */
  #reveal(widget: Gtk.Widget): void {
    this.#following = false;
    this.#followPending = false;
    GLib.idle_add(GLib.PRIORITY_LOW, () => {
      const adjustment = this.#scroller.get_vadjustment();
      const [known, area] = widget.compute_bounds(this.#column);
      if (!adjustment || !known || !widget.get_mapped()) return GLib.SOURCE_REMOVE;
      const [top, bottom] = [area.get_y() - REVEAL_GAP_PX, area.get_y() + area.get_height() + REVEAL_GAP_PX];
      const value = adjustment.get_value();
      const page = adjustment.get_page_size();
      adjustment.set_value(Math.min(top, Math.max(value, bottom - page)));
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Whether the person fills in a form. What the agent goes on to say must not push the field away then. */
  #fillingIn(): boolean {
    let at = this.#column.get_root()?.get_focus() ?? null;
    if (!at?.is_ancestor(this.#column)) return false;
    while (at && at !== this.#column && !at.has_css_class(CSS.formField)) at = at.get_parent();
    return at !== null && at !== this.#column && at.is_sensitive();
  }

  /** An answer on record outranks one that waits: another device may have been faster. */
  #answerState(id: string): AnswerState {
    const answered = this.#answered.get(id);
    if (answered) return { kind: 'answered', values: answered };
    const waiting = this.#waitingAnswers.get(id);
    if (waiting) return { kind: 'waiting', values: waiting };
    if (this.#sendingAnswer?.fragment === id) return { kind: 'answered', values: this.#sendingAnswer.values };
    if (!this.#onAnswer) return { kind: 'closed', reason: _('You can only read along here.') };
    return this.#closed === undefined ? { kind: 'open' } : { kind: 'closed', reason: this.#closed };
  }

  #renderAnswers(): void {
    for (const row of this.#rows) {
      const one = this.#answering.get(row);
      for (const block of one?.blocks ?? []) block.update(this.#answerState(one!.id));
    }
  }

  /** The answers that wait in the queue. */
  setWaitingAnswers(answers: readonly FragmentAnswer[]): void {
    if (answers.length === 0 && this.#waitingAnswers.size === 0) return;
    this.#waitingAnswers = new Map(answers.map(({ fragment, values }) => [fragment, values]));
    this.#renderAnswers();
  }

  /** An answer goes out, and its line comes in a moment. */
  sendingAnswer(answer: FragmentAnswer): void {
    this.#sendingAnswer = answer;
    this.#renderAnswers();
  }

  /** That is over, whatever came of it. The next one may be on its way by now. */
  answerSettled(answer: FragmentAnswer): void {
    if (this.#sendingAnswer !== answer) return;
    this.#sendingAnswer = null;
    this.#renderAnswers();
  }

  /** Why nothing can be written here, for what the person answers with; `undefined`: it can. */
  setClosed(reason: string | undefined): void {
    if (this.#closed === reason) return;
    this.#closed = reason;
    this.#renderAnswers();
  }

  /** Whether right above `items[index]` is something the agent said or showed, so that no caption is needed. */
  #followsAgent(index: number): boolean {
    return this.#items[index - 1]?.kind === 'agent';
  }

  /** An answer may have held back its end. A fragment came whole: built again it would lose the focus. */
  #isAnswer(index: number): boolean {
    const item = this.#items[index];
    return item?.kind === 'agent' && item.fragment === undefined;
  }

  #growing(index: number): boolean {
    return this.#streaming && index === this.#items.length - 1;
  }

  /** Rows of machinery stand close together; all others keep a distance to the one above. */
  #spaceRow(index: number, row: Gtk.Widget | undefined): void {
    const [item, above] = [this.#items[index], this.#items[index - 1]];
    if (!item || !row) return;
    if (isMachinery(item) && isMachinery(above)) row.remove_css_class(CSS.gap);
    else row.add_css_class(CSS.gap);
  }

  /** Add one item as a new row at the end of the column. */
  #appendRow(index: number, item: TranscriptItem): void {
    const row = this.#buildRow(index, item);
    this.#rows.push(row);
    this.#column.append(row);
    this.#guardText(row);
    this.#keepNoteLast();
  }

  /** Show the running turn's sentence under the newest row, or take it away with `''`. */
  setTurnNote(text: string, kind: NoteKind = 'still'): void {
    this.#turnNote.set(text, kind);
    this.#keepNoteLast();
  }

  /** Offer "Send again" or not: a chat that may not send has nothing to offer. */
  setCanSendAgain(can: boolean): void {
    if (this.#canSendAgain === can) return;
    this.#canSendAgain = can;
    this.#renderMarks();
    this.#keepNoteLast();
  }

  /** The person's messages that can go out again. */
  get undelivered(): readonly Undelivered[] {
    return this.#projection.undelivered(this.#atRest && !this.#streaming);
  }

  #marksNow(): Map<number, DeliveryMark> {
    const canSend = this.#canSendAgain && !this.#streaming && this.#onSendEarlier !== undefined;
    return new Map(
      this.undelivered
        // Without a button "Not answered" says nothing the chat does not show already.
        .filter(({ state }) => canSend || state !== 'unanswered')
        .map(({ index, state }) => [
          index,
          // The words of a returned one are in the entry.
          { label: deliveryLabel(state), canSend: canSend && state !== 'returned' },
        ]),
    );
  }

  /** Draw the rows again whose mark is not what is known now. */
  #renderMarks(): void {
    const before = this.#marks;
    this.#marks = this.#marksNow();
    for (const index of new Set([...before.keys(), ...this.#marks.keys()])) {
      const [was, now] = [before.get(index), this.#marks.get(index)];
      if (was?.label !== now?.label || was?.canSend !== now?.canSend) this.#replaceRow(index);
    }
  }

  #keepAgainLast(): void {
    // The same rule as the list's mark: a mode line or a notice after the failure does not take it away.
    const due = this.#canSendAgain && endsInFailure(this.#items);
    if (due) this.#again.label = stoppedForMemory(this.#items) ? _('Continue') : _('Send again');
    const shown = this.#again.get_parent() === this.#column;
    if (shown && due && this.#again.get_prev_sibling() === (this.#rows.at(-1) ?? null)) return;
    if (shown) this.#column.remove(this.#again);
    if (due) this.#column.append(this.#again);
  }

  get items(): readonly TranscriptItem[] {
    return this.#items;
  }

  get lastPrompt(): TranscriptEntry | null {
    return this.#projection.lastPrompt;
  }

  /** The box the rows are in, for controllers of a surface (`row-menu.ts`). */
  get column(): Gtk.Widget {
    return this.#column;
  }

  /** The row `widget` is in, or `null` for a card, a button of the column or a widget elsewhere. */
  rowOf(widget: Gtk.Widget | null): { readonly index: number; readonly row: Gtk.Widget } | null {
    // Upwards until it is one of the rows: older ones are in boxes of their own (`OlderRows`).
    for (let row = widget; row && row !== this.#column; row = row.get_parent()) {
      const local = this.#rows.indexOf(row);
      if (local >= 0) return { index: this.#first + local, row };
    }
    return null;
  }

  /** The note follows the newest row: re-appended after it, since GTK 4's box has no move. */
  #keepNoteLast(): void {
    this.#keepAgainLast();
    const note = this.#turnNote.widget;
    const shown = note.get_parent() === this.#column;
    if (this.#turnNote.text === '') {
      if (shown) this.#column.remove(note);
      return;
    }
    if (shown && note.get_prev_sibling() === (this.#rows.at(-1) ?? null)) return;
    if (shown) this.#column.remove(note);
    this.#column.append(note);
  }

  /** The turn note as shown, for the headless probe; `''` while none is. */
  get turnNote(): string {
    return this.#turnNote.widget.get_parent() === this.#column ? this.#turnNote.text : '';
  }

  /**
   * Bring one row up to the current items: an answer in place, any other row by building it again.
   *
   * **`insert_child_after` rather than remove-and-append**, because the row has to land back at the
   * *same index*: appending would move that line to the bottom of the conversation every time a chunk
   * arrived, so a turn whose last thing was a tool call would shuffle it downwards with each chunk of the
   * answer above it. Put after the old row, in the box that holds it, the replacement is exactly where
   * the old one was once that is gone.
   *
   * GTK 4 removed `gtk_box_reorder_child`, so there is no "move" call to reach for here; the insertion
   * point is the whole mechanism.
   */
  #replaceRow(index: number): void {
    const local = index - this.#first;
    const previous = this.#rows[local];
    const item = this.#items[index];
    this.#stale.delete(index);
    if (!previous || !item) return;
    const answer = this.#answers.get(previous);
    if (answer && item.kind === 'agent' && !item.fragment) {
      answer.update(item.text, this.#growing(index));
      return;
    }
    const row = this.#buildRow(index, item);
    const box = previous.get_parent() as Gtk.Box;
    box.insert_child_after(row, previous);
    dropRow(previous);
    this.#rows[local] = row;
    this.#guardText(row);
    // A tool's row can become what the tool showed.
    this.#spaceRow(index + 1, this.#rows[local + 1]);
    const below = this.#items[index + 1];
    const showed = item.kind === 'agent' && item.fragment !== undefined;
    if (showed && below?.kind === 'agent' && below.fragment) this.#replaceRow(index + 1);
  }

  /** On a touch host a drag over a word scrolls; a long press selects. See `TextGuard`. */
  #guardText(row: Gtk.Widget): void {
    // An answer guards its own labels, because it adds more while it grows.
    if (this.#textGuard && !this.#answers.has(row))
      for (const label of selectableLabels(row)) this.#textGuard(label);
  }

  /**
   * Where the view is now, in the three numbers `isAtBottom` reads.
   *
   * `true` for a missing adjustment: an unallocated scrolled window cannot have been scrolled away
   * from anything, so "following" is the honest answer and the same one `isAtBottom(0, 0, 0)` gives.
   */
  #atBottom(): boolean {
    const adjustment = this.#scroller.get_vadjustment();
    if (!adjustment) return true;
    return isAtBottom(adjustment.get_value(), adjustment.get_upper(), adjustment.get_page_size());
  }

  /**
   * Follow the newest entry.
   *
   * On an idle, not inline: the adjustment's `upper` and `page_size` are both 0 until the scrolled
   * window has been allocated, and setting `value` against those is a silent no-op. A `setEntries`
   * that scrolled inline would therefore work for a window that is already open and do nothing in
   * the one case that matters — the first fill. `PRIORITY_LOW` runs after the frame that does the
   * measuring, so the numbers are real by the time this reads them.
   *
   * **This was measured, not assumed, and the inline version was the bug.** The first cut of this
   * method set the value inline, against a comment that already described the idle — and a
   * mid-stream screenshot showed the newest bubble sitting *below* the fold, half the prompt bubble
   * cut off at the composer's edge while the status line read "The agent is working".
   * The reason is that a row appended during a turn is not in `upper` yet: the column's natural
   * height grows at the next allocation, so inline arithmetic targets the *previous* end and lands
   * one bubble short. The idle is what makes `upper` include the bubble that just arrived.
   *
   * **One pending idle, not one per call.** A fast stream calls this once per chunk, and a burst of
   * ten would queue ten idle callbacks each re-reading the same adjustment; the second one already
   * has nothing to do. A single pending source is cancelled and replaced, so the callback always
   * reads the numbers as of the *latest* append rather than of a queued one.
   *
   * **And when the adjustment still cannot be read, the follow stays *owed* rather than being
   * dropped.** That is `#followPending`, and it is the part the old comment got wrong: the layout
   * does not settle on its own schedule that one idle happened to catch, and nothing was retrying.
   * The scroll is therefore attempted immediately, on the next idle, and on every later allocation
   * until it lands — bounded by `shouldRetryFollow` so a layout that never measures cannot spin.
   *
   * Scrolling on every fill is right for a *fill* and wrong for a stream, and the difference is
   * where this method sits: `setEntries` replaces the whole transcript, so the newest entry is what
   * the person asked to see. A chunk arriving into an open conversation must not yank the view while
   * somebody is reading (the plan's §6) — that is the method that appends, and it has to check
   * whether the view is already at the bottom first.
   */
  #scrollToEnd(): void {
    this.#followPending = true;
    this.#followAttempts = 0;
    // Cancelled *and* forgotten. A fast stream calls this once per chunk, so the pending idle of the
    // previous chunk is still queued here — and the number has to go with it, or `#tryFollow`'s own
    // `source_remove` (reached whenever a follow lands short) removes the same id a second time, which
    // GLib answers on stderr: six `Source ID … was not found when attempting to remove it` messages on
    // one stand-in turn, before this line cleared the field.
    if (this.#scrollSource !== null) {
      GLib.source_remove(this.#scrollSource);
      this.#scrollSource = null;
    }
    // Inline first: for a turn's chunk the window has been allocated for seconds, so this lands on the
    // first try and the idle below has nothing left to do. The constructor-time fill takes the idle
    // and the `changed` path instead, because at that moment neither can succeed — `upper` and
    // `page_size` are 0 until the window exists (`scripts/probes/scroll-settle.mjs` measures it).
    this.#tryFollow();
    // **`#scrollSource === null`, not just "still owed":** the call above may have queued its own
    // retry from inside `set_value`'s synchronous `changed`, and queuing a second idle would leave the
    // first one running with nobody holding its handle.
    if (this.#followPending && this.#scrollSource === null) {
      this.#scrollSource = GLib.idle_add(GLib.PRIORITY_LOW, () => {
        this.#scrollSource = null;
        this.#tryFollow();
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  /**
   * Pay an owed follow on an idle, never from inside the notification.
   *
   * **`changed` is emitted by the viewport from inside its own `size_allocate`, and a `set_value` made
   * there is lost to the screen.** The adjustment takes the value — `get_value()` reads the end — but the
   * viewport's `queue_allocate` for it lands while that very allocation is running and is dropped, so the
   * content keeps the old offset until something else allocates. Measured on a confirmation card
   * appended at the end (`app/tests/probes/card-scroll.ts`): `value 544 / upper 1064 / page 520`, the
   * buttons still 221 px below the pane, for as long as nothing else moved. A card is the case that shows
   * it because its height settles after the append, so the first `changed` it causes is the one that
   * matters; a growing bubble was rescued by the next chunk's own allocation.
   *
   * An idle runs after the allocation has finished, so the write is a scroll like any other. One at a
   * time, for the ownership reason `#scrollSource` documents.
   */
  #followAfterAllocation(): void {
    if (!this.#followPending || this.#scrollSource !== null) return;
    this.#scrollSource = GLib.idle_add(GLib.PRIORITY_LOW, () => {
      this.#scrollSource = null;
      this.#tryFollow();
      return GLib.SOURCE_REMOVE;
    });
  }

  /**
   * Put the view on the end, if the adjustment will say where it is.
   *
   * **`null` from `followTarget` is not a failure, it is "not measurable yet"** — and it is the only
   * thing that keeps `#followPending` set. Retrying on the next allocation rather than giving up is
   * what makes a fill issued from the constructor reach the end once the window exists; see the
   * field's own comment for the measurement.
   */
  #tryFollow(): void {
    if (!this.#followPending) return;
    if (this.#held || this.#fillingIn()) {
      this.#followPending = false;
      return;
    }
    const adjustment = this.#scroller.get_vadjustment();
    const end = adjustment ? followTarget(adjustment.get_upper(), adjustment.get_page_size()) : null;
    if (adjustment === null || end === null) {
      this.#followAttempts += 1;
      if (shouldRetryFollow(this.#followAttempts)) return; // Still owed; a later notification retries.
      // Bounded out on a layout that never measures. Giving up loudly is better than scrolling to a
      // guessed position, and the next append re-arms the whole attempt.
      this.#followPending = false;
      return;
    }
    this.#selfScrolling = true;
    try {
      adjustment.set_value(end);
    } finally {
      this.#selfScrolling = false;
    }
    // **Verify, then re-arm — do not trust the request.** `set_value` clamps silently, and a re-wrap
    // moves `upper` and `page_size` in separate notifications, so this call may have asked past the
    // real maximum and been given it instead. Reading the value back is the only way to know whether
    // the newest entry is actually on screen; measured as a partially visible last line at 480 px.
    if (followLanded(end, adjustment.get_value(), adjustment.get_upper(), adjustment.get_page_size())) {
      this.#followPending = false;
      return;
    }
    this.#followAttempts += 1;
    if (!shouldRetryFollow(this.#followAttempts)) {
      this.#followPending = false;
      return;
    }
    // Landed short, so ask again. On an idle rather than inline: the remaining `page_size` change is
    // still to come, and re-reading it in the same frame would read the same stale numbers.
    if (this.#scrollSource !== null) GLib.source_remove(this.#scrollSource);
    this.#scrollSource = GLib.idle_add(GLib.PRIORITY_LOW, () => {
      this.#scrollSource = null;
      this.#tryFollow();
      return GLib.SOURCE_REMOVE;
    });
  }
}

/**
 * The kind icon in front of a tool or thought row — one size for all of them, including the
 * status-only row, which used to be a step smaller. The three row shapes share an icon column
 * (`.lotsman-tool-status` pads to the card's own inset), and a column only reads as one if the things
 * in it are the same width.
 */
const ROW_ICON_PX = 16;

function buildItem(
  item: Exclude<TranscriptItem, { kind: 'agent' }>,
  presenter: ToolPresenter | undefined,
  book: ConfirmationBook | null,
  waiting: ReadonlySet<string>,
): Gtk.Widget {
  switch (item.kind) {
    case 'user':
      return buildUserMessage(item);
    // `dialog-information-symbolic`, and not because a thought is information. Adwaita has no icon
    // for reasoning: `chat-symbolic` and `lightbulb-symbolic` are not in the theme at all, and
    // `dialog-question-symbolic` — the name the first version used — is a "?" in a diamond that
    // reads as the missing-icon placeholder, which is what the screenshot showed. Checked with
    // `Gtk.IconTheme.has_icon`, like every icon name in this repo.
    case 'thought':
      // Proportional and dim: the body of a thought is commentary on the answer, and a command is
      // not prose. See `.lotsman-thought` and the `monospace` name class.
      return buildDisclosure(
        { icon: 'dialog-information-symbolic', title: item.summary },
        disclosureText(item.detail, CSS.thought),
        item.expanded,
      );
    case 'tool': {
      // The structured record where the line has one, the text where it does not, and the host's
      // presentation over either — `toolRow` decides all three, so Node tests what is drawn.
      const shown = toolRow(item.summary, item.call, presenter, warnPresenter);
      const asked = item.call?.toolCallId != null && waiting.has(item.call.toolCallId);
      const row =
        asked && shown.status?.tone === 'running'
          ? { ...shown, status: { label: _('Waiting for approval'), tone: shown.status.tone } }
          : shown;
      const line = row.title === '' ? buildToolStatus(row.status) : buildToolRow(row, item);
      // Once the call is over: the screenshot a command writes exists only then, and a running row is
      // rebuilt on every update.
      if (row.status?.tone === 'running' || item.call?.rawInput === undefined) return line;
      return withMedia(line, mediaRefsOfInput(item.call.rawInput, GLib.get_home_dir()));
    }
    case 'system':
      if (item.failure) return buildFailure(item.failure);
      return item.notice ? buildNotice(item.notice) : buildNote(item.text, item.tone);
    case 'host': {
      if (item.type === CONFIRMATION_HOST_TYPE) {
        const confirmation = confirmationForCard(item.data, item.at, book);
        if (confirmation !== null) {
          return buildConfirmationCard(confirmation, new Date(), (id, approve) => {
            book?.answer(id, approve);
          });
        }
      }
      return buildHostRow(item.text, item.icon);
    }
    // Unreachable for what `toTranscriptItems` returns; a note rather than `undefined` if an item
    // from a newer core ever gets here, so `append` never gets a missing widget.
    default:
      return buildNote(String((item as { text?: unknown }).text ?? ''));
  }
}

/**
 * `row` with previews of the local media it names under it (`media-preview.ts`), or `row` alone. The
 * row and its previews are one item, so the transcript's spacing and its rebuild of a changed row treat
 * them as one.
 */
function withMedia(row: Gtk.Widget, refs: readonly MediaRef[]): Gtk.Widget {
  const strip = buildMediaStrip(refs);
  if (strip === null) return row;
  const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 8 });
  column.append(row);
  column.append(strip);
  return column;
}

/** A presenter failure, on stderr beside the widget's other `lotsman:` lines (`LotsmanChat.#onNotice`). */
function warnPresenter(message: string): void {
  console.warn(`lotsman: ${message}`);
}

/**
 * One message the person typed: a bubble, on their own side.
 *
 * `halign` is set on the **bubble**, not on the label inside it, and that is the part that is easy to
 * get backwards: a child of a vertical `Gtk.Box` is given its natural width unless it expands, so
 * the alignment has to be on the widget the box places. A wrapping label's natural width is the
 * *unwrapped* text, so a short prompt is a short bubble and a long one is capped by the clamp and
 * wraps there — which is what makes the column read as a conversation rather than as full-width
 * paragraphs.
 *
 * **Only the person's messages get one**, and `agent-message.ts` says why the answer does not.
 */
function buildBubble(text: string, align: Gtk.Align, speaker: string): Gtk.Widget {
  return buildLabel({
    text,
    xalign: 0,
    align: takesFullWidth(text) ? Gtk.Align.FILL : align,
    cssClasses: [CSS.bubble, speaker, CSS.transcriptText],
  });
}

/** A picture in a message is drawn this tall at most: a few lines of text, like a media tile. */
const MESSAGE_IMAGE_HEIGHT_PX = 160;
const MESSAGE_IMAGE_WIDTH_PX = 200;

/**
 * The person's message: its pictures, then its bubble, both on their side. The pictures are the
 * previews the entry keeps (ADR 0028), so a message that was only a picture has no bubble at all.
 */
function buildUserMessage(item: Extract<TranscriptItem, { kind: 'user' }>): Gtk.Widget {
  const own = buildOwnMessage(item);
  // Another session wrote it (ADR 0035 §2): drawn like a message, under a caption naming the sender,
  // so it never reads as the person's own word. One added to a running turn (ADR 0037) says that too:
  // the answer around it is the same turn's.
  const from = item.from
    ? fmt(_('From {session} on {device}'), { session: item.from.session, device: item.from.device })
    : '';
  const caption = [from, item.steered ? steeredCaption() : ''].filter((part) => part !== '').join(' · ');
  if (caption === '') return own;
  const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, halign: Gtk.Align.END });
  column.append(
    new Gtk.Label({
      label: caption,
      xalign: 1,
      wrap: true,
      cssClasses: ['dim-label', 'caption'],
    }),
  );
  column.append(own);
  return column;
}

/** What stands under a message that has no answer, and whether it can be sent from there. */
interface DeliveryMark {
  readonly label: string;
  readonly canSend: boolean;
}

function withDeliveryMark(message: Gtk.Widget, mark: DeliveryMark, send: () => void): Gtk.Widget {
  const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, halign: Gtk.Align.END });
  column.append(message);
  const line = new Gtk.Box({ spacing: 4, halign: Gtk.Align.END });
  line.append(new Gtk.Image({ iconName: 'dialog-warning-symbolic', pixelSize: 14, cssClasses: ['warning'] }));
  line.append(new Gtk.Label({ label: mark.label, cssClasses: [CSS.dim, 'caption'] }));
  if (mark.canSend) {
    const button = new Gtk.Button({ label: sendAgainLabel(), cssClasses: ['flat', 'caption'] });
    button.connect('clicked', send);
    line.append(button);
  }
  column.append(line);
  return column;
}

function buildOwnMessage(item: Extract<TranscriptItem, { kind: 'user' }>): Gtk.Widget {
  const images = item.images ?? [];
  if (images.length === 0) return buildBubble(item.text, Gtk.Align.END, CSS.bubbleUser);
  const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6, halign: Gtk.Align.END });
  const strip = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6, halign: Gtk.Align.END });
  for (const image of images) {
    const size = thumbSize(image.width, image.height, MESSAGE_IMAGE_HEIGHT_PX, MESSAGE_IMAGE_WIDTH_PX);
    // Several pictures share the column's width; one keeps its full preview size.
    const share = Math.min(images.length, 2);
    const picture = fixedPicture(
      previewTexture(image),
      Math.round(size.width / share),
      Math.round(size.height / share),
      {
        cssClass: CSS.messageImage,
        label: _('Image in your message'),
        missingIcon: 'image-missing-symbolic',
      },
    );
    strip.append(picture);
  }
  column.append(strip);
  if (item.text !== '') column.append(buildBubble(item.text, Gtk.Align.END, CSS.bubbleUser));
  return column;
}

/**
 * A tool call as one quiet line: icon, the title with its path ellipsized in the middle, and the
 * status as a small mark — or dim text while it is still going. No frame: a card per call made the
 * machinery the heaviest thing in a column whose answer is unboxed.
 *
 * **The home directory is `~`.** An agent's title carries absolute paths, and `/home/<name>/…` is the
 * longest and least informative part of one; the full text stays in the tooltip. The middle is what an
 * ellipsis cuts, because a path's start (the project) and its end (the file) are what a person reads.
 * A subtitle is only ever a host presenter's (`toolRow`), drawn as a dim caption under the title.
 *
 * **It opens when there is something behind it.** The record keeps a call's input and never its
 * output, so what a tap shows is that input as code, or the recorded body of an older line. A call whose
 * input says nothing the line does not is a plain row with no chevron.
 */
function buildToolRow(line: ToolRow, item: ToolItem): Gtk.Widget {
  const title = item.call?.title ?? parseToolLine(item.summary).title;
  const code = toolDetail(line.title, title, item.call?.rawInput);
  const body =
    item.detail !== null
      ? disclosureText(item.detail, CSS.mono)
      : code &&
        (() => {
          const { widget } = buildCodeCard({ ...code, wrap: true });
          widget.add_css_class(CSS.disclosureCode);
          return widget;
        });
  return buildDisclosure(
    {
      icon: line.icon,
      title: shortenHome(line.title, GLib.get_home_dir()),
      tooltip: line.title,
      subtitle: line.subtitle,
      mark: line.status === null ? null : buildStatusMark(line.status),
      // A command and its description are read from their start, a path from both ends.
      middle: code?.language !== 'bash',
    },
    body,
    item.expanded,
  );
}

const STATUS_ICONS = {
  done: 'object-select-symbolic',
  failed: 'dialog-error-symbolic',
  'cut-off': 'process-stop-symbolic',
} as const;

/** A status as a small mark: a check, an error or a stop sign, or the word while the call is running. */
function buildStatusMark(status: NonNullable<ToolLine['status']>): Gtk.Widget {
  if (status.tone === 'running') {
    return new Gtk.Label({
      label: status.label,
      useMarkup: false,
      valign: Gtk.Align.CENTER,
      cssClasses: [CSS.dim, 'caption'],
    });
  }
  const mark = new Gtk.Image({
    iconName: STATUS_ICONS[status.tone],
    pixelSize: 14,
    tooltipText: status.label,
    cssClasses: [status.tone === 'failed' ? 'error' : CSS.dim],
  });
  mark.update_property([Gtk.AccessibleProperty.LABEL], [status.label]);
  return mark;
}

/**
 * A line the host recorded (`LotsmanChat.appendHostItem`): its text, after its icon if it named one.
 *
 * The status row's geometry (`.lotsman-tool-status`) rather than a card, so the icon sits in the
 * column the tool rows put theirs in, and full-contrast text rather than a note: a host line is
 * something that happened in the conversation — an order placed — not the conversation's own
 * bookkeeping, and `buildNote`'s centred dim line would rank it below a mode change.
 */
function buildHostRow(text: string, icon: string | null): Gtk.Widget {
  const row = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 10,
    cssClasses: [CSS.toolStatus],
  });
  if (icon !== null) row.append(new Gtk.Image({ iconName: icon, pixelSize: ROW_ICON_PX }));
  const label = buildLabel({ text, xalign: 0, cssClasses: [CSS.transcriptText] });
  // Expanded for the same reason the tool title is: a wrapping label in a horizontal box is otherwise
  // handed its unwrapped natural width.
  label.set_hexpand(true);
  row.append(label);
  return row;
}

/**
 * A tool line that carries a status and no title — the second half of one call.
 *
 * It is a caption rather than a card because there is nothing to name: a card here would need a
 * heading the agent never sent, and the line belongs to the call above it anyway.
 */
function buildToolStatus(status: ToolLine['status']): Gtk.Widget {
  const row = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
    cssClasses: [CSS.toolStatus],
  });
  row.append(new Gtk.Image({ iconName: TOOL_FALLBACK_ICON, pixelSize: ROW_ICON_PX, cssClasses: [CSS.dim] }));
  row.append(
    status === null
      ? buildLabel({ text: _('Tool call'), xalign: 0, cssClasses: [CSS.dim, 'caption'] })
      : buildStatusMark(status),
  );
  return row;
}

/**
 * A centred system note. Quiet, because it is not a speaker: a mode change is the conversation's own
 * bookkeeping and must not outrank the messages around it.
 */
function buildNote(text: string, tone: 'error' | null = null): Gtk.Widget {
  // An error is the one note that must be read, so it drops the dimming and takes Adwaita's own
  // `error` text colour, which the theme keeps readable on light and dark.
  // The whole width, not `halign: CENTER`: it looks the same and spares the search for a width (`takesFullWidth`).
  return buildLabel({
    text,
    xalign: 0.5,
    cssClasses: tone === 'error' ? [CSS.note, CSS.noteError, 'error'] : [CSS.note],
  });
}

/**
 * A turn that brought no answer: what happened, and the agent's own reason under it. Selectable, because
 * the reason can name a page or a setting to look up.
 */
function buildFailure(failure: TurnFailure): Gtk.Widget {
  const { title, detail } = failureText(failure);
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2 });
  box.append(buildNote(title, 'error'));
  if (detail !== '') {
    const why = buildLabel({
      text: detail,
      xalign: 0.5,
      cssClasses: [CSS.note, CSS.noteError],
    });
    why.justify = Gtk.Justification.CENTER;
    box.append(why);
  }
  // A provider's sentence often ends in the page where the setting is that it wants changed.
  for (const { url, site } of linksIn(failure.reason ?? '')) {
    const label = fmt(_('Read more on {site}'), { site });
    box.append(
      new Gtk.LinkButton({
        uri: url,
        label,
        tooltipText: url,
        halign: Gtk.Align.CENTER,
        // What a finger hits.
        heightRequest: 44,
      }),
    );
  }
  if (failure.kind === 'refusal' && failure.reason) {
    box.append(
      buildDisclosure(
        { icon: 'dialog-information-symbolic', title: _('Explanation from the agent') },
        disclosureText(failure.reason, CSS.dim),
        false,
      ),
    );
  }
  return box;
}

/** Above this a title is cut on a phone, so the body repeats it in full. */
const NOTICE_TITLE_MAX = 36;

/** Nobody picked it, so the way back is named: the row right under the conversation. */
const cameBackText = (before: string, { model, effort }: EntryNotice): string =>
  model !== undefined
    ? fmt(_('This chat ran on {before}. Now it runs on {model}. You can change it below.'), { before, model })
    : fmt(_('The effort of this chat was {before}. Now it is {effort}. You can change it below.'), {
        before,
        effort: effort ?? '',
      });

/** Something the agent said beside its answer, or a model it moved to: one line, the rest behind it. */
function buildNotice(notice: EntryNotice): Gtk.Widget {
  if (notice.before !== undefined && (notice.model ?? notice.effort) !== undefined)
    return buildNote(cameBackText(notice.before, notice));
  const title = notice.model ? fmt(_('Now running on {model}'), { model: notice.model }) : notice.title;
  if (!notice.detail) return buildNote(title, notice.severity === 'error' ? 'error' : null);
  const alarming = notice.severity === 'error' || notice.severity === 'warning';
  const other = alarming ? 'dialog-warning-symbolic' : 'dialog-information-symbolic';
  const icon = notice.model ? 'object-flip-horizontal-symbolic' : other;
  const cut = !notice.model && title.length > NOTICE_TITLE_MAX;
  const body = cut ? `${title}\n\n${notice.detail}` : notice.detail;
  return buildDisclosure({ icon, title, tooltip: title }, disclosureText(body, CSS.dim), false);
}

/**
 * One closed line that opens: a tool call, or a thought.
 *
 * Both are the same widget, which is the point of `DisclosureItem` carrying `summary`/`detail`/
 * `expanded` together. A tool call and a thought differ in their icon and in the type of their body;
 * the interaction is one. `detail === null` is the third shape: a tool line carries no payload, so
 * the same head is returned as a plain row and no chevron is drawn at all — a disclosure that opens
 * onto nothing is a control that points at nothing, and this file's own header forbids those.
 */
interface DisclosureHead {
  readonly icon: string;
  readonly title: string;
  readonly tooltip?: string;
  readonly subtitle?: string | null;
  /** What sits at the end of the line before the chevron: a tool call's status. */
  readonly mark?: Gtk.Widget | null;
  /** Cut the title in the middle (a path) rather than at the end (a sentence). */
  readonly middle?: boolean;
}

/** The body of a line that opens, built when it first does: a chat holds hundreds that never are. */
type DisclosureBody = () => Gtk.Widget;

/** A body of plain text: a label and not a `Gtk.TextView`, because it is a short input or a thought. */
function disclosureText(text: string | null, bodyClass: string): DisclosureBody | null {
  if (text === null) return null;
  return () => {
    const body = buildLabel({ text, xalign: 0, cssClasses: [CSS.disclosureBody, bodyClass] });
    body.wrapMode = Pango.WrapMode.WORD_CHAR;
    return body;
  };
}

function buildDisclosure(head: DisclosureHead, body: DisclosureBody | null, expanded: boolean): Gtk.Widget {
  // The icon is the *kind* — a tool call, a thought — not the open/closed state; that is the chevron
  // at the other end, and only a line with a body gets one. Icon names are verified with
  // `Gtk.IconTheme.has_icon`; one the theme lacks renders as a broken-image placeholder.
  const line = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 8, hexpand: true });
  line.append(new Gtk.Image({ iconName: head.icon, pixelSize: ROW_ICON_PX, cssClasses: [CSS.dim] }));
  // One line, never wrapped: the row is a summary, and the whole text is one tap away in the body
  // or on hover. Not selectable either — a selectable label would take the tap the row is for.
  const title = new Gtk.Label({
    label: head.title,
    useMarkup: false,
    xalign: 0,
    hexpand: true,
    ellipsize: head.middle === true ? Pango.EllipsizeMode.MIDDLE : Pango.EllipsizeMode.END,
    tooltipText: head.tooltip ?? null,
    cssClasses: [CSS.toolTitle],
  });
  if (head.subtitle == null) {
    line.append(title);
  } else {
    const text = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 2,
      hexpand: true,
      valign: Gtk.Align.CENTER,
    });
    text.append(title);
    text.append(
      new Gtk.Label({
        label: head.subtitle,
        useMarkup: false,
        xalign: 0,
        ellipsize: Pango.EllipsizeMode.END,
        cssClasses: [CSS.dim, 'caption'],
      }),
    );
    line.append(text);
  }
  if (head.mark != null) line.append(head.mark);

  if (body === null) {
    line.add_css_class(CSS.toolRow);
    return line;
  }

  const chevron = new Gtk.Image({ iconName: 'pan-end-symbolic', pixelSize: 12, cssClasses: [CSS.dim] });
  line.append(chevron);
  const revealer = new Gtk.Revealer({
    transitionType: Gtk.RevealerTransitionType.SLIDE_DOWN,
    transitionDuration: 150,
  });
  // A button, so the whole line is the target and a keyboard reaches it; flat, so it is still a line.
  const toggle = new Gtk.Button({ child: line, cssClasses: ['flat', CSS.toolRow, CSS.toolRowOpens] });
  toggle.set_focus_on_click(false);
  const apply = (open: boolean): void => {
    if (open) revealer.child ??= body();
    revealer.revealChild = open;
    chevron.iconName = open ? 'pan-down-symbolic' : 'pan-end-symbolic';
    toggle.update_state([Gtk.AccessibleState.EXPANDED], [open ? 1 : 0]);
  };
  apply(expanded);
  toggle.connect('clicked', () => apply(!revealer.revealChild));

  const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  column.append(toggle);
  column.append(revealer);
  return column;
}

interface LabelSpec {
  readonly text: string;
  /** Text alignment inside the label's own width. 0 hugs the start, 0.5 centres. */
  readonly xalign: number;
  readonly cssClasses: readonly string[];
  /** Where the label sits in the column. Defaults to filling it — a bubble overrides it. */
  readonly align?: Gtk.Align;
}

/**
 * The one place a `Gtk.Label` is built in this file.
 *
 * **`useMarkup: false` is the point of this function.** See the file header: the text is the agent's
 * own words, GTK parses markup on assignment, and a string it refuses renders as an empty label.
 *
 * `wrap` and `selectable` together, because this is text somebody came to read and may well have
 * come to copy — a label that cannot be selected is a screenshot. `xalign: 0` because a wrapped
 * paragraph is ragged on the right anyway and centring it would just make both edges ragged.
 */
function buildLabel(spec: LabelSpec): Gtk.Label {
  return new Gtk.Label({
    label: spec.text,
    useMarkup: false,
    wrap: true,
    selectable: true,
    xalign: spec.xalign,
    ellipsize: Pango.EllipsizeMode.NONE,
    halign: spec.align ?? Gtk.Align.FILL,
    cssClasses: [...spec.cssClasses],
  });
}

/** The confirmation id a host line carries, or `null` when it is some other host's line. */
function cardId(data: unknown, type: string): string | null {
  if (type !== CONFIRMATION_HOST_TYPE || typeof data !== 'object' || data === null) return null;
  const { id } = data as { id?: unknown };
  return typeof id === 'string' ? id : null;
}
