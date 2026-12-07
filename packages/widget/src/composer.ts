/**
 * The composer: the message entry and the buttons under the conversation.
 *
 * **It is a bottom bar, not a child of the transcript.** A bottom bar does not move when the
 * transcript scrolls, so the text being written stays where it was written. It is also one of the
 * three things `createNavShell` cannot host, which is the measured reason the shell is hand-built
 * (`window.ts`'s header).
 *
 * **The field, the Send/Stop button and the rounded bar are gjsify's own**: `ComposerBar`,
 * `ChatEntry` and `ChatActionButton` from `@gjsify/adwaita-extended`, shared with Curlew. This file
 * only decides what they show. Read-aloud and push to talk are slot buttons in the bar's end slot;
 * the agent's settings row sits under the bar.
 *
 * **The button is one widget whose action is swapped, never two widgets shown and hidden.**
 * `composerView` returns one action and `ChatActionButton.setAction` keeps icon, tooltip and
 * accessible label in step. The label is never blank: it is the action's own name, plus the reason
 * when `composerView` has one.
 *
 * **Nothing here is markup.** `ChatEntry` wraps a `Gtk.TextView`, which has no markup rendering, and
 * the status line is a plain label.
 *
 * **`clearDraft` is a method rather than a side effect of `setState`.** Whether a draft survives a
 * state change is a decision, and it lives in `core/composer-state.ts` as `keepsDraft`.
 */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';
import { ComposerBar } from '@gjsify/adwaita-extended';
import type { AgentTasksView, ConversationView, MicView, QueuedMessage, SlashCommand } from '@lotsman/core';

import {
  _,
  commandSuggestions,
  completionFor,
  composerView,
  dictationInsertion,
  placeCommand,
  voiceUnavailableTooltip,
  workingElapsed,
  type ComposerInput,
  type DictationView,
} from '@lotsman/core';
import { CommandStrip, openCommandMenu } from './command-menu.ts';
import { CSS } from './css.ts';
import type { ConfigRow } from './config-row.ts';
import { CONTENT_MAX_WIDTH_PX } from './constants.ts';
import { TaskStrip } from './task-strip.ts';

/**
 * The Send icon. **`send-symbolic` and `arrow-up-symbolic` do not exist** — checked with
 * `Gtk.IconTheme.has_icon` and recorded in `scripts/probes/icon-names.mjs`. An up arrow rather than
 * the paper plane: inside a round button an envelope-and-arrow is not read as one glyph.
 */
const SEND_ICON = 'go-up-symbolic';
/** The Stop icon. A filled square, which is what stopping a running turn looks like. */
const STOP_ICON = 'process-stop-symbolic';
/** **`speaker-symbolic` does not exist**; `audio-speakers-symbolic` does, and is not a volume control. */
const READ_ALOUD_ICON = 'audio-speakers-symbolic';
const DICTATION_ICON = 'audio-input-microphone-symbolic';
/** Labels are functions, not constants: a lookup at module load would run before a translator registers. */
const dictationLabel = () => _('Speak');
const sendLabel = () => _('Send');
const stopLabel = () => _('Stop');
const readAloudLabel = () => _('Conversation');
const readAloudTooltip = () => _("Read the agent's answers aloud.");
const placeholder = () => _('Ask the agent…');
const commandsLabel = () => _('Agent commands');

/** Visible lines of the entry: the resting height and where it stops growing and starts scrolling. */
const ENTRY_MIN_LINES = 2;
const ENTRY_MAX_LINES = 7;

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
  /** A queued message was removed (its row's button). */
  readonly onQueueRemove?: (id: number) => void;
  /** The explicit clear of the whole queue. */
  readonly onQueueClear?: () => void;
  /** Called when Stop is pressed. Reachable only while a turn runs, so it needs no guard. */
  readonly onStop?: () => void;
  /** The stop control of the conversation view. */
  readonly onConversationStop?: () => void;
  /** A tap on the conversation view: the person is still there. */
  readonly onConversationTap?: () => void;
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
   * Reading aloud is wanted but this machine has no voice: the toggle is built **insensitive** and its
   * tooltip says why. A person who looks for the feature finds the reason instead of nothing.
   */
  readonly readAloudUnavailable?: string;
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
   * `ConfigRow.widget`, packed along the inside of the card next to Send.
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

  readonly #bar: ComposerBar;
  /** The read-aloud toggle, or `null` when the host offered no speech engine. */
  readonly #readAloud: Gtk.ToggleButton | null;
  /** The microphone button, or `null` when the host offered no recogniser. */
  readonly #dictation: Gtk.Button | null;
  #dictationView: DictationView | null = null;
  #dictationSync = 0;
  #mic: MicView | null = null;
  /** The entry row and the conversation's level view; one visible at a time (crossfade). */
  readonly #stack = new Gtk.Stack({
    transitionType: Gtk.StackTransitionType.CROSSFADE,
    transitionDuration: 150,
    hhomogeneous: true,
    vhomogeneous: false,
  });
  readonly #levelBar = new Gtk.LevelBar({
    minValue: 0,
    maxValue: 1,
    hexpand: true,
    valign: Gtk.Align.CENTER,
  });
  readonly #countdown = new Gtk.ProgressBar({ hexpand: true, visible: false, valign: Gtk.Align.CENTER });
  /**
   * The working bar: a full bar above the composer while the agent answers, with the turn's clock next
   * to it. Outside the stack, so the conversation page shows it too; the status line alone was too easy
   * to miss on a phone. Not `osd`: that style is 2 px on a transparent trough, which is the same
   * easy-to-miss again.
   *
   * **Still, not pulsed.** A pulsed `Gtk.ProgressBar` animates from a tick callback, so a turn kept the
   * window at 60 frames a second, and every frame walks the whole transcript: 60 % of a core with a
   * long conversation, for most of the time the app is in use (idle-load probe). The clock changes once
   * a second, which is one frame a second, and still says the agent is alive.
   */
  readonly #working = new Gtk.Box({ spacing: 8, visible: false });
  readonly #workingBar = new Gtk.ProgressBar({ hexpand: true, valign: Gtk.Align.CENTER, fraction: 1 });
  readonly #workingClock = new Gtk.Label({ cssClasses: ['numeric', 'dim-label', 'caption'] });
  #workingTick = 0;
  #workingSince = 0;
  /**
   * The agent's background jobs and subagents, right under the working bar (`task-strip.ts`). Its own
   * input, not part of `ComposerInput`: it outlives the turn, which is the case it is there for.
   */
  readonly #tasks = new TaskStrip();
  readonly #onConversationTap: (() => void) | undefined;
  #countdownTick = 0;
  readonly #levelLabel = new Gtk.Label({ xalign: 0, hexpand: true, ellipsize: 3, singleLineMode: true });
  readonly #onConversationStop: (() => void) | undefined;
  #level = 0;
  #levelDirty = false;
  #tick = 0;
  #conversationView: ConversationView | null = null;
  #conversationSync = 0;
  readonly #onSend: ((text: string) => void) | undefined;
  readonly #onStop: (() => void) | undefined;
  readonly #onQueueRemove: ((id: number) => void) | undefined;
  readonly #onQueueClear: (() => void) | undefined;
  /** The queued messages, above the entry; hidden when empty. */
  readonly #queueBox = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, visible: false });
  /** The short hint under the bar ("press Esc again"); hidden when empty. */
  readonly #hint = new Gtk.Label({ xalign: 0, visible: false, cssClasses: ['dim-label', 'caption'] });
  readonly #onReadAloud: ((on: boolean) => void) | undefined;
  /** True while `setReadAloud` moves the toggle, so the host is not told about its own change. */
  #syncingReadAloud = false;
  #input: ComposerInput;
  /** What the agent announced for this chat (`AgentSession.commands`); `[]` hides both surfaces. */
  #commands: readonly SlashCommand[] = [];
  /** The suggestions over the entry while `/name` is typed. */
  readonly #commandStrip = new CommandStrip((command) => this.#pick(command, 'strip'));
  /** Esc hid the strip; it stays hidden until the text changes. */
  #stripDismissed = false;
  /** The `/` button in the row under the entry, for whoever does not know to type the slash. */
  readonly #commandButton: Gtk.Button;

  constructor(options: ComposerOptions) {
    this.#input = options.input;
    this.#onSend = options.onSend;
    this.#onStop = options.onStop;
    this.#onQueueRemove = options.onQueueRemove;
    this.#onConversationStop = options.onConversationStop;
    this.#onConversationTap = options.onConversationTap;
    this.#onQueueClear = options.onQueueClear;
    this.#onReadAloud = options.onReadAloud;

    this.#bar = new ComposerBar();
    this.#bar.entry.setPlaceholder(placeholder());
    this.#bar.entry.setLines(ENTRY_MIN_LINES, ENTRY_MAX_LINES);
    // Enter sends, Shift/Ctrl+Enter breaks the line (the entry decides). It goes through the SAME
    // `#activate()` as the button, so there is one send path rather than two that can disagree.
    // A signal registered through `registerClass` is not in the generated signatures.
    (this.#bar.entry as GObject.Object).connect('submit' as never, () => this.#submit());
    this.#bar.actionButton.connect('clicked', () => this.#activate());

    // Read-aloud and push to talk are slot buttons, and only when there is something to use.
    this.#readAloud = this.#onReadAloud || options.readAloudUnavailable ? this.#buildReadAloud() : null;
    if (this.#readAloud && options.readAloudUnavailable)
      this.setReadAloudUnavailable(options.readAloudUnavailable);
    if (this.#readAloud) options.config.addStart(this.#readAloud);
    this.#dictation =
      options.onDictationPress && options.onDictationRelease
        ? this.#buildDictation(options.onDictationPress, options.onDictationRelease)
        : null;
    if (this.#dictation) options.config.addStart(this.#dictation);
    // **A slash as the label, not an icon**: it names the thing a person could type instead, and no
    // symbolic icon in the theme says "commands". Hidden until the agent has announced any.
    this.#commandButton = new Gtk.Button({
      label: '/',
      valign: Gtk.Align.CENTER,
      visible: false,
      tooltipText: commandsLabel(),
      cssClasses: ['flat', CSS.iconButton],
    });
    this.#commandButton.update_property([Gtk.AccessibleProperty.LABEL], [commandsLabel()]);
    this.#commandButton.connect('clicked', () =>
      openCommandMenu(this.#commandButton, this.#commands, (command) => this.#pick(command, 'menu')),
    );
    options.config.addStart(this.#commandButton);
    this.#bar.entry.textView.get_buffer().connect('changed', () => {
      this.#stripDismissed = false;
      this.#showSuggestions();
    });
    this.#bar.add_controller(this.#completionKeys());

    // The bar lifts off the window's edges by margins, bottom larger than top: below it there is only
    // the window edge, above it the transcript's own margin. The bottom bar is `flat` (`chat.blp`).
    this.#bar.set_margin_top(6);
    this.#bar.set_margin_bottom(2);
    this.#bar.set_margin_start(12);
    this.#bar.set_margin_end(12);

    // **The slim row under the bar.** Icon buttons on the left, the agent's menu buttons on the right
    // (`config-row.ts`); the row hides itself when it has neither.
    const settings = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      hexpand: true,
      marginStart: 12,
      marginEnd: 12,
      marginBottom: 8,
    });
    settings.append(options.config.widget);

    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    this.#queueBox.set_margin_start(16);
    this.#queueBox.set_margin_end(16);
    this.#hint.set_margin_start(16);
    this.#working.set_margin_start(16);
    this.#working.set_margin_end(16);
    this.#working.set_margin_top(4);
    this.#working.append(this.#workingBar);
    this.#working.append(this.#workingClock);
    column.append(this.#working);
    this.#tasks.widget.set_margin_start(16);
    this.#tasks.widget.set_margin_end(16);
    this.#tasks.widget.set_margin_top(4);
    column.append(this.#tasks.widget);
    column.append(this.#queueBox);
    this.#commandStrip.widget.set_margin_start(12);
    this.#commandStrip.widget.set_margin_end(12);
    this.#commandStrip.widget.set_margin_top(4);
    column.append(this.#commandStrip.widget);
    this.#stack.add_named(this.#bar, 'entry');
    this.#stack.add_named(this.#buildConversationPage(), 'conversation');
    this.#stack.visibleChildName = 'entry';
    column.append(this.#stack);
    column.append(this.#hint);
    column.append(settings);

    // **The same clamp maximum as the transcript, imported rather than written out**: the
    // conversation and the thing you type into it are one column.
    this.widget = new Adw.Clamp({
      child: column,
      maximumSize: CONTENT_MAX_WIDTH_PX,
      tighteningThreshold: CONTENT_MAX_WIDTH_PX,
    });

    this.#render();
  }

  /**
   * Show the queued messages above the entry, each with its own remove button, and one clear button.
   * Rebuilt rather than diffed: the queue is a handful of lines.
   */
  setQueue(items: readonly QueuedMessage[]): void {
    let child = this.#queueBox.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#queueBox.remove(child);
      child = next;
    }
    this.#queueBox.visible = items.length > 0;
    for (const item of items) {
      const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6 });
      const label = new Gtk.Label({
        label: item.text,
        xalign: 0,
        hexpand: true,
        ellipsize: 3,
        singleLineMode: true,
        cssClasses: ['dim-label'],
      });
      const remove = new Gtk.Button({
        iconName: 'window-close-symbolic',
        valign: Gtk.Align.CENTER,
        tooltipText: _('Remove this message from the queue'),
        cssClasses: ['flat', 'circular'],
      });
      remove.update_property([Gtk.AccessibleProperty.LABEL], [_('Remove this message from the queue')]);
      remove.connect('clicked', () => this.#onQueueRemove?.(item.id));
      row.append(new Gtk.Image({ iconName: 'document-send-symbolic', cssClasses: ['dim-label'] }));
      row.append(label);
      row.append(remove);
      this.#queueBox.append(row);
    }
    if (items.length > 1) {
      const clear = new Gtk.Button({
        label: _('Clear the queue'),
        halign: Gtk.Align.END,
        cssClasses: ['flat', 'caption'],
      });
      clear.connect('clicked', () => this.#onQueueClear?.());
      this.#queueBox.append(clear);
    }
  }

  /** The agent's commands for this chat changed (`AgentSessionEvents.onCommands`). */
  setCommands(commands: readonly SlashCommand[]): void {
    this.#commands = commands;
    this.#commandButton.visible = commands.length > 0;
    this.#showSuggestions();
  }

  /**
   * Esc while the strip shows: hide it and say so, so the host's Esc does nothing else this time.
   * `false` when there was no strip to hide.
   */
  dismissCommands(): boolean {
    if (!this.#commandStrip.visible) return false;
    this.#stripDismissed = true;
    this.#showSuggestions();
    return true;
  }

  #showSuggestions(): void {
    this.#commandStrip.show(this.#stripDismissed ? [] : commandSuggestions(this.#commands, this.#rawText()));
  }

  /**
   * Enter or Tab while the strip shows and the typed name is not a command of its own: take the first
   * suggestion, as a tap on it would (`completionFor`). **On the bar in the CAPTURE phase**, so it runs
   * before the entry's own Enter, which would send the half-typed `/comp`.
   */
  #completionKeys(): Gtk.EventControllerKey {
    const controller = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    controller.connect('key-pressed', (_controller, keyval, _code, state) => {
      const enter = keyval === Gdk.KEY_Return || keyval === Gdk.KEY_KP_Enter;
      if (!enter && keyval !== Gdk.KEY_Tab) return Gdk.EVENT_PROPAGATE;
      // Shift/Ctrl+Enter is a line break in the entry, never a completion.
      if (enter && (state & (Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.CONTROL_MASK)) !== 0)
        return Gdk.EVENT_PROPAGATE;
      if (!this.#commandStrip.visible) return Gdk.EVENT_PROPAGATE;
      const command = completionFor(this.#commands, this.#rawText());
      if (command === null) return Gdk.EVENT_PROPAGATE;
      this.#pick(command, 'strip');
      return Gdk.EVENT_STOP;
    });
    return controller;
  }

  /** The suggestion strip is showing, for the headless probe. */
  get commandSuggestionsVisible(): boolean {
    return this.#commandStrip.visible;
  }

  /**
   * A command was picked in the strip or the menu. `placeCommand` decides whether it replaces the
   * entry or keeps a draft, and whether it may be sent now. **Sent through `#submit`, the path Enter
   * takes**, so a command picked while a turn runs is queued like any message rather than pressing Stop.
   */
  #pick(command: SlashCommand, from: 'strip' | 'menu'): void {
    const view = composerView(this.#input);
    const canSend = view.action === 'stop' || view.buttonEnabled;
    const pick = placeCommand(command, this.#rawText(), from, canSend);
    this.#bar.entry.setText(pick.text);
    if (pick.sends) {
      this.#submit();
      return;
    }
    const buffer = this.#bar.entry.textView.get_buffer();
    buffer.place_cursor(buffer.get_end_iter());
    this.#bar.entry.grabFocus();
  }

  /** The entry's text as typed, untrimmed: a trailing space is what ends a command name. */
  #rawText(): string {
    return this.#bar.entry.getText();
  }

  /** A short line under the bar; `''` hides it. */
  setHint(text: string): void {
    this.#hint.label = text;
    this.#hint.visible = text !== '';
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
   * `reason` makes the toggle insensitive with that explanation in its tooltip; `null` gives the
   * toggle back its normal tooltip. A toggle that is on is switched off first, silently.
   */
  setReadAloudUnavailable(reason: string | null): void {
    const toggle = this.#readAloud;
    if (!toggle) return;
    if (reason !== null) this.setReadAloud(false);
    toggle.sensitive = reason === null;
    toggle.tooltipText = reason === null ? readAloudTooltip() : voiceUnavailableTooltip(reason);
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

  /** The mode of the microphone button: icon, accessible label and colour class (next idle). */
  setMic(view: MicView): void {
    this.#mic = view;
    if (this.#dictation && this.#dictationSync === 0) {
      this.#dictationSync = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        this.#dictationSync = 0;
        this.#applyDictation();
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  #buildConversationPage(): Gtk.Widget {
    const stop = new Gtk.Button({
      iconName: 'process-stop-symbolic',
      valign: Gtk.Align.CENTER,
      tooltipText: _('End the conversation'),
      cssClasses: ['circular', 'destructive-action'],
    });
    stop.update_property([Gtk.AccessibleProperty.LABEL], [_('End the conversation')]);
    stop.connect('clicked', () => this.#onConversationStop?.());
    const text = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4, hexpand: true });
    text.append(this.#levelLabel);
    text.append(this.#levelBar);
    text.append(this.#countdown);
    const row = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 12,
      cssClasses: [CSS.conversationView, 'card'],
    });
    row.append(text);
    row.append(stop);
    // A tap anywhere on the view cancels the ending warning (the stop button keeps its own meaning).
    const tap = new Gtk.GestureClick();
    tap.connect('released', () => this.#onConversationTap?.());
    row.add_controller(tap);
    return row;
  }

  /** The RMS of the latest chunk; drawn on the next frame, not per chunk. */
  setLevel(level: number): void {
    this.#level = Math.max(0, Math.min(1, level * 4));
    this.#levelDirty = true;
  }

  /**
   * Swap the entry row for the conversation view, or back. **Deferred to idle**: it is driven by the
   * mic gesture's state changes, which must not touch the widget tree inside the event (#144). Back
   * to the entry, the focus returns to it.
   */
  setConversation(view: ConversationView | null): void {
    this.#conversationView = view;
    if (this.#conversationSync !== 0) return;
    this.#conversationSync = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this.#conversationSync = 0;
      this.#applyConversation();
      return GLib.SOURCE_REMOVE;
    });
  }

  #applyConversation(): void {
    const view = this.#conversationView;
    if (view) {
      this.#levelLabel.label = view.status;
      this.#levelBar.visible = view.showLevel;
      if (!view.showLevel) this.#levelBar.value = 0;
      this.#applyCountdown(view.endsIn);
      if (this.#stack.visibleChildName !== 'conversation') {
        this.#stack.visibleChildName = 'conversation';
        this.#tick = this.#stack.add_tick_callback(() => {
          if (this.#levelDirty && this.#levelBar.visible) {
            this.#levelBar.value = this.#level;
            this.#levelDirty = false;
          }
          return GLib.SOURCE_CONTINUE;
        });
      }
      return;
    }
    if (this.#stack.visibleChildName === 'conversation') {
      this.#stack.visibleChildName = 'entry';
      if (this.#tick) this.#stack.remove_tick_callback(this.#tick);
      this.#tick = 0;
      this.#bar.entry.grabFocus();
    }
  }

  /**
   * The draining bar of the last seconds. With animations off it stays full and static: the label
   * already says it, and a bar that moves only for some people would be the only signal.
   */
  #applyCountdown(endsIn: number | undefined): void {
    if (this.#countdownTick) {
      this.#countdown.remove_tick_callback(this.#countdownTick);
      this.#countdownTick = 0;
    }
    if (endsIn === undefined) {
      this.#countdown.visible = false;
      return;
    }
    this.#countdown.visible = true;
    this.#countdown.fraction = 1;
    const animate = Gtk.Settings.get_default()?.gtkEnableAnimations !== false;
    if (!animate) return;
    const start = GLib.get_monotonic_time();
    this.#countdownTick = this.#countdown.add_tick_callback(() => {
      const left = Math.max(0, endsIn - (GLib.get_monotonic_time() - start) / 1e6);
      this.#countdown.fraction = endsIn > 0 ? left / endsIn : 0;
      return GLib.SOURCE_CONTINUE;
    });
  }

  /** The countdown bar is showing, for the headless probe. */
  get countdownVisible(): boolean {
    return this.#countdown.visible;
  }

  /** Which page is showing, for the headless probe. */
  get visiblePage(): string {
    return this.#stack.visibleChildName ?? '';
  }

  #applyDictation(): void {
    const view = this.#dictationView;
    if (!this.#dictation) return;
    if (view) {
      this.#dictation.sensitive = view.buttonEnabled;
      this.#dictation.tooltipText = view.tooltip;
    }
    this.#dictation.remove_css_class('destructive-action');
    const mic = this.#mic;
    for (const name of [CSS.micConversation, CSS.micSpeaking, CSS.micBusy])
      this.#dictation.remove_css_class(name);
    if (mic) {
      this.#dictation.iconName = mic.icon;
      this.#dictation.update_property([Gtk.AccessibleProperty.LABEL], [mic.label]);
      if (mic.mode === 'hold') this.#dictation.add_css_class('destructive-action');
      if (mic.mode === 'conversation') this.#dictation.add_css_class(CSS.micConversation);
      if (mic.mode === 'speaking') this.#dictation.add_css_class(CSS.micSpeaking);
      if (mic.mode === 'busy') this.#dictation.add_css_class(CSS.micBusy);
    } else if (view?.recording) {
      this.#dictation.add_css_class('destructive-action');
    }
  }

  /**
   * Put dictated text into the entry at the cursor, for review. **Never sends.** The spacing is
   * core's `dictationInsertion`, so words do not run together or double a space.
   */
  insertAtCursor(text: string): void {
    const view = this.#bar.entry.textView;
    const buffer = view.get_buffer();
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
    this.#bar.entry.grabFocus();
  }

  /**
   * Press and hold, not click: a capture-phase gesture on the button, so the button's own `clicked`
   * (which fires on release) is not the trigger. Keyboard activation does nothing here — the hold
   * key (chat.ts) is the keyboard path.
   */
  #buildDictation(onPress: () => void, onRelease: () => void): Gtk.Button {
    const button = new Gtk.Button({
      iconName: DICTATION_ICON,
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat', CSS.iconButton],
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [dictationLabel()]);
    const gesture = new Gtk.GestureClick({ button: 1, propagationPhase: Gtk.PropagationPhase.CAPTURE });
    // **Pressed feedback is a CSS class and nothing else**: this runs inside the gesture's own
    // dispatch, where a sensitivity change or a widget swap crashes (#144). The class is on the same
    // frame as the press, so the button answers before the tap-or-hold decision is made.
    gesture.connect('pressed', () => {
      button.add_css_class(CSS.micPressed);
      onPress();
    });
    gesture.connect('released', () => {
      button.remove_css_class(CSS.micPressed);
      onRelease();
    });
    gesture.connect('cancel', () => {
      button.remove_css_class(CSS.micPressed);
      onRelease();
    });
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
      valign: Gtk.Align.CENTER,
      tooltipText: readAloudTooltip(),
      cssClasses: ['flat', CSS.iconButton],
    });
    toggle.update_property([Gtk.AccessibleProperty.LABEL], [readAloudLabel()]);
    toggle.connect('toggled', () => {
      if (this.#syncingReadAloud) return;
      this.#onReadAloud?.(toggle.active);
    });
    return toggle;
  }

  /**
   * Press the composer's own button, the way a pointer press does.
   *
   * **`emit('clicked')` and not the callback**: calling `onStop` directly would be a second way to
   * press Stop, and the two would drift the moment the handler grew a step. **A no-op when the button
   * is not Stop**: the turn may have settled since the hook fired, and clicking Send would send a prompt.
   */
  stop(): void {
    if (composerView(this.#input).action !== 'stop') return;
    this.#bar.actionButton.emit('clicked');
  }

  /** Empty the entry. The *caller* decides whether to — see `keepsDraft`. */
  clearDraft(): void {
    this.#bar.entry.clear();
  }

  /** The entry's text, trimmed. Trimmed here so "did I type anything" has exactly one answer. */
  text(): string {
    return this.#bar.entry.getText().trim();
  }

  /**
   * The one send path, reached from the button and from Enter.
   *
   * It asks `composerView` again rather than trusting the last render: a key press can arrive
   * between a cancel going out and the next frame, and a control acting on a stale view is the
   * control this window forbids.
   */
  /**
   * Enter in the entry. **While a turn runs, Enter queues** (the button is Stop then, and Enter must
   * not press it): the text goes to the host, whose queue sends it when the turn ends.
   */
  #submit(): void {
    const view = composerView(this.#input);
    if (view.action === 'stop') {
      if (this.text() !== '') this.#onSend?.(this.text());
      return;
    }
    this.#activate();
  }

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

    // `ChatActionButton` keeps icon, tooltip and accessible label in step. The label is never blank:
    // `view.reason` is `''` exactly when the button works, so it is the action's own name plus the
    // reason when there is one. `suggested` is off for Stop; it is styled destructive instead.
    const button = this.#bar.actionButton;
    button.setAction({
      iconName: isStop ? STOP_ICON : SEND_ICON,
      label: view.reason ? `${name} — ${view.reason}` : name,
      sensitive: view.buttonEnabled,
      suggested: !isStop,
    });
    button.remove_css_class('destructive-action');
    if (isStop) button.add_css_class('destructive-action');

    // Editable, not insensitive: a read-only entry keeps its text and its colours.
    this.#bar.entry.textView.editable = view.entryEditable;
    this.#bar.entry.tooltipText = view.reason;

    // **On screen, not only on hover.** The reason wins over the status; a reason the page above
    // already states (`reasonOnPage`) stays in the tooltip and the accessible name only.
    this.#bar.setStatus((view.reasonOnPage ? '' : view.reason) || this.#dictationView?.status || view.status);
    this.#applyWorking(this.#input.state === 'thinking');
  }

  #applyWorking(working: boolean): void {
    if (this.#working.visible === working) return;
    this.#working.visible = working;
    if (this.#workingTick) GLib.source_remove(this.#workingTick);
    this.#workingTick = 0;
    if (!working) return;
    this.#workingSince = GLib.get_monotonic_time();
    this.#showWorkingClock();
    this.#workingTick = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
      this.#showWorkingClock();
      return GLib.SOURCE_CONTINUE;
    });
  }

  #showWorkingClock(): void {
    this.#workingClock.label = workingElapsed((GLib.get_monotonic_time() - this.#workingSince) / 1000);
  }

  /** The agent's running tasks changed (`AgentSessionEvents.onTasks`). */
  setTasks(view: AgentTasksView): void {
    this.#tasks.setView(view);
  }

  /** The task strip is showing, for the headless probe. */
  get tasksVisible(): boolean {
    return this.#tasks.widget.visible;
  }

  /** The working bar is showing, for the headless probe. */
  get workingVisible(): boolean {
    return this.#working.visible;
  }
}
