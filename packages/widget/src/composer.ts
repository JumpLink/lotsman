/**
 * The composer: the message entry and the buttons under the conversation.
 *
 * **It is a bottom bar, not a child of the transcript.** A bottom bar does not move when the
 * transcript scrolls, so the text being written stays where it was written. It is also one of the
 * three things `createNavShell` cannot host, which is the measured reason the shell is hand-built
 * (`window.ts`'s header).
 *
 * **The field, the action button and the rounded bar are one widget** (`message-bar.ts`): Priel's
 * `ComposerBar`, or gjsify's where libpriel is missing. This file only decides what they show.
 *
 * **One button at the end of the bar, and what it is follows the entry** (owner spec 2026-12-09,
 * Telegram's as the model). Text in the entry: Send, and nothing else. No text: the voice button,
 * in the same place, same widget, its icon crossfading. While a turn runs it is Stop, as before.
 *
 * **The voice button: a tap switches, and only push to talk is held** (owner report 2026-12-10).
 * Microphone: a hold records and transcribes on release. A tap switches to the hands-free
 * conversation and that starts it; the conversation view then takes the entry's place, with the
 * headset button where the microphone was, and a tap on it ends the conversation. What each press
 * means is core's `VoiceButton`; this file reports the pointer to it and draws its face. Nothing
 * is remembered across runs: the button always comes up as the microphone, and the app never
 * listens because it did yesterday.
 *
 * **Nothing waits before recording starts.** The bar reports the press the moment it happens and
 * `onDictationPress` runs in that same call; whether it was a tap is read off the measured time at
 * release, and a tap throws the short recording away (`onDictationCancel`). **But a press looks
 * like a recording only once it is a hold**: the host's views stay at rest until the press has
 * outlasted a tap (`PushToTalkState.held`), so a tap shows the switch and nothing in between.
 *
 * **Everything rarely used is behind one quiet button before the entry** (`ConfigRow.options`): read
 * aloud and the agent's commands are rows of its sheet, above the model and the permissions. No
 * icon sits in a row of its own, and the entry gets the width.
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
import Gtk from '@girs/gtk-4.0';
import type {
  AgentTasksView,
  ConversationView,
  HandsFreeView,
  MicView,
  QueuedMessage,
  SlashCommand,
} from '@lotsman/core';

import {
  _,
  commandSuggestions,
  completionFor,
  composerView,
  dictationInsertion,
  fmt,
  placeCommand,
  VoiceButton,
  voiceUnavailableTooltip,
  workingElapsed,
  type ComposerInput,
  type DictationView,
} from '@lotsman/core';
import { CommandStrip, openCommandMenu } from './command-menu.ts';

import { CSS } from './css.ts';
import { navRow, switchRow, type ConfigRow } from './config-row.ts';
import { CONTENT_MAX_WIDTH_PX } from './constants.ts';
import { createMessageBar, type BarAction, type MessageBar } from './message-bar.ts';
import type { ScrollAreaFactory } from './scroll-area.ts';
import { TaskStrip } from './task-strip.ts';

/**
 * The Send icon. **`send-symbolic` and `arrow-up-symbolic` do not exist** — checked with
 * `Gtk.IconTheme.has_icon` and recorded in `scripts/probes/icon-names.mjs`. An up arrow rather than
 * the paper plane: inside a round button an envelope-and-arrow is not read as one glyph.
 */
const SEND_ICON = 'go-up-symbolic';
/** The Stop icon. A filled square, which is what stopping a running turn looks like. */
const STOP_ICON = 'process-stop-symbolic';
const DICTATION_ICON = 'audio-input-microphone-symbolic';
/** A headset: talking and listening, both ways. Verified with `Gtk.IconTheme.has_icon`. */
const HANDS_FREE_ICON = 'audio-headset-symbolic';
/** Labels are functions, not constants: a lookup at module load would run before a translator registers. */
const sendLabel = () => _('Send');
const stopLabel = () => _('Stop');
const readAloudLabel = () => _('Read answers aloud');
const commandsLabel = () => _('Agent commands');
const placeholder = () => _('Ask the agent…');
const pushToTalkLabel = () => _('Push to talk: hold to speak.');
const pushToTalkSwitchLabel = () => _('Hold to speak. Tap for a hands-free conversation.');
const handsFreeLabel = () => _('Hands-free conversation');
const autoSendLabel = () => _('Send dictation automatically');
const editQueuedLabel = () => _('Edit this message');
const handsFreeStartLabel = () => _('Tap for a hands-free conversation.');
const handsFreeEndLabel = () => _('Hands-free conversation is on. Tap to end it.');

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
  /** A queued message was tapped: take it out of the queue and into the entry, to be corrected. */
  readonly onQueueEdit?: (id: number) => void;
  /** The explicit clear of the whole queue. */
  readonly onQueueClear?: () => void;
  /** Whether a dictation is sent by itself (ADR 0010, point 9). Absent: no switch for it. */
  readonly dictationAutoSend?: boolean;
  /** The person flipped "Send dictation automatically". */
  readonly onDictationAutoSend?: (on: boolean) => void;
  /** Called when Stop is pressed. Reachable only while a turn runs, so it needs no guard. */
  readonly onStop?: () => void;
  /** The stop control of the conversation view. */
  readonly onConversationStop?: () => void;
  /** A tap on the conversation view: the person is still there. */
  readonly onConversationTap?: () => void;
  /**
   * Called when a person flips "Read answers aloud" in the options sheet.
   *
   * **Absent means the row is not built at all**, and that is the whole gate: `readAloudOffered`
   * says whether the host gave a speech engine and whether the `voice` policy allows one, and a
   * control for a feature that cannot run is worse than no control.
   */
  readonly onReadAloud?: (on: boolean) => void;
  /**
   * Reading aloud is wanted but this machine has no voice: the row is built **insensitive** and its
   * subtitle says why. A person who looks for the feature finds the reason instead of nothing.
   */
  readonly readAloudUnavailable?: string;
  /**
   * Push to talk: the voice button went down / came up after a hold. **Absent means no push to
   * talk**, the same gate as `onReadAloud`. What a press means (record, or install the model) is the
   * host's, from `DictationView.installs`; the composer only reports the pointer.
   */
  readonly onDictationPress?: () => void;
  readonly onDictationRelease?: () => void;
  /**
   * The press turned out to be a tap, or was taken away: throw away the recording `onDictationPress`
   * started, silently (`PushToTalk.cancel()`). Absent, such a press ends like a hold.
   */
  readonly onDictationCancel?: () => void;
  /**
   * Hands-free: start the conversation, or end the one that runs (a tap on the voice button, the
   * switch in the options sheet). **Absent means no hands-free.** Whether one runs is read from
   * `setHandsFree`, so the host's state is the only one there is.
   */
  readonly onHandsFreeToggle?: () => void;
  /**
   * The render inputs, read once. See `core/composer-state.ts`: every one of them is somebody else's
   * answer (the turn machine, the agent's life, which session is open), which is what makes the composer
   * a renderer rather than a second opinion.
   */
  readonly input: ComposerInput;
  /**
   * The agent's settings. The composer places its two widgets — `options` in the bar, `widget` under
   * it — and adds its own rows to the sheet; what the agent's rows say stays `ConfigRow`'s, on the
   * agent's answer, on its own clock (`window.ts`'s field comment).
   */
  readonly config: ConfigRow;
  /** The host's touch scroller for the task strip's open list (`scroll-area.ts`). */
  readonly scrollArea?: ScrollAreaFactory;
}

export class Composer {
  /** Pack this into the `Adw.ToolbarView` as its bottom bar. */
  readonly widget: Gtk.Widget;

  readonly #bar: MessageBar;
  /** `options.config`, kept to tell it a sheet row's visibility changed (`setCommands`). */
  readonly #config: ConfigRow;
  /** What a press, a release and an activation of the voice button mean (core). */
  readonly #voice: VoiceButton;
  #dictationView: DictationView | null = null;
  #mic: MicView | null = null;
  #handsFreeView: HandsFreeView | null = null;
  /** The sheet's "Hands-free conversation" row while the sheet has built one, to keep it in step. */
  #handsFreeRow: Adw.SwitchRow | null = null;
  /**
   * Inside the bar's press/release/cancel dispatch. A render then is put off to the next idle: it
   * swaps the icon and the sensitivity of the very button whose gesture is dispatching, and GTK frees
   * the gesture's sequence when its widget goes insensitive (#144, segfault on the 6T 2026-12-05).
   */
  #inGesture = false;
  #gestureIdle = 0;
  #renderSync = 0;
  #action: BarAction | null = null;
  /** Read aloud as the sheet's row shows it. */
  readonly #readAloudOffered: boolean;
  #readAloudOn = false;
  #readAloudReason: string | null = null;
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
  readonly #tasks: TaskStrip;
  readonly #onConversationTap: (() => void) | undefined;
  #countdownTick = 0;
  readonly #levelLabel = new Gtk.Label({ xalign: 0, hexpand: true, ellipsize: 3, singleLineMode: true });
  readonly #onConversationStop: (() => void) | undefined;
  /** The headset button of the conversation view, for the headless probe. */
  #conversationButton: Gtk.Button | null = null;
  #level = 0;
  #levelDirty = false;
  #tick = 0;
  #conversationView: ConversationView | null = null;
  #conversationSync = 0;
  readonly #onSend: ((text: string) => void) | undefined;
  readonly #onStop: (() => void) | undefined;
  readonly #onQueueRemove: ((id: number) => void) | undefined;
  readonly #onQueueClear: (() => void) | undefined;
  readonly #onQueueEdit: ((id: number) => void) | undefined;
  #dictationAutoSend: boolean;
  /** The countdown labels of held messages, by the monotonic time (ms) their grace ends. */
  #countdowns: { label: Gtk.Label; until: number }[] = [];
  #graceTick = 0;
  /** A dictation without its words yet is in the queue. */
  #pendingQueued = false;
  /** The queued messages, above the entry; hidden when empty. */
  readonly #queueBox = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, visible: false });
  /** The short hint under the bar ("press Esc again"); hidden when empty. */
  readonly #hint = new Gtk.Label({ xalign: 0, visible: false, cssClasses: ['dim-label', 'caption'] });
  readonly #onReadAloud: ((on: boolean) => void) | undefined;
  #input: ComposerInput;
  /** What the agent announced for this chat (`AgentSession.commands`); `[]` hides both surfaces. */
  #commands: readonly SlashCommand[] = [];
  /** The suggestions over the entry while `/name` is typed. */
  readonly #commandStrip = new CommandStrip((command) => this.#pick(command, 'strip'));
  /** Esc hid the strip; it stays hidden until the text changes. */
  #stripDismissed = false;

  constructor(options: ComposerOptions) {
    this.#input = options.input;
    this.#onSend = options.onSend;
    this.#onStop = options.onStop;
    this.#onQueueRemove = options.onQueueRemove;
    this.#onConversationStop = options.onConversationStop;
    this.#onConversationTap = options.onConversationTap;
    this.#onQueueClear = options.onQueueClear;
    this.#onQueueEdit = options.onQueueEdit;
    this.#dictationAutoSend = options.dictationAutoSend !== false;
    this.#onReadAloud = options.onReadAloud;
    this.#tasks = new TaskStrip(options.scrollArea);
    this.#config = options.config;

    const { onDictationPress, onDictationRelease, onDictationCancel, onHandsFreeToggle } = options;
    this.#voice = new VoiceButton({
      ...(onDictationPress && onDictationRelease
        ? {
            talk: {
              press: onDictationPress,
              release: onDictationRelease,
              ...(onDictationCancel ? { cancel: onDictationCancel } : {}),
            },
          }
        : {}),
      ...(onHandsFreeToggle
        ? {
            conversation: {
              active: () => this.#handsFreeView?.active === true,
              toggle: onHandsFreeToggle,
            },
          }
        : {}),
    });
    this.#readAloudOffered = this.#onReadAloud !== undefined || options.readAloudUnavailable !== undefined;
    this.#readAloudReason = options.readAloudUnavailable ?? null;

    this.#bar = createMessageBar();
    this.#bar.setHint(placeholder());
    // Enter sends, Shift/Ctrl+Enter breaks the line (the entry decides). It goes through the SAME
    // `#activate()` as the button, so there is one send path rather than two that can disagree.
    this.#bar.onSubmit(() => this.#submit());
    this.#bar.onAction(() => this.#actionActivated());
    this.#bar.onActionPress(() => this.#gesture(() => this.#voice.pressed()));
    this.#bar.onActionRelease((heldMs) =>
      this.#gesture(() => {
        this.#voice.released(heldMs);
        this.#render();
      }),
    );
    this.#bar.onActionCancel(() =>
      this.#gesture(() => {
        this.#voice.cancelled();
        this.#render();
      }),
    );

    // The one button before the entry, and what the composer adds to its sheet.
    this.#bar.addStart(this.#config.options);
    this.#config.addSheetRow({
      visible: () => this.#readAloudOffered,
      build: () => {
        const reason = this.#readAloudReason;
        return switchRow(
          readAloudLabel(),
          reason === null ? null : voiceUnavailableTooltip(reason),
          this.#readAloudOn,
          reason === null,
          (on) => {
            this.#readAloudOn = on;
            this.#onReadAloud?.(on);
          },
        );
      },
    });
    const { onDictationAutoSend } = options;
    this.#config.addSheetRow({
      visible: () => onDictationAutoSend !== undefined && options.onDictationPress !== undefined,
      build: () =>
        switchRow(autoSendLabel(), null, this.#dictationAutoSend, true, (on) => {
          this.#dictationAutoSend = on;
          onDictationAutoSend?.(on);
        }),
    });
    // What a tap on the voice button does, as a switch: the same conversation, found by reading
    // the sheet instead of by trying the button. On is "a conversation runs", never a stored choice.
    this.#config.addSheetRow({
      visible: () => onHandsFreeToggle !== undefined,
      build: () => {
        const row = switchRow(handsFreeLabel(), null, this.#handsFreeView?.active === true, true, (on) =>
          this.#voice.setConversation(on),
        );
        this.#handsFreeRow = row;
        // The sheet builds a new row each time it opens; a closed one is not kept in step.
        row.connect('unrealize', () => {
          if (this.#handsFreeRow === row) this.#handsFreeRow = null;
        });
        return row;
      },
    });
    // Typing `/` does the same; the row is for whoever does not know to. Hidden until the agent has
    // announced any command.
    this.#config.addSheetRow({
      visible: () => this.#commands.length > 0,
      build: (close) =>
        navRow(commandsLabel(), null, () => {
          close();
          this.openCommands();
        }),
    });
    this.#bar.buffer.connect('changed', () => {
      this.#stripDismissed = false;
      this.#showSuggestions();
      this.#render();
    });
    this.#bar.widget.add_controller(this.#completionKeys());

    // The bar lifts off the window's edges by margins, bottom larger than top: below it there is only
    // the window edge, above it the transcript's own margin. The bottom bar is `flat` (`chat.blp`).
    this.#bar.widget.set_margin_top(6);
    this.#bar.widget.set_margin_bottom(8);
    this.#bar.widget.set_margin_start(10);
    this.#bar.widget.set_margin_end(10);
    this.#bar.widget.add_css_class(CSS.composerBar);

    // **Under the bar: nothing on a phone, the model and the mode on a wide window** (`config-row.ts`).
    const settings = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      hexpand: true,
      marginStart: 12,
      marginEnd: 12,
      marginBottom: 4,
    });
    settings.append(this.#config.widget);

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
    this.#stack.add_named(this.#bar.widget, 'entry');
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
  setQueue(items: readonly QueuedMessage[], graceEnds: ReadonlyMap<number, number> = new Map()): void {
    let child = this.#queueBox.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#queueBox.remove(child);
      child = next;
    }
    this.#countdowns = [];
    this.#queueBox.visible = items.length > 0;
    for (const item of items) {
      const row = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6 });
      const removeLabel = item.pending
        ? _('Discard this dictation')
        : _('Remove this message from the queue');
      const remove = new Gtk.Button({
        iconName: 'window-close-symbolic',
        valign: Gtk.Align.CENTER,
        tooltipText: removeLabel,
        cssClasses: ['flat', 'circular'],
      });
      remove.update_property([Gtk.AccessibleProperty.LABEL], [removeLabel]);
      remove.connect('clicked', () => this.#onQueueRemove?.(item.id));
      if (item.pending) {
        // The dictation has its place in the line before it has its words.
        row.append(new Gtk.Spinner({ spinning: true, valign: Gtk.Align.CENTER }));
        row.append(
          new Gtk.Label({ label: _('Transcribing…'), xalign: 0, hexpand: true, cssClasses: ['dim-label'] }),
        );
      } else {
        row.append(new Gtk.Image({ iconName: 'document-send-symbolic', cssClasses: ['dim-label'] }));
        const label = new Gtk.Label({
          label: item.text,
          xalign: 0,
          hexpand: true,
          ellipsize: 3,
          singleLineMode: true,
          cssClasses: item.held ? [] : ['dim-label'],
        });
        // The whole text is the handle: a tap takes the message into the entry to be corrected.
        const edit = new Gtk.Button({
          child: label,
          hexpand: true,
          tooltipText: editQueuedLabel(),
          cssClasses: ['flat', CSS.queuedMessage],
        });
        edit.update_property([Gtk.AccessibleProperty.LABEL], [`${editQueuedLabel()}: ${item.text}`]);
        edit.connect('clicked', () => this.#onQueueEdit?.(item.id));
        row.append(this.#onQueueEdit ? edit : label);
        const until = graceEnds.get(item.id);
        if (item.held && until !== undefined) {
          const countdown = new Gtk.Label({ cssClasses: ['dim-label', 'caption', 'numeric'] });
          this.#countdowns.push({ label: countdown, until });
          row.append(countdown);
        }
      }
      row.append(remove);
      this.#queueBox.append(row);
    }
    this.#tickCountdowns();
    const pending = items.some((item) => item.pending === true);
    if (pending !== this.#pendingQueued) {
      this.#pendingQueued = pending;
      this.#render();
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
    this.#config.refresh();
    this.#showSuggestions();
  }

  /** The whole command list, as the sheet's row opens it. A no-op while the agent has announced none. */
  openCommands(): void {
    if (this.#commands.length === 0) return;
    openCommandMenu(this.#config.options, this.#commands, (command) => this.#pick(command, 'menu'));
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
    this.#bar.setText(pick.text);
    if (pick.sends) {
      this.#submit();
      return;
    }
    const buffer = this.#bar.buffer;
    buffer.place_cursor(buffer.get_end_iter());
    this.#bar.grabFocus();
  }

  /** "Sends in 3 s" on every held message, kept current while there is one. */
  #tickCountdowns(): void {
    const now = GLib.get_monotonic_time() / 1000;
    for (const { label, until } of this.#countdowns) {
      const seconds = Math.max(1, Math.ceil((until - now) / 1000));
      label.label = fmt(_('Sends in {seconds} s'), { seconds: String(seconds) });
    }
    if (this.#countdowns.length === 0) {
      if (this.#graceTick) GLib.source_remove(this.#graceTick);
      this.#graceTick = 0;
    } else if (this.#graceTick === 0) {
      this.#graceTick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
        this.#graceTick = 0;
        this.#tickCountdowns();
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  /** The entry's text as typed, untrimmed: a trailing space is what ends a command name. */
  #rawText(): string {
    return this.#bar.getText();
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

  /** Whether reading aloud is on. `false` when it is not offered. */
  get readAloudOn(): boolean {
    return this.#readAloudOffered && this.#readAloudOn;
  }

  /** What the sheet's row shows; the host is not told, so one that mirrors it has no loop. */
  setReadAloud(on: boolean): void {
    this.#readAloudOn = on;
  }

  /**
   * `reason` makes the row insensitive with that explanation under it; `null` gives it back. A row
   * that is on is switched off first, silently.
   */
  setReadAloudUnavailable(reason: string | null): void {
    if (!this.#readAloudOffered) return;
    if (reason !== null) this.#readAloudOn = false;
    this.#readAloudReason = reason;
  }

  /** Push to talk's state, from `dictationView`: whether the button answers, and the status line. */
  setDictation(view: DictationView): void {
    this.#dictationView = view;
    this.#render();
  }

  /** Push to talk's mode: the icon, the accessible label, and red while it records. */
  setMic(view: MicView): void {
    this.#mic = view;
    this.#render();
  }

  /**
   * Hands-free's tooltip and status, from `handsFreeView`. The button only ever shows the views the
   * conversation page does not cover — `null`, `error`, `ended` — because that page replaces the
   * whole bar while a conversation runs (`#applyConversation`).
   */
  setHandsFree(view: HandsFreeView | null): void {
    this.#handsFreeView = view;
    // The sheet's row follows a conversation that ended by itself (silence, Esc, the button). Its
    // own handler asks `VoiceButton.setConversation`, which does nothing when the state is this one.
    const active = view?.active === true;
    if (this.#handsFreeRow && this.#handsFreeRow.active !== active) this.#handsFreeRow.active = active;
    this.#render();
  }

  /** The sheet's hands-free row as built last, for the headless probe; `null` before the sheet opened. */
  get handsFreeRow(): Adw.SwitchRow | null {
    return this.#handsFreeRow;
  }

  #buildConversationPage(): Gtk.Widget {
    // The voice button in its other state, where the microphone was: the headset in the accent
    // colour says a conversation is on, and a tap (of any length, it is a plain button) ends it.
    const stop = new Gtk.Button({
      iconName: HANDS_FREE_ICON,
      valign: Gtk.Align.CENTER,
      tooltipText: handsFreeEndLabel(),
      cssClasses: ['circular', 'suggested-action'],
    });
    stop.update_property([Gtk.AccessibleProperty.LABEL], [handsFreeEndLabel()]);
    stop.connect('clicked', () => this.#onConversationStop?.());
    this.#conversationButton = stop;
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
      this.#bar.grabFocus();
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

  /**
   * Put dictated text into the entry at the cursor, for review. **Never sends.** The spacing is
   * core's `dictationInsertion`, so words do not run together or double a space.
   */
  insertAtCursor(text: string): void {
    const buffer = this.#bar.buffer;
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
    this.#bar.grabFocus();
  }

  /**
   * The voice button, or `null` when the button is Send or Stop: there is text, a turn runs, nothing
   * could be sent anyway, or the host offered no voice. A press under way keeps it whatever changes.
   */
  #voiceAction(view: ReturnType<typeof composerView>): BarAction | null {
    const face = this.#voice.face;
    if (face === null) return null;
    const pressing = this.#voice.pressing;
    if (!pressing) {
      if (view.action === 'stop' || !view.buttonEnabled || !view.entryEditable) return null;
      if (this.text() !== '') return null;
    }
    if (face === 'conversation') {
      // Seen only until the conversation view has taken the entry's place (the next idle), on a
      // host without push to talk, and after a conversation that failed.
      const active = this.#handsFreeView?.active === true;
      return {
        iconName: HANDS_FREE_ICON,
        label: active ? handsFreeEndLabel() : handsFreeStartLabel(),
        sensitive: true,
        destructive: false,
        hold: this.#voice.holds,
      };
    }
    const mic = this.#mic;
    const dictation = this.#dictationView;
    const idle = this.#voice.switches ? pushToTalkSwitchLabel() : pushToTalkLabel();
    // The reason it cannot record, or what a press would download, outranks the standing explanation.
    const special = dictation && (!dictation.buttonEnabled || dictation.installs) ? dictation.tooltip : '';
    return {
      iconName: mic?.icon ?? DICTATION_ICON,
      label: mic && mic.mode !== 'idle' ? mic.label : special || idle,
      // A press under way owns the button: greying it out takes the press away (GTK cancels it), and
      // the host does exactly that while a speech model loads, so a tap never switched the mode.
      sensitive: pressing || (dictation?.buttonEnabled ?? true),
      destructive: mic?.mode === 'hold' || dictation?.recording === true,
      hold: true,
    };
  }

  /**
   * Run a handler of the bar's press dispatch; whatever it renders waits for idle (`#inGesture`).
   * **The flag outlives the handler, until the main loop is idle**: a host that answers from a
   * promise continuation is called when the handler returns, which is still inside GTK's dispatch
   * (measured 2026-12-09: the button repainted there, the press was cancelled, two GLib criticals).
   */
  #gesture(run: () => void): void {
    this.#inGesture = true;
    try {
      run();
    } finally {
      if (this.#gestureIdle === 0) {
        this.#gestureIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          this.#gestureIdle = 0;
          this.#inGesture = false;
          return GLib.SOURCE_REMOVE;
        });
      }
    }
  }

  /**
   * The button was activated without a press: the keyboard on the voice button, or a tap on Send,
   * Stop and the tap-only hands-free. The keyboard cannot hold, so it does what a tap does: it
   * starts the conversation, or ends it. Push to talk itself has the hold key (`chat.ts`).
   */
  #actionActivated(): void {
    const view = composerView(this.#input);
    if (this.#voiceAction(view) === null) {
      this.#activate();
      return;
    }
    this.#voice.activated();
  }

  /** What the action button shows right now, for the headless probe. */
  get action(): BarAction | null {
    return this.#action;
  }

  /** The conversation view's headset button, for the headless probe. */
  get conversationButton(): Gtk.Button | null {
    return this.#conversationButton;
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
    this.#activate();
  }

  /** Empty the entry. The *caller* decides whether to — see `keepsDraft`. */
  clearDraft(): void {
    this.#bar.setText('');
  }

  /** The entry's text, trimmed. Trimmed here so "did I type anything" has exactly one answer. */
  text(): string {
    return this.#bar.getText().trim();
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
    if (this.#inGesture) {
      if (this.#renderSync === 0) {
        this.#renderSync = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          this.#renderSync = 0;
          this.#render();
          return GLib.SOURCE_REMOVE;
        });
      }
      return;
    }
    const view = composerView(this.#input);
    const isStop = view.action === 'stop';
    const name = isStop ? stopLabel() : sendLabel();

    // The label is never blank: `view.reason` is `''` exactly when the button works, so it is the
    // action's own name plus the reason when there is one. Stop is destructive, Send suggested.
    this.#action = this.#voiceAction(view) ?? {
      iconName: isStop ? STOP_ICON : SEND_ICON,
      label: view.reason ? `${name} — ${view.reason}` : name,
      sensitive: view.buttonEnabled,
      destructive: isStop,
      hold: false,
    };
    this.#bar.setAction(this.#action);

    this.#bar.setEditable(view.entryEditable, view.reason);

    // **On screen, not only on hover.** The reason wins over the status; a reason the page above
    // already states (`reasonOnPage`) stays in the tooltip and the accessible name only.
    //
    // **The voice state stands where the placeholder stood, not under the entry** (owner report,
    // 2026-12-10): a line that appears under the entry makes the bar taller, the bar grows upwards,
    // and the button slides out from under the finger that holds it. The voice button is only there
    // while the entry is empty, so the placeholder is always on screen then, and swapping its text
    // moves nothing. With text in the entry (the hold key) nobody holds a button, and the line is
    // the only place left.
    const reason = view.reasonOnPage ? '' : view.reason;
    // A dictation that already has its place in the queue says "Transcribing…" there, once.
    const voice =
      this.#handsFreeView?.status || (this.#pendingQueued ? '' : this.#dictationView?.status) || '';
    const inPlace = reason === '' && voice !== '' && this.#rawText() === '';
    this.#bar.setHint(inPlace ? voice : placeholder());
    this.#bar.setStatus(reason || (inPlace ? '' : voice) || view.status);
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
