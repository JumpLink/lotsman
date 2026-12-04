/**
 * The composer: the message entry and the buttons under the conversation.
 *
 * **It is a bottom bar, not a child of the transcript.** A bottom bar does not move when the
 * transcript scrolls, so the text being written stays where it was written. It is also one of the
 * three things `createNavShell` cannot host, which is the measured reason the shell is hand-built
 * (`window.ts`'s header).
 *
 * **The field, the Send/Stop button and the rounded bar are Priel's** (`Priel.ComposerBar` and the
 * `Priel.MessageEntry` it owns, `LGPL-2.1-or-later`; this package is `LGPL-3.0-or-later`, which may
 * load it as it is). This file only decides what they show. Read-aloud and push to talk are buttons
 * in the bar's start slot, the agent's model and mode buttons are in its end slot, and the bar knows
 * none of them.
 *
 * **The button is one widget whose action is swapped, never two widgets shown and hidden.**
 * `composerView` returns one action and `set_action` keeps icon, tooltip and accessible label in
 * step. The label is never blank: it is the action's own name, plus the reason when `composerView`
 * has one. Both actions come through `action-activated`, so Priel's default Send (which submits
 * itself) is never in play; Enter in the entry reaches the same `#activate()`.
 *
 * **Nothing here is markup.** The entry wraps a `Gtk.TextView`, which has no markup rendering, and
 * the status line is plain text.
 *
 * **`clearDraft` is a method rather than a side effect of `setState`.** Whether a draft survives a
 * state change is a decision, and it lives in `core/composer-state.ts` as `keepsDraft`.
 *
 * **Measured, and why the calls look as they do** (the numbers are Priel's `docs/design/composer.md`,
 * GTK 4.24.2, libadwaita 1.10):
 * - `Gtk.TextView` has no hint property, so the hint is a label Priel draws over the field.
 * - A text view in a scrolled window with an `AUTOMATIC` policy cannot be one line high: its minimum is
 *   58 px, the scrollbar's length added. Priel uses `EXTERNAL`, so the field is 34 px empty.
 * - `send-symbolic` and `arrow-up-symbolic` do not exist (`scripts/probes/icon-names.mjs`); the Send
 *   icon is `go-up-symbolic`, and `audio-speakers-symbolic` stands in for the missing `speaker-symbolic`.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Priel from '@girs/priel-0';

import { _, composerView, dictationInsertion, type ComposerInput, type DictationView } from '@lotsman/core';
import type { ConfigRow } from './config-row.ts';
import { CONTENT_MAX_WIDTH_PX } from './constants.ts';

/** The Send icon (see the header: the obvious names do not exist). */
const SEND_ICON = 'go-up-symbolic';
/** The Stop icon. A filled square, which is what stopping a running turn looks like. */
const STOP_ICON = 'process-stop-symbolic';
const READ_ALOUD_ICON = 'audio-speakers-symbolic';
const DICTATION_ICON = 'audio-input-microphone-symbolic';
/** Labels are functions, not constants: a lookup at module load would run before a translator registers. */
const dictationLabel = () => _('Speak');
const sendLabel = () => _('Send');
const stopLabel = () => _('Stop');
const readAloudLabel = () => _('Conversation');
const readAloudTooltip = () => _("Read the agent's answers aloud.");
/** Under this width the entry would keep too little beside the model and mode buttons. */
const NARROW_COMPOSER_PX = 540;
const hint = () => _('Ask the agent…');

export interface ComposerOptions {
  /**
   * Called with the entry's text when Send is pressed. Only reachable while an agent is attached and a
   * session is open, because `composerView` disables the button otherwise.
   *
   * The window's implementation appends the prompt to the store and the transcript itself: the surface
   * that will show it is the one that has to write it, and a controller that recorded it would mean the
   * controller knew about a widget it does not own.
   */
  readonly onSend?: (text: string) => void;
  /** Called when Stop is pressed. Reachable only while a turn runs, so it needs no guard. */
  readonly onStop?: () => void;
  /**
   * Called when the read-aloud toggle is flipped by a person.
   *
   * **Absent means the toggle is not built at all**, and that is the whole gate: `readAloudOffered`
   * says whether the host gave a speech engine and whether the `voice` policy allows one, and a
   * control for a feature that cannot run is worse than no control. Not built rather than built and
   * disabled, because a disabled toggle is a promise with no way to keep it.
   */
  readonly onReadAloud?: (on: boolean) => void;
  /**
   * Push to talk: the microphone button went down / came up. **Absent means no button**, the same
   * gate as `onReadAloud`. What a press means (record, or install the model) is the host's, from
   * `DictationView.installs`; the composer only reports the pointer.
   */
  readonly onDictationPress?: () => void;
  readonly onDictationRelease?: () => void;
  /**
   * The render inputs, read once. See `core/composer-state.ts`: every one of them is somebody else's
   * answer (the turn machine, the agent's life, which session is open), which is what makes the composer
   * a renderer rather than a second opinion.
   */
  readonly input: ComposerInput;
  /**
   * `ConfigRow.widget`, packed into the bar's end slot, next to Send.
   *
   * **A widget to place, not a row to drive.** The composer never calls a method on it, never reads it
   * and never shows or hides it — `ConfigRow` does all of that on the agent's answer, on its own clock
   * (`window.ts`'s field comment). Passing the widget rather than the object is what keeps that true:
   * there is nothing here to call.
   */
  readonly config: ConfigRow;
}

export class Composer {
  /** Pack this into the `Adw.ToolbarView` as its bottom bar. */
  readonly widget: Gtk.Widget;

  readonly #bar: Priel.ComposerBar;
  /** The `Gtk.TextView` inside Priel's entry, see `innerTextView`. */
  readonly #text: Gtk.TextView;
  /** The read-aloud toggle, or `null` when the host offered no speech engine. */
  readonly #readAloud: Gtk.ToggleButton | null;
  /** The microphone button, or `null` when the host offered no recogniser. */
  readonly #dictation: Gtk.Button | null;
  #dictationView: DictationView | null = null;
  #dictationSync = 0;
  /** The agent's own error for its options, shown on the status line while nothing outranks it. */
  #note = '';
  readonly #onSend: ((text: string) => void) | undefined;
  readonly #onStop: (() => void) | undefined;
  readonly #onReadAloud: ((on: boolean) => void) | undefined;
  /** True while `setReadAloud` moves the toggle, so the host is not told about its own change. */
  #syncingReadAloud = false;
  #input: ComposerInput;

  constructor(options: ComposerOptions) {
    this.#input = options.input;
    this.#onSend = options.onSend;
    this.#onStop = options.onStop;
    this.#onReadAloud = options.onReadAloud;

    this.#bar = new Priel.ComposerBar();
    const entry = this.#bar.get_entry();
    this.#text = innerTextView(entry);
    entry.hint = hint();
    // Tab inserts a tab into a prompt, as it always did here; Priel's default is that Tab leaves the field.
    entry.accepts_tab = true;
    // Enter sends, Shift/Ctrl+Enter breaks the line (the entry decides). It goes through the SAME
    // `#activate()` as the button, so there is one send path rather than two that can disagree.
    entry.connect('submit', () => this.#activate());
    this.#bar.connect('action-activated', () => this.#activate());

    // Read-aloud and push to talk are slot buttons, and only when there is something to use.
    this.#readAloud = this.#onReadAloud ? this.#buildReadAloud() : null;
    if (this.#readAloud) this.#bar.pack_start(this.#readAloud);
    this.#dictation =
      options.onDictationPress && options.onDictationRelease
        ? this.#buildDictation(options.onDictationPress, options.onDictationRelease)
        : null;
    if (this.#dictation) this.#bar.pack_start(this.#dictation);
    const config = options.config.widget;
    this.#bar.pack_end(config);

    // The bar has no margin of its own, the host places it: 12 px at the sides and below, 6 above, as
    // a bottom bar of an `Adw.ToolbarView` gets (the bottom bar is `flat`, `chat.blp`).
    this.#bar.set_margin_top(6);
    this.#bar.set_margin_bottom(12);
    this.#bar.set_margin_start(12);
    this.#bar.set_margin_end(12);

    // **Under the phone floor the model and mode buttons leave the slot.** At 360 px they leave the
    // entry about a dozen pixels and its hint reads "…" (measured), so below `NARROW_COMPOSER_PX` they sit
    // in a line under the bar, as they did before Priel. The bar is not told: a slot is the host's.
    const below = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    column.append(this.#bar);
    column.append(below);
    const breakpoint = new Adw.Breakpoint({
      condition: Adw.BreakpointCondition.parse(`max-width: ${NARROW_COMPOSER_PX}px`),
    });
    breakpoint.connect('apply', () => {
      this.#bar.remove(config);
      below.append(config);
      config.set_halign(Gtk.Align.END);
      config.set_margin_end(12);
      config.set_margin_bottom(8);
      this.#bar.set_margin_bottom(2);
    });
    breakpoint.connect('unapply', () => {
      below.remove(config);
      this.#bar.pack_end(config);
      config.set_halign(Gtk.Align.FILL);
      config.set_margin_end(0);
      config.set_margin_bottom(0);
      this.#bar.set_margin_bottom(12);
    });

    // **The same clamp maximum as the transcript, imported rather than written out**: the
    // conversation and the thing you type into it are one column.
    const clamp = new Adw.Clamp({
      child: column,
      maximumSize: CONTENT_MAX_WIDTH_PX,
      tighteningThreshold: CONTENT_MAX_WIDTH_PX,
    });
    // A breakpoint bin insists on a minimum size of its own; 1 px asks for none, the host's pane decides.
    const bin = new Adw.BreakpointBin({ child: clamp, widthRequest: 1, heightRequest: 1 });
    bin.add_breakpoint(breakpoint);
    this.widget = bin;

    this.#render();
  }

  /** New render inputs. Renders through `composerView` and nothing else. */
  setInput(input: ComposerInput): void {
    this.#input = input;
    this.#render();
  }

  /** Whether reading aloud is on. `false` when the toggle was never built. */
  get readAloudOn(): boolean {
    return this.#readAloud?.active ?? false;
  }

  /**
   * Move the toggle without telling the host about it, so a host that mirrors the toggle has no loop.
   */
  setReadAloud(on: boolean): void {
    if (!this.#readAloud || this.#readAloud.active === on) return;
    this.#syncingReadAloud = true;
    this.#readAloud.active = on;
    this.#syncingReadAloud = false;
  }

  /**
   * Render the microphone button and its line from `dictationView`.
   *
   * **The button is touched on the next idle, never inside the call.** This runs from the button's own
   * `pressed`/`released` handler (`#buildDictation`), and `released` moves the state to *transcribing*,
   * which makes the button insensitive. GTK resets a widget's controllers when it goes insensitive,
   * freeing the gesture's sequence while the gesture is still dispatching that event; the next read of
   * the event segfaults in `gdk_event_get_event_sequence` (OnePlus 6T, 2026-12-05).
   */
  setDictation(view: DictationView): void {
    this.#dictationView = view;
    if (this.#dictation && this.#dictationSync === 0) {
      this.#dictationSync = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        this.#dictationSync = 0;
        this.#applyDictation();
        return GLib.SOURCE_REMOVE;
      });
    }
    this.#render();
  }

  #applyDictation(): void {
    const view = this.#dictationView;
    if (!this.#dictation || !view) return;
    this.#dictation.sensitive = view.buttonEnabled;
    this.#dictation.tooltipText = view.tooltip;
    this.#dictation.remove_css_class('destructive-action');
    if (view.recording) this.#dictation.add_css_class('destructive-action');
  }

  /**
   * Put dictated text into the entry at the cursor, for review. **Never sends.** The spacing is
   * core's `dictationInsertion`, so words do not run together or double a space.
   */
  insertAtCursor(text: string): void {
    const buffer = this.#text.get_buffer();
    const start = buffer.get_start_iter();
    const end = buffer.get_end_iter();
    const cursor = buffer.get_iter_at_mark(buffer.get_insert());
    const insertion = dictationInsertion(
      buffer.get_text(start, cursor, false),
      buffer.get_text(cursor, end, false),
      text,
    );
    if (insertion === '') return;
    buffer.insert_at_cursor(insertion, -1);
    this.#bar.get_entry().grab_focus();
  }

  /**
   * Press and hold, not click: a capture-phase gesture on the button, so the button's own `clicked`
   * (which fires on release) is not the trigger. Keyboard activation does nothing here — the hold
   * key (chat.ts) is the keyboard path.
   */
  #buildDictation(onPress: () => void, onRelease: () => void): Gtk.Button {
    const button = new Gtk.Button({
      iconName: DICTATION_ICON,
      cssClasses: ['flat', 'circular'],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [dictationLabel()]);
    const gesture = new Gtk.GestureClick({ button: 1, propagationPhase: Gtk.PropagationPhase.CAPTURE });
    gesture.connect('pressed', () => onPress());
    gesture.connect('released', () => onRelease());
    gesture.connect('cancel', () => onRelease());
    button.add_controller(gesture);
    return button;
  }

  /**
   * The toggle, named in the tooltip and the accessible label: an icon-only button with neither is
   * announced as nothing at all.
   */
  #buildReadAloud(): Gtk.ToggleButton {
    const toggle = new Gtk.ToggleButton({
      iconName: READ_ALOUD_ICON,
      tooltipText: readAloudTooltip(),
      cssClasses: ['flat', 'circular'],
    });
    toggle.update_property([Gtk.AccessibleProperty.LABEL], [readAloudLabel()]);
    toggle.connect('toggled', () => {
      if (this.#syncingReadAloud) return;
      this.#onReadAloud?.(toggle.active);
    });
    return toggle;
  }

  /**
   * Press Stop, the way the button does.
   *
   * **Through `#activate()` and not `onStop`**: calling `onStop` directly would be a second way to
   * press Stop, and the two would drift the moment the handler grew a step. **A no-op when the button
   * is not Stop**: the turn may have settled since the hook fired, and clicking Send would send a prompt.
   */
  stop(): void {
    if (composerView(this.#input).action !== 'stop') return;
    this.#activate();
  }

  /** The agent's own error for its options, shown on the status line while nothing outranks it. */
  setNote(note: string): void {
    this.#note = note;
    this.#render();
  }

  /** Empty the entry. The *caller* decides whether to — see `keepsDraft`. */
  clearDraft(): void {
    this.#bar.get_entry().set_text('');
  }

  /** The entry's text, trimmed. Trimmed here so "did I type anything" has exactly one answer. */
  text(): string {
    return this.#bar.get_entry().get_text().trim();
  }

  /**
   * The one send path, reached from the button and from Enter.
   *
   * It asks `composerView` again rather than trusting the last render: a key press can arrive
   * between a cancel going out and the next frame, and a control acting on a stale view is the
   * control this window forbids.
   */
  #activate(): void {
    const view = composerView(this.#input);
    if (!view.buttonEnabled) return;
    if (view.action === 'stop') {
      this.#onStop?.();
      return;
    }
    this.#onSend?.(this.text());
  }

  /** Render the whole composer from `composerView`; rebuilt rather than diffed. */
  #render(): void {
    const view = composerView(this.#input);
    const isStop = view.action === 'stop';
    const name = isStop ? stopLabel() : sendLabel();

    // The label is never blank: `view.reason` is `''` exactly when the button works, so it is the
    // action's own name plus the reason when there is one. Stop is destructive, Send suggested.
    this.#bar.set_action(
      isStop ? STOP_ICON : SEND_ICON,
      view.reason ? `${name} — ${view.reason}` : name,
      isStop ? Priel.ComposerActionRole.DESTRUCTIVE : Priel.ComposerActionRole.SUGGESTED,
      view.buttonEnabled,
    );

    // Editable, not insensitive: a read-only entry keeps its text and its colours.
    this.#text.editable = view.entryEditable;
    this.#bar.get_entry().tooltipText = view.reason;

    // **On screen, not only on hover.** The reason wins over the status; a reason the page above
    // already states (`reasonOnPage`) stays in the tooltip and the accessible name only.
    this.#bar.set_status(
      (view.reasonOnPage ? '' : view.reason) || this.#dictationView?.status || this.#note || view.status,
    );
  }
}

/**
 * The text view inside Priel's entry. **A gap, not a design**: the entry has no `editable` and no
 * insert-at-cursor, and dictation needs both, so this walks the entry's descendants for the one
 * `Gtk.TextView`. It throws rather than guesses when there is none.
 */
function innerTextView(root: Gtk.Widget): Gtk.TextView {
  const stack: Gtk.Widget[] = [root];
  while (stack.length > 0) {
    const widget = stack.pop()!;
    if (widget instanceof Gtk.TextView) return widget;
    for (let child = widget.get_last_child(); child; child = child.get_prev_sibling()) stack.push(child);
  }
  throw new Error('Priel.MessageEntry holds no Gtk.TextView');
}
