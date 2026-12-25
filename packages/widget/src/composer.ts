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
 * conversation and that starts it; the same button is then the headset, and a tap on it ends the
 * conversation. What each press means is core's `VoiceButton`; this file reports the pointer to it
 * and draws its face. Nothing is remembered across runs: the button always comes up as the
 * microphone, and the app never listens because it did yesterday.
 *
 * **A conversation changes nothing about the bar but its words and its icon** (owner report
 * 2026-12-11). The conversation's state stands where the placeholder stands, as push to talk's
 * does, and the entry stays an entry: it can be typed into while the conversation runs. With text
 * in it the button is Send, as everywhere; empty again, it is the headset again.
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
 * **`clearDraft` is a method rather than a side effect of `setState`.** No state change clears the
 * draft; the caller clears it when the person sends.
 */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import type {
  AgentTasksView,
  ConversationView,
  HandsFreeView,
  MicView,
  PromptImage,
  QueuedMessage,
  SlashCommand,
} from '@lotsman/core';

import {
  _,
  _n,
  commandSuggestions,
  completionFor,
  composerView,
  dictationInsertion,
  fmt,
  hasRoomForImage,
  hasRoomForImageBytes,
  heldImageBytes,
  imageBytes,
  IMAGE_MAX_COUNT,
  PASTE_HOLD_MS,
  PasteGate,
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
import {
  clipboardHasImage,
  clipboardHasText,
  ImageTooLargeError,
  readClipboardImage,
  readImageFile,
} from './image-attachment.ts';
import { ImageStrip } from './image-strip.ts';
import { createMessageBar, type BarAction, type MessageBar } from './message-bar.ts';
import type { ScrollAreaFactory } from './scroll-area.ts';
import { TaskStrip } from './task-strip.ts';
import { bubbleAbove, openMenuAbove } from './touch-bubble.ts';

/**
 * The Send icon. **`send-symbolic` and `arrow-up-symbolic` do not exist** — checked with
 * `Gtk.IconTheme.has_icon` and recorded in `scripts/probes/icon-names.mjs`. An up arrow rather than
 * the paper plane: inside a round button an envelope-and-arrow is not read as one glyph.
 */
const SEND_ICON = 'go-up-symbolic';
/** The Stop icon. A filled square, which is what stopping a running turn looks like. */
const STOP_ICON = 'process-stop-symbolic';
const ATTACH_ICON = 'mail-attachment-symbolic';
const DICTATION_ICON = 'audio-input-microphone-symbolic';
/** A headset: talking and listening, both ways. Verified with `Gtk.IconTheme.has_icon`. */
const HANDS_FREE_ICON = 'audio-headset-symbolic';
/** Labels are functions, not constants: a lookup at module load would run before a translator registers. */
const sendLabel = () => _('Send');
const stopLabel = () => _('Stop');
const readAloudLabel = () => _('Read answers aloud');
const textOnlyLabel = () => _('Text only');
const textOnlyLine = () => _('Answers are written and not spoken, in a conversation too.');
const commandsLabel = () => _('Agent commands');
const placeholder = () => _('Ask the agent…');
const pushToTalkLabel = () => _('Push to talk: hold to speak.');
const pushToTalkSwitchLabel = () => _('Hold to speak. Tap for a hands-free conversation.');
const handsFreeLabel = () => _('Hands-free conversation');
const autoSendLabel = () => _('Send dictation automatically');
const editQueuedLabel = () => _('Edit this message');
/** Stop with a message waiting: the one button's third face (`composerView`'s `send-now`). */
const sendNowTooltip = () => _('Send the queued messages now (Ctrl+Shift+Enter)');
const SEND_NOW_ICON = 'media-skip-forward-symbolic';
const handsFreeStartLabel = () => _('Tap for a hands-free conversation.');
const handsFreeEndLabel = () => _('Hands-free conversation is on. Tap to end it.');
const pasteImageLabel = () => _('Paste image');
const clipboardImageLabel = () => _('Insert image from clipboard');
const attachImageLabel = () => _('Attach image…');
const imagesRefusedLabel = () => _('This agent does not accept images.');
const imageUnreadableLabel = () => _('The image could not be read.');
const imageTooLargeLabel = () => _('The image is too large.');
const tooManyImagesLabel = () =>
  fmt(_('A message takes at most {count} images.'), { count: String(IMAGE_MAX_COUNT) });
const imagesHeldFullLabel = () => _('Too many images are waiting to be sent; send or remove some first.');
const imageNotReadyLabel = () => _('The image was not ready in time and was left out.');
const imageCountLabel = (count: number) =>
  fmt(_n('{count} image', '{count} images', count), { count: String(count) });

/** The action the entry's menu and the touch bubble call: `composer.paste-image`. */
const PASTE_IMAGE_ACTION = 'paste-image';

/** The first `Gtk.TextView` under `widget`: the entry of either bar. */
function findTextView(widget: Gtk.Widget): Gtk.TextView | null {
  if (widget instanceof Gtk.TextView) return widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    const found = findTextView(child);
    if (found) return found;
  }
  return null;
}

export interface ComposerOptions {
  /**
   * Called with the entry's text when Send is pressed. Only reachable while an agent is attached and a
   * session is open, because `composerView` disables the button otherwise.
   *
   * The window's implementation appends the prompt to the store and the transcript itself: the surface
   * that will show it is the one that has to write it, and a controller that recorded it would mean the
   * controller knew about a widget it does not own.
   */
  readonly onSend?: (text: string, images: readonly PromptImage[]) => void;
  /**
   * Send what a conversation has heard so far, now (`HandsFreeView.pending`): the action button and
   * Enter on an empty entry. With text in the entry the ordinary `onSend` runs, and the host adds
   * what was heard to it. Absent: the button of a conversation only ever ends it.
   */
  readonly onSendHeard?: () => void;
  /**
   * Whether the agent takes images in a prompt: its own word, or `null` while it has not said (no
   * process yet). Only `false` keeps an image from being attached; the controller checks again.
   */
  readonly acceptsImages?: () => boolean | null;
  /** A sentence about an image that was not attached. The host shows it; nothing else changes. */
  readonly onNotice?: (text: string) => void;
  /** A queued message was removed (its row's button). */
  readonly onQueueRemove?: (id: number) => void;
  /** A queued message was tapped: take it out of the queue and into the entry, to be corrected. */
  readonly onQueueEdit?: (id: number) => void;
  /** Send a message a reset of the chat held back (`QueuedMessage.unsent`). */
  readonly onQueueSend?: (id: number) => void;
  /** The explicit clear of the whole queue. */
  readonly onQueueClear?: () => void;
  /**
   * "Send now": the queue goes out at once, a running turn is interrupted for it (ADR 0010, point
   * 12). Absent: neither the button nor the shortcut.
   */
  readonly onQueueSendNow?: () => void;
  /** Stop on one row of the task strip. */
  readonly onStopTask?: (id: string) => void;
  /** Show the session of a subagent on the task strip. Absent: its row names it and leads nowhere. */
  readonly onOpenSubagent?: (sessionId: string) => void;
  /** Whether a dictation is sent by itself (ADR 0010, point 9). Absent: no switch for it. */
  readonly dictationAutoSend?: boolean;
  /** The person flipped "Send dictation automatically". */
  readonly onDictationAutoSend?: (on: boolean) => void;
  /** Called when Stop is pressed. Reachable only while a turn runs, so it needs no guard. */
  readonly onStop?: () => void;
  /** A tap on the bar or a keystroke while a conversation runs: the person is still there. */
  readonly onConversationTap?: () => void;
  /** The entry's text became empty, by hand or by a send. */
  readonly onDraftEmptied?: () => void;
  /**
   * Called when a person flips "Read answers aloud" in the options sheet.
   *
   * **Absent means the row is not built at all**, and that is the whole gate: `readAloudOffered`
   * says whether the host gave a speech engine and whether the `voice` policy allows one, and a
   * control for a feature that cannot run is worse than no control.
   */
  readonly onReadAloud?: (on: boolean) => void;
  /** The person flipped "Text only" (ADR 0061). Absent: no such row. */
  readonly onTextOnly?: (on: boolean) => void;
  readonly textOnly?: boolean;
  /** The options sheet shows the read-aloud row: time to find out whether there is a voice. */
  readonly onReadAloudShown?: () => void;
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
  /** The press was taken away in mid-hold (`PushToTalk.interrupt()`). Absent: `onDictationCancel`. */
  readonly onDictationInterrupted?: () => void;
  /** A model download is asked about or runs (`PushToTalk.downloading`): no release is a tap then. */
  readonly onDictationDownloading?: () => boolean;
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
  /** The read-aloud row while the sheet shows it. */
  #readAloudRow: Adw.SwitchRow | null = null;
  /**
   * Inside the bar's press/release/cancel dispatch. A render then is put off to the next idle: it
   * swaps the icon and the sensitivity of the very button whose gesture is dispatching, and GTK frees
   * the gesture's sequence when its widget goes insensitive (#144, segfault on the 6T 2026-12-05).
   */
  #inGesture = false;
  #gestureIdle = 0;
  #renderSync = 0;
  #action: BarAction | null = null;
  #hintShown = '';
  /** Held, or the touch bubble opens under the keyboard again (`touch-bubble.ts`). */
  #entryChildren: Gio.ListModel | null = null;
  /** Read aloud as the sheet's row shows it. */
  readonly #readAloudOffered: boolean;
  #readAloudOn = false;
  #textOnly = false;
  #readAloudReason: string | null = null;
  /**
   * The working bar: a full bar above the composer while the agent answers, with the turn's clock next
   * to it; the status line alone was too easy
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
  readonly #onDraftEmptied: (() => void) | undefined;
  #conversationView: ConversationView | null = null;
  readonly #onSend: ((text: string, images: readonly PromptImage[]) => void) | undefined;
  readonly #onSendHeard: (() => void) | undefined;
  readonly #acceptsImages: (() => boolean | null) | undefined;
  readonly #onNotice: ((text: string) => void) | undefined;
  /** The images of the message being written, above the bar; hidden when there are none. */
  readonly #images = new ImageStrip(() => this.#render());
  /** The queued messages as `setQueue` last showed them: their pictures count against the byte limit. */
  #queued: readonly QueuedMessage[] = [];
  /** Which message a picture still being read belongs to, and the send that waits for it. */
  readonly #pastes = new PasteGate();
  #pasteHold = 0;
  readonly #onStop: (() => void) | undefined;
  readonly #onQueueRemove: ((id: number) => void) | undefined;
  readonly #onQueueClear: (() => void) | undefined;
  readonly #onQueueEdit: ((id: number) => void) | undefined;
  readonly #onQueueSend: ((id: number) => void) | undefined;
  readonly #onQueueSendNow: (() => void) | undefined;
  /** The "Send now" button of the queue as last built, and whether its request is on its way. */
  #sendNowBusy = false;
  /** A message waits in the queue: Stop becomes Send now. */
  #hasQueued = false;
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
    this.#onSendHeard = options.onSendHeard;
    this.#acceptsImages = options.acceptsImages;
    this.#onNotice = options.onNotice;
    this.#onStop = options.onStop;
    this.#onQueueRemove = options.onQueueRemove;
    this.#onConversationTap = options.onConversationTap;
    this.#onDraftEmptied = options.onDraftEmptied;
    this.#onQueueClear = options.onQueueClear;
    this.#onQueueEdit = options.onQueueEdit;
    this.#onQueueSend = options.onQueueSend;
    this.#onQueueSendNow = options.onQueueSendNow;
    this.#dictationAutoSend = options.dictationAutoSend !== false;
    this.#onReadAloud = options.onReadAloud;
    this.#tasks = new TaskStrip((id) => options.onStopTask?.(id), options.scrollArea, options.onOpenSubagent);
    this.#config = options.config;

    const { onDictationPress, onDictationRelease, onDictationCancel, onHandsFreeToggle } = options;
    this.#voice = new VoiceButton({
      ...(onDictationPress && onDictationRelease
        ? {
            talk: {
              press: onDictationPress,
              release: onDictationRelease,
              ...(onDictationCancel ? { cancel: onDictationCancel } : {}),
              ...(options.onDictationInterrupted ? { interrupted: options.onDictationInterrupted } : {}),
              ...(options.onDictationDownloading ? { downloading: options.onDictationDownloading } : {}),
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
    // The paperclip (#323): attaching is common enough for its own button, as in a messenger.
    this.#attach.update_property([Gtk.AccessibleProperty.LABEL], [attachImageLabel()]);
    this.#attach.connect('clicked', () => this.#pickImageFile());
    this.#bar.addStart(this.#attach);
    this.#config.addSheetRow({
      visible: () => this.#readAloudOffered,
      build: () => {
        const reason = this.#readAloudReason;
        const row = switchRow(
          readAloudLabel(),
          reason === null ? null : voiceUnavailableTooltip(reason),
          this.#readAloudOn,
          reason === null,
          (on) => {
            this.#readAloudOn = on;
            this.#onReadAloud?.(on);
          },
        );
        this.#readAloudRow = row;
        row.connect('unrealize', () => {
          if (this.#readAloudRow === row) this.#readAloudRow = null;
        });
        options.onReadAloudShown?.();
        return row;
      },
    });
    const { onDictationAutoSend, onTextOnly } = options;
    this.#textOnly = options.textOnly === true;
    this.#config.addSheetRow({
      visible: () => onTextOnly !== undefined,
      build: () =>
        switchRow(textOnlyLabel(), textOnlyLine(), this.#textOnly, true, (on) => {
          this.#textOnly = on;
          onTextOnly?.(on);
        }),
    });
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
    // An image, by the two ways that need no keyboard shortcut and no menu on the entry.
    this.#config.addSheetRow({
      visible: () => this.clipboardHasImage,
      build: (close) =>
        navRow(clipboardImageLabel(), null, () => {
          close();
          void this.pasteImage();
        }),
    });
    this.#config.addSheetRow({
      visible: () => this.#view().entryEditable,
      build: (close) =>
        navRow(attachImageLabel(), null, () => {
          close();
          this.#pickImageFile();
        }),
    });
    this.#wirePaste();
    this.#bar.buffer.connect('changed', () => {
      // Typing is a sign of life as good as speaking: the silence timeout starts over.
      if (this.#conversing) this.#onConversationTap?.();
      if (this.text() === '') this.#onDraftEmptied?.();
      this.#stripDismissed = false;
      this.#showSuggestions();
      this.#render();
    });
    this.#bar.widget.add_controller(this.#completionKeys());
    if (this.#onQueueSendNow) this.#bar.widget.add_controller(this.#sendNowKeys());
    // A tap anywhere on the bar cancels the ending warning of a conversation. Passive: it claims
    // nothing, so the entry, the options button and the action button keep their own presses.
    const alive = new Gtk.GestureClick({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    alive.connect('pressed', () => {
      if (this.#conversing) this.#onConversationTap?.();
    });
    this.#bar.widget.add_controller(alive);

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
    column.append(this.#images.widget);
    column.append(this.#bar.widget);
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
    this.#queued = items;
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
        const pictures = item.images?.length ?? 0;
        row.append(
          new Gtk.Image({
            iconName: pictures > 0 ? 'image-x-generic-symbolic' : 'document-send-symbolic',
            cssClasses: ['dim-label'],
          }),
        );
        const label = new Gtk.Label({
          label: item.text !== '' ? item.text : imageCountLabel(pictures),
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
        if (item.unsent) row.append(this.#unsentActions(item));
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
    const queued = items.some((item) => !item.unsent) && this.#onQueueSendNow !== undefined;
    if (queued !== this.#hasQueued) {
      this.#hasQueued = queued;
      this.#render();
    }
    // "Send now" is the bar's own button now (Stop with a message waiting), not a second one here.
    const actions = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6 });
    if (items.length > 1) {
      const clear = new Gtk.Button({
        label: _('Clear the queue'),
        halign: Gtk.Align.END,
        hexpand: true,
        valign: Gtk.Align.CENTER,
        cssClasses: ['flat', 'caption'],
      });
      clear.connect('clicked', () => this.#onQueueClear?.());
      actions.append(clear);
    }
    if (actions.get_first_child()) this.#queueBox.append(actions);
  }

  /** What a message held back by a reset says and offers: it goes only when the person sends it (ADR 0044). */
  #unsentActions(item: QueuedMessage): Gtk.Widget {
    const box = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6 });
    box.append(new Gtk.Label({ label: _('Not sent'), cssClasses: ['caption', 'warning'] }));
    const send = new Gtk.Button({
      label: _('Send'),
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat', 'caption'],
    });
    send.update_property([Gtk.AccessibleProperty.LABEL], [`${_('Send')}: ${item.text}`]);
    send.connect('clicked', () => this.#onQueueSend?.(item.id));
    box.append(send);
    return box;
  }

  /** A "Send now" is on its way (waiting for a transcription, or for the turn to stop): no second press. */
  setSendNowBusy(busy: boolean): void {
    if (busy === this.#sendNowBusy) return;
    this.#sendNowBusy = busy;
    this.#render();
  }

  /** The composer's view with the queue folded in: the one place `composerView` is asked. */
  #view(): ReturnType<typeof composerView> {
    return composerView({ ...this.#input, queued: this.#hasQueued });
  }

  /**
   * Ctrl+Shift+Enter: send now. What is typed is queued first, so it is "send this, and do not wait
   * for the turn". **Not Ctrl+Enter**: that is a line break in the entry, like Shift+Enter. Capture
   * phase on the bar, before the entry's own Enter.
   */
  #sendNowKeys(): Gtk.EventControllerKey {
    const controller = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    const both = Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.CONTROL_MASK;
    const isEnter = (keyval: number) =>
      keyval === Gdk.KEY_Return || keyval === Gdk.KEY_KP_Enter || keyval === Gdk.KEY_ISO_Enter;
    // A held key repeats, and every repeat after the first would cancel the turn of the message the
    // one before it sent: one press is one "send now", until the key is let go.
    let down = false;
    controller.connect('key-released', (_controller, keyval) => {
      if (isEnter(keyval)) down = false;
    });
    controller.connect('key-pressed', (_controller, keyval, _code, state) => {
      if (!isEnter(keyval) || (state & both) !== both) return Gdk.EVENT_PROPAGATE;
      if (down) return Gdk.EVENT_STOP;
      down = true;
      if (this.#hasDraft()) this.#send();
      // Idle callback: the interrupt moves the turn state, and this runs inside a key event.
      GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        this.#onQueueSendNow?.();
        return GLib.SOURCE_REMOVE;
      });
      return Gdk.EVENT_STOP;
    });
    return controller;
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

  // ─── images (ADR 0028) ──────────────────────────────────────────────────────────────────────

  readonly #attach = new Gtk.Button({
    iconName: ATTACH_ICON,
    valign: Gtk.Align.END,
    tooltipText: attachImageLabel(),
    cssClasses: ['flat', 'circular'],
  });

  /** The images attached to the message being written. */
  get images(): readonly PromptImage[] {
    return this.#images.images;
  }

  /** The strip of attached images, for the headless probe. */
  get imageStrip(): Gtk.Widget {
    return this.#images.widget;
  }

  /** The entry of the bar in use, for the headless probe. */
  get entryView(): Gtk.TextView | null {
    return findTextView(this.#bar.widget);
  }

  /** Whether the clipboard holds a picture right now. */
  get clipboardHasImage(): boolean {
    return clipboardHasImage(this.#bar.widget.get_clipboard());
  }

  /** There is something to send: text, or a picture. */
  get hasDraft(): boolean {
    return this.#hasDraft();
  }

  #hasDraft(): boolean {
    return this.text() !== '' || this.#images.images.length > 0;
  }

  /** The bytes of every picture that waits unsent: the queue's and this message's. */
  get heldImageBytes(): number {
    return heldImageBytes(this.#queued, this.#images.images);
  }

  /**
   * Attach one image to the message being written. False, with a sentence for the person, when the
   * agent has said it takes none, the message is full, or too many pictures already wait to be sent.
   */
  attachImage(image: PromptImage): boolean {
    if (!this.#mayAttach()) return false;
    if (!hasRoomForImageBytes(this.heldImageBytes, imageBytes(image))) {
      this.#onNotice?.(imagesHeldFullLabel());
      return false;
    }
    this.#images.add(image);
    this.#bar.grabFocus();
    return true;
  }

  /** Images that come back with a message taken out of the queue. */
  restoreImages(images: readonly PromptImage[]): void {
    let dropped = false;
    for (const image of images) {
      if (hasRoomForImage(this.#images.images.length)) this.#images.add(image);
      else dropped = true;
    }
    // The message being written already had pictures: the ones that did not fit are named, not lost
    // without a word.
    if (dropped) this.#onNotice?.(tooManyImagesLabel());
  }

  #imageFailed(where: string, error: unknown): void {
    console.warn(`lotsman: ${where}: ${error instanceof Error ? error.message : String(error)}`);
    this.#onNotice?.(error instanceof ImageTooLargeError ? imageTooLargeLabel() : imageUnreadableLabel());
  }

  #mayAttach(): boolean {
    if (this.#acceptsImages?.() === false) {
      this.#onNotice?.(imagesRefusedLabel());
      return false;
    }
    // A read under way will want a place too: a held Ctrl+V does not start a decode per repeat.
    if (!hasRoomForImage(this.#images.images.length + this.#pastes.pending)) {
      this.#onNotice?.(tooManyImagesLabel());
      return false;
    }
    // Asked before anything is decoded; `attachImage` asks again with the picture's own size.
    if (!hasRoomForImageBytes(this.heldImageBytes)) {
      this.#onNotice?.(imagesHeldFullLabel());
      return false;
    }
    return true;
  }

  /**
   * Attach the clipboard's picture. Resolves false when there is none, it could not be read, or it
   * may not be attached. **Asked before it is decoded**: a refusal costs no megabytes.
   *
   * **The picture belongs to the message that is being written now**, not to the one in the entry
   * when the read ends (`PasteGate`): a Send in between waits for it, and a draft cleared in between
   * takes the picture with it. `read` is the clipboard's own reader; a probe passes a slow one.
   */
  async pasteImage(read: typeof readClipboardImage = readClipboardImage): Promise<boolean> {
    const clipboard = this.#bar.widget.get_clipboard();
    if (!clipboardHasImage(clipboard) || !this.#mayAttach()) return false;
    const ticket = this.#pastes.begin();
    let image: PromptImage | null = null;
    let failure: unknown = null;
    try {
      image = await read(clipboard);
    } catch (error) {
      failure = error ?? new Error('unknown');
    }
    // A bar that was taken down meanwhile has no message to attach to.
    const gone = this.#bar.widget.get_root() === null;
    // Nor a message to send: a Send held for this read must not reach an agent being shut down.
    if (gone) this.cancelPaste();
    let attached = false;
    const current = this.#pastes.end(ticket, () => {
      if (image !== null) attached = this.attachImage(image);
    });
    if (!this.#pastes.holding) this.#stopPasteHold();
    if (!current) {
      console.warn('lotsman: clipboard image: read after its message was gone, dropped');
      return false;
    }
    if (failure !== null) this.#imageFailed('clipboard image', failure);
    return attached;
  }

  /**
   * Forget the reads under way and the Send that waits for them. For a chat that is going away:
   * its unsent text is kept by the host, so a held Send going out as well would send it twice.
   */
  cancelPaste(): void {
    this.#pastes.abandon();
    this.#stopPasteHold();
  }

  /** A picture is still being read for the message in the entry, for the headless probe. */
  get readingImage(): boolean {
    return this.#pastes.reading;
  }

  /**
   * Hand the message over, or hold that until the picture being read is attached. The wait is
   * bounded: after `PASTE_HOLD_MS` the message goes without the picture and says so.
   */
  #send(): void {
    let sent = false;
    const held = this.#pastes.send(() => {
      // Asked again when it goes, not when it was pressed: a held Send goes up to three seconds later.
      const view = this.#view();
      if (!this.#hasDraft() || (view.action === 'send' && !view.buttonEnabled)) return;
      sent = true;
      this.#onSend?.(this.text(), this.#images.images);
    });
    if (!held || this.#pasteHold !== 0) return;
    this.#pasteHold = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_HOLD_MS, () => {
      this.#pasteHold = 0;
      if (this.#pastes.expire() && sent) this.#onNotice?.(imageNotReadyLabel());
      return GLib.SOURCE_REMOVE;
    });
  }

  #stopPasteHold(): void {
    if (this.#pasteHold !== 0) GLib.source_remove(this.#pasteHold);
    this.#pasteHold = 0;
  }

  /** Attach a picture from a file. False, with a sentence, when it is not one. */
  attachImageFile(path: string): boolean {
    if (!this.#mayAttach()) return false;
    try {
      return this.attachImage(readImageFile(path));
    } catch (error) {
      this.#imageFailed('image file', error);
      return false;
    }
  }

  /** `Gtk.FileDialog`: the portal's picker inside a Flatpak, the photo picker where the portal has one. */
  #pickImageFile(): void {
    const filter = new Gtk.FileFilter({ name: _('Images') });
    filter.add_pixbuf_formats();
    const filters = new Gio.ListStore({ itemType: Gtk.FileFilter.$gtype });
    filters.append(filter);
    const dialog = new Gtk.FileDialog({ title: _('Attach image'), filters, defaultFilter: filter });
    const root = this.#bar.widget.get_root();
    dialog.open(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      let path: string | null = null;
      try {
        path = dialog.open_finish(result)?.get_path() ?? null;
      } catch {
        // Dismissed: nothing is attached.
        return;
      }
      if (path) this.attachImageFile(path);
      // A file with no local path (a remote location): said, not ignored.
      else this.#onNotice?.(imageUnreadableLabel());
    });
  }

  /**
   * Every way a picture gets from the clipboard into the message, on either bar.
   *
   * **GTK's own Paste is text only**: `clipboard.paste` on a `Gtk.TextView` is enabled when the
   * clipboard has a string and does nothing with a picture, so with a screenshot on the clipboard the
   * menu's Paste was grey and Ctrl+V did nothing (owner report, 2026-12-11). Three things are added,
   * all calling `pasteImage`:
   *
   * - **`composer.paste-image` in the entry's `extra-menu`**, with a `touch-icon`. GTK builds the
   *   context menu *and* the touch bubble over a selection handle from that model, so the item is in
   *   both; `hidden-when` keeps it out while the clipboard has no picture.
   * - **A long press on the entry opens that menu.** A text view shows its bubble only after a tap on
   *   the cursor handle; a finger held on an empty entry got nothing. Touch only: a mouse has its
   *   right button, and a held left button is the start of a selection.
   * - **Ctrl+V and Shift+Insert**, when the clipboard has a picture and no text. With both (a cell
   *   copied from a spreadsheet), the text is what a paste into a text entry means.
   *
   * **The shortcut is GTK's, not matched here.** The text view binds its paste keys to the
   * `paste-clipboard` signal and resolves them itself, across keyboard layouts: on a Russian layout
   * the key that types `м` is still Ctrl+V, because it is `v` in another group of the keymap. The
   * first version compared the keyval with `v` in a key controller, so on such a layout the picture
   * was never pasted (review of #235). The signal is emitted whether or not the clipboard has text;
   * with a picture alone GTK's own handler then finds nothing to insert.
   */
  #wirePaste(): void {
    const bar = this.#bar.widget;
    const clipboard = bar.get_clipboard();
    const paste = new Gio.SimpleAction({ name: PASTE_IMAGE_ACTION, enabled: clipboardHasImage(clipboard) });
    paste.connect('activate', () => void this.pasteImage());
    const group = new Gio.SimpleActionGroup();
    group.add_action(paste);
    bar.insert_action_group('composer', group);

    const changed = clipboard.connect('changed', () => paste.set_enabled(clipboardHasImage(clipboard)));
    bar.connect('destroy', () => {
      clipboard.disconnect(changed);
      // The action's handler holds this composer (`release.ts`).
      bar.insert_action_group('composer', null);
      this.cancelPaste();
    });

    const entry = findTextView(bar);
    if (!entry) return;
    entry.connect('paste-clipboard', () => {
      if (!clipboardHasImage(clipboard) || clipboardHasText(clipboard)) return;
      void this.pasteImage();
    });
    const item = Gio.MenuItem.new(pasteImageLabel(), `composer.${PASTE_IMAGE_ACTION}`);
    item.set_attribute_value('touch-icon', GLib.Variant.new_string('insert-image-symbolic'));
    item.set_attribute_value('hidden-when', GLib.Variant.new_string('action-disabled'));
    const menu = new Gio.Menu();
    menu.append_item(item);
    entry.set_extra_menu(menu);
    this.#entryChildren = bubbleAbove(entry);
    const hold = new Gtk.GestureLongPress({ touchOnly: true });
    hold.connect('pressed', () => {
      hold.set_state(Gtk.EventSequenceState.CLAIMED);
      this.openEntryMenu();
    });
    entry.add_controller(hold);
  }

  /** What a long press on the entry does: its context menu, at the cursor, away from the keyboard. */
  openEntryMenu(): void {
    const entry = this.entryView;
    if (entry) openMenuAbove(entry);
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
    const view = this.#view();
    const canSend = view.action !== 'send' || view.buttonEnabled;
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

  setTextOnly(on: boolean): void {
    this.#textOnly = on;
  }

  /**
   * `reason` makes the row insensitive with that explanation under it; `null` gives it back. A row
   * that is on is switched off first, silently.
   */
  setReadAloudUnavailable(reason: string | null): void {
    if (!this.#readAloudOffered) return;
    if (reason !== null) this.#readAloudOn = false;
    this.#readAloudReason = reason;
    const row = this.#readAloudRow;
    if (!row) return;
    row.subtitle = reason === null ? '' : voiceUnavailableTooltip(reason);
    row.sensitive = reason === null;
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
   * Hands-free's tooltip and status, from `handsFreeView`: whether a conversation is on (the
   * headset), and the words for the states `conversationView` has none for (`error`, `ended`).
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

  /**
   * The conversation's state, from `conversationView`; `null` when none runs. **It is drawn where
   * the placeholder stands, by `#render`, and changes no size**: the bar of a conversation is the bar
   * of every other moment (owner report 2026-12-11; before, a card with a level bar took the
   * entry's place, taller and without the options button).
   */
  setConversation(view: ConversationView | null): void {
    this.#conversationView = view;
    this.#render();
  }

  /** A conversation is on or starting. */
  get #conversing(): boolean {
    return this.#handsFreeView?.active === true;
  }

  /** A conversation holds recognised speech that a tap can send now. */
  #speechPending(): boolean {
    return this.#onSendHeard !== undefined && this.#handsFreeView?.pending === true;
  }

  /** What stands where the placeholder stands right now, for the headless probe. */
  get hint(): string {
    return this.#hintShown;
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
   *
   * **While a conversation runs the empty entry always has the headset**, a running turn included:
   * it is the way out of the conversation and the way to interrupt the voice, and the turn has Esc
   * and the next utterance. That is what the card it replaces did.
   */
  #voiceAction(view: ReturnType<typeof composerView>): BarAction | null {
    const face = this.#voice.face;
    if (face === null) return null;
    const pressing = this.#voice.pressing;
    const active = this.#conversing;
    if (!pressing) {
      if (!active && (view.action !== 'send' || !view.buttonEnabled || !view.entryEditable)) return null;
      if (this.#hasDraft()) return null;
      // Heard and not sent yet: the same button, in the same place, sends it now. The headset is
      // back the moment nothing waits, so the way out of the conversation is one tap later at most.
      if (this.#speechPending()) {
        return {
          iconName: SEND_ICON,
          label: this.#handsFreeView?.tooltip || sendLabel(),
          sensitive: true,
          destructive: false,
          hold: false,
        };
      }
    }
    if (face === 'conversation') {
      return {
        iconName: HANDS_FREE_ICON,
        label: active ? this.#handsFreeView?.tooltip || handsFreeEndLabel() : handsFreeStartLabel(),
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
      // And one that cannot record stays pressable where a press explains why (`explains`).
      sensitive: pressing || (dictation?.buttonEnabled ?? true) || dictation?.explains === true,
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
    if (!this.#hasDraft() && this.#speechPending()) {
      this.#onSendHeard?.();
      return;
    }
    const view = this.#view();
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

  /**
   * Press the composer's own button, the way a pointer press does.
   *
   * **`emit('clicked')` and not the callback**: calling `onStop` directly would be a second way to
   * press Stop, and the two would drift the moment the handler grew a step. **A no-op when the button
   * is not Stop or Send now**: the turn may have settled since the hook fired, and clicking Send would
   * send a prompt. With a message queued the button is Send now, and the press is that.
   */
  stop(): void {
    if (this.#view().action === 'send') return;
    this.#activate();
  }

  /** The beginning of a message, as given: the person goes on right behind it. */
  startDraft(text: string): void {
    this.#bar.setText(text);
    this.#bar.buffer.place_cursor(this.#bar.buffer.get_end_iter());
    this.#bar.grabFocus();
  }

  /** Empty the entry. The *caller* decides whether to. */
  clearDraft(): void {
    this.#bar.setText('');
    this.#images.clear();
    // A picture still being read was this draft's: it does not arrive in the next one.
    this.cancelPaste();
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
    // Enter with nothing typed while a conversation has heard something: send that, as the button does.
    if (!this.#hasDraft() && this.#speechPending()) {
      this.#onSendHeard?.();
      return;
    }
    const view = this.#view();
    if (view.action !== 'send') {
      // Also the Send of a conversation: what is typed while the agent works is queued (`#render`).
      if (this.#hasDraft()) this.#send();
      return;
    }
    this.#activate();
  }

  #activate(): void {
    const view = this.#view();
    if (!view.buttonEnabled) return;
    if (this.#sendsOverTurn(view)) {
      this.#submit();
      return;
    }
    if (view.action === 'send-now') {
      if (!this.#sendNowBusy) this.#onQueueSendNow?.();
      return;
    }
    if (view.action === 'stop') {
      this.#onStop?.();
      return;
    }
    this.#send();
  }

  /**
   * Typed text in a conversation while a turn runs: the button is Send and queues, like Enter. A
   * conversation's empty bar has the headset where Stop would be, so text there gets what text gets
   * everywhere, and the button never turns into Stop under a thumb that meant to send.
   */
  #sendsOverTurn(view: ReturnType<typeof composerView>): boolean {
    return view.action !== 'send' && this.#conversing && this.#hasDraft();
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
    const view = this.#view();
    const over = this.#sendsOverTurn(view);
    const isStop = view.action === 'stop' && !over;
    const isNow = view.action === 'send-now' && !over;
    const name = isStop ? stopLabel() : isNow ? sendNowTooltip() : sendLabel();

    // The label is never blank: `view.reason` is `''` exactly when the button works, so it is the
    // action's own name plus the reason when there is one. Stop is destructive, Send and Send now
    // suggested. Send now is off while one is already on its way, so a second tap cancels nothing.
    this.#action = this.#voiceAction(view) ?? {
      iconName: isStop ? STOP_ICON : isNow ? SEND_NOW_ICON : SEND_ICON,
      label: view.reason ? `${name} — ${view.reason}` : name,
      sensitive: view.buttonEnabled && !(isNow && this.#sendNowBusy),
      destructive: isStop,
      hold: false,
    };
    this.#bar.setAction(this.#action);

    this.#bar.setEditable(view.entryEditable, view.reason);
    this.#attach.sensitive = view.entryEditable;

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
    //
    // **A conversation's state stands there too, and only there** (owner report 2026-12-11). While
    // the person types during one, nothing is added under the entry: the bar looks as it does for
    // any typing, and the state is back the moment the entry is empty.
    const conversation = this.#conversationView?.status ?? '';
    const voice =
      conversation ||
      this.#handsFreeView?.status ||
      (this.#pendingQueued ? '' : this.#dictationView?.status) ||
      '';
    const inPlace = reason === '' && voice !== '' && this.#rawText() === '';
    this.#hintShown = inPlace ? voice : placeholder();
    this.#bar.setHint(this.#hintShown);
    // Nor the turn's own line: "Thinking… keep talking." in the entry already says it.
    this.#bar.setStatus(reason || (conversation !== '' ? '' : (inPlace ? '' : voice) || view.status));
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
