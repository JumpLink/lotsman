/**
 * The talk view: the other face of a chat, for talking (ADR 0061, points 7 and 8.2).
 *
 * One exchange in large type, one large control in the thumb's reach, and under the words a widget of the host's.
 * What it says and does is `talkControl` and `talkWords` in `@lotsman/core`; this file draws it, and `chat.ts` feeds it.
 *
 * **The control never moves**: everything that comes and goes stands above it, and words that are too tall scroll. So
 * a thumb finds it without looking.
 *
 * **Nothing here answers a question by accident**: a card's buttons look alike, none has the focus, and the control
 * stays the control while one waits.
 */
import GLib from '@girs/glib-2.0';
import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';
import Adw from '@girs/adw-1';
import Pango from '@girs/pango-1.0';

import { _, _n, fmt, isTap, type TalkControl, type TalkWords } from '@lotsman/core';

import { CSS } from './css.ts';
import { holdGesture, pressClock } from './message-bar.ts';
import { TalkDisc } from './talk-disc.ts';

const DISC_PX = 132;
/** With its state and what a tap does; fixed, so that longer words cannot move it. */
const CONTROL_PX = 196;
const TARGET_PX = 48;
const WIDTH_PX = 620;
/** From here on a question or the entry does not have to take the place of the host's widget. */
const ROOMY_PX = 820;

/** Holding the control dictates, as the composer's button does. */
export interface TalkHold {
  press(): void;
  release(): void;
  /** It was a tap: throw the recording away. */
  cancel(): void;
  interrupted(): void;
}

export interface TalkHandlers {
  readonly onTap: (action: TalkControl['action']) => void;
  /** The entry's text was sent. */
  readonly onWrite: (text: string) => void;
  readonly onShowText: () => void;
  readonly onStop: () => void;
  readonly onSendAgain: () => void;
  readonly hold: TalkHold | null;
}

/** A question that waits, with a card that answers it. */
export interface TalkQuestion {
  readonly id: string;
  /** Whose it is, when it is another chat's. */
  readonly title: string | null;
  /** What is said about it; `null` when the card says it all. */
  readonly sentence: string | null;
  readonly card: Gtk.Widget;
}

export interface TalkLine {
  readonly text: string;
  readonly button: 'stop' | 'again' | null;
}

function name(widget: Gtk.Widget, label: string): void {
  widget.tooltipText = label;
  widget.update_property([Gtk.AccessibleProperty.LABEL], [label]);
}

function words(cssClasses: string[]): Gtk.Label {
  return new Gtk.Label({
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    justify: Gtk.Justification.CENTER,
    halign: Gtk.Align.CENTER,
    visible: false,
    cssClasses,
  });
}

function roundButton(iconName: string, label: string, onClick: () => void): Gtk.Button {
  const button = new Gtk.Button({
    iconName,
    cssClasses: ['circular'],
    valign: Gtk.Align.END,
    widthRequest: TARGET_PX,
    heightRequest: TARGET_PX,
  });
  name(button, label);
  button.connect('clicked', onClick);
  return button;
}

/** Only a change is drawn: a label set to its own text still lays itself out again. */
function setText(label: Gtk.Label, text: string): void {
  if (label.label !== text) label.label = text;
  label.visible = text !== '';
}

export class TalkView {
  readonly widget: Adw.Clamp;
  /** What an on-screen keyboard pushes up. */
  readonly bottom: Gtk.Box;
  readonly scroller: Gtk.ScrolledWindow;
  readonly #handlers: TalkHandlers;
  readonly #disc: TalkDisc;
  readonly #talk: Gtk.Button;
  readonly #state = new Gtk.Label({ ellipsize: Pango.EllipsizeMode.END });
  readonly #tap = new Gtk.Label({ cssClasses: [CSS.dim, CSS.talkTap], ellipsize: Pango.EllipsizeMode.END });
  readonly #mark = new Gtk.Image({ pixelSize: 20, halign: Gtk.Align.END, valign: Gtk.Align.END });
  readonly #small = words([CSS.bubbleUser, CSS.talkHeard, CSS.talkSmall]);
  readonly #large = words([CSS.talkWords]);
  readonly #from = words([CSS.dim, 'caption-heading']);
  readonly #more = words([CSS.dim, 'caption']);
  readonly #note = words([CSS.dim]);
  readonly #button = new Gtk.Button({ cssClasses: ['pill'], halign: Gtk.Align.CENTER, visible: false });
  readonly #card = new Adw.Bin({ visible: false });
  readonly #below = new Adw.Bin({ marginStart: 12, marginEnd: 12 });
  readonly #entry: Gtk.Entry;
  readonly #typing = new Gtk.Box({ spacing: 6, marginStart: 12, marginEnd: 12, visible: false });
  readonly #keyboard: Gtk.Button;
  readonly #hold: ReturnType<typeof holdGesture> | null;
  #control: TalkControl | null = null;
  #question: string | null = null;
  #line: TalkLine = { text: '', button: null };

  constructor(handlers: TalkHandlers, icon: string | undefined, below: Gtk.Widget | undefined) {
    this.#handlers = handlers;
    this.#disc = new TalkDisc(DISC_PX, icon ?? 'audio-input-microphone-symbolic', icon !== undefined);

    const column = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 14,
      valign: Gtk.Align.CENTER,
      marginStart: 16,
      marginEnd: 16,
      marginTop: 6,
      marginBottom: 6,
    });
    for (const part of [
      this.#from,
      this.#small,
      this.#large,
      this.#card,
      this.#more,
      this.#note,
      this.#button,
    ])
      column.append(part);
    this.scroller = new Gtk.ScrolledWindow({
      child: column,
      vexpand: true,
      hscrollbarPolicy: Gtk.PolicyType.NEVER,
    });
    this.#button.connect('clicked', () => {
      if (this.#line.button === 'stop') handlers.onStop();
      else handlers.onSendAgain();
    });

    this.#below.child = below ?? null;
    this.#below.visible = below !== undefined;

    this.#entry = new Gtk.Entry({ hexpand: true, heightRequest: TARGET_PX, placeholderText: _('Message') });
    this.#entry.update_property([Gtk.AccessibleProperty.LABEL], [_('Message')]);
    const send = roundButton('go-up-symbolic', _('Send'), () => this.#send());
    send.add_css_class('suggested-action');
    send.set_focus_on_click(false);
    send.sensitive = false;
    this.#entry.connect('changed', () => (send.sensitive = this.text !== ''));
    this.#entry.connect('activate', () => this.#send());
    this.#typing.append(this.#entry);
    this.#typing.append(send);

    this.#talk = this.#buildControl();
    this.#hold = handlers.hold ? this.#holds(handlers.hold) : null;
    this.#talk.connect('clicked', () => this.#tapped());
    this.#keyboard = roundButton('input-keyboard-symbolic', _('Write'), () =>
      this.setTyping(!this.#typing.visible),
    );
    const thumb = new Gtk.Box({ spacing: 6, marginStart: 12, marginEnd: 12, marginBottom: 12 });
    thumb.append(this.#keyboard);
    thumb.append(this.#talk);
    thumb.append(roundButton('format-justify-left-symbolic', _('Show the text'), handlers.onShowText));

    this.bottom = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
    this.bottom.append(this.#typing);
    this.bottom.append(thumb);
    const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
    page.append(this.scroller);
    page.append(this.#below);
    page.append(this.bottom);
    this.widget = new Adw.Clamp({ child: page, maximumSize: WIDTH_PX, tighteningThreshold: WIDTH_PX });
    this.widget.add_controller(this.#typeAhead());
    // The height is known only once it is on screen, and changes with the window and an on-screen keyboard.
    this.scroller.vadjustment.connect('notify::page-size', () => this.#makeRoomSoon());
  }

  #buildControl(): Gtk.Button {
    const picture = new Gtk.Overlay({ child: this.#disc, halign: Gtk.Align.CENTER, marginBottom: 6 });
    picture.add_overlay(this.#mark);
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 2,
      valign: Gtk.Align.CENTER,
    });
    box.append(picture);
    box.append(this.#state);
    box.append(this.#tap);
    return new Gtk.Button({
      child: box,
      hexpand: true,
      heightRequest: CONTROL_PX,
      cssClasses: ['flat', CSS.talkControl],
    });
  }

  /** A press records at once and the release says whether it was a tap (`VoiceButton` has the reasons). */
  #holds(talk: TalkHold): ReturnType<typeof holdGesture> {
    const hold = holdGesture(this.#talk);
    const clock = pressClock(this.#talk);
    hold.press.push(() => talk.press());
    hold.release.push((handledMs) => {
      if (!isTap(clock.heldMs(handledMs))) return talk.release();
      talk.cancel();
      this.#tapped();
    });
    hold.cancel.push(() => talk.interrupted());
    return hold;
  }

  #tapped(): void {
    const action = this.#control?.action ?? 'none';
    if (action !== 'none') this.#handlers.onTap(action);
  }

  /** Letters typed anywhere on the view belong in the entry, as in a search field. */
  #typeAhead(): Gtk.EventControllerKey {
    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_keys, keyval, _code, state) => {
      const letter = Gdk.keyval_to_unicode(keyval);
      const chord = state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK);
      // A space presses the control that has the focus.
      if (letter <= 0x20 || letter === 0x7f || chord !== 0 || this.#entry.has_focus) return false;
      const focus = this.widget.get_root()?.get_focus();
      if (focus instanceof Gtk.Editable) return false;
      this.setTyping(true);
      return keys.forward(this.#entry.get_delegate() as unknown as Gtk.Widget);
    });
    return keys;
  }

  // ─── what the chat tells it ──────────────────────────────────────────────────────────────────

  /**
   * `quiet`: say nothing to a screen reader. A conversation is on, and its microphone would hear the screen reader's
   * voice as the person's.
   */
  setControl(control: TalkControl, canHold: boolean, quiet: boolean): void {
    const before = this.#control;
    this.#control = control;
    this.#hold?.setEnabled(canHold && control.action === 'talk');
    this.#disc.setMotion(control.motion);
    if (
      before &&
      (Object.keys(control) as (keyof TalkControl)[]).every((key) => before[key] === control[key])
    )
      return;
    setText(this.#state, control.status);
    setText(this.#tap, control.tap);
    this.#state.cssClasses = [CSS.talkState, `is-${control.tone}`];
    this.#mark.visible = control.icon !== '';
    this.#mark.iconName = control.icon;
    this.#mark.cssClasses = [CSS.talkMark, `is-${control.tone}`];
    this.#talk.update_property(
      [Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION],
      [control.tap, control.status],
    );
    if (before && before.status !== control.status && !quiet) this.announce(control.status);
  }

  setLevel(rms: number): void {
    this.#disc.setLevel(rms);
  }

  setSeen(seen: boolean): void {
    this.#disc.setSeen(seen);
  }

  /** `question`: what waits for the person stands in the place of the words. `more`: how many wait behind it. */
  setWords(said: TalkWords, question: TalkQuestion | null, more: number, line: TalkLine): void {
    const large = question ? (question.sentence ?? '') : said.news === 'heard' ? said.heard : said.said;
    const heard = question === null && said.news === 'heard';
    const cssClasses = [
      CSS.talkWords,
      `is-${question ? 'middle' : said.size}`,
      ...(heard ? [CSS.bubbleUser, CSS.talkHeard] : []),
    ];
    if (cssClasses.join() !== this.#large.cssClasses.join()) this.#large.cssClasses = cssClasses;
    setText(this.#from, question?.title ?? '');
    setText(this.#large, large);
    setText(this.#small, question || heard ? '' : said.heard);
    this.#setCard(question);
    setText(
      this.#more,
      question && more > 0
        ? fmt(_n('{count} more question waits', '{count} more questions wait', more), { count: more })
        : '',
    );
    this.#line = line;
    setText(this.#note, line.text);
    this.#button.visible = line.button !== null;
    if (line.button) this.#button.label = line.button === 'stop' ? _('Stop') : _('Send again');
    this.#makeRoom();
  }

  /** The same card as long as the same question waits: an answer half typed into it stays. */
  #setCard(question: TalkQuestion | null): void {
    if (question?.id === this.#question) return;
    this.#question = question?.id ?? null;
    this.#card.child = question?.card ?? null;
    this.#card.visible = question !== null;
    if (question) this.scroller.vadjustment.value = 0;
  }

  #makeRoomSoon(): void {
    // Not inside the layout that has just said how tall it is.
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => (this.#makeRoom(), GLib.SOURCE_REMOVE));
  }

  /** On a phone the host's widget gives way to a question and to the entry; the control stays. */
  #makeRoom(): void {
    const needed = this.#question !== null || this.#typing.visible;
    const height = this.widget.get_height();
    const show = this.#below.child !== null && (!needed || height >= ROOMY_PX);
    if (this.#below.visible !== show) this.#below.visible = show;
  }

  announce(sentence: string): void {
    if (this.widget.get_mapped()) this.#talk.announce(sentence, Gtk.AccessibleAnnouncementPriority.MEDIUM);
  }

  /** To the control: a switch to this view must not leave the focus on what has gone. */
  grabFocus(): void {
    this.#talk.grab_focus();
  }

  // ─── the entry ───────────────────────────────────────────────────────────────────────────────

  get text(): string {
    return this.#entry.text.trim();
  }

  get typing(): boolean {
    return this.#typing.visible;
  }

  setTyping(on: boolean): void {
    if (on === this.#typing.visible) {
      if (on) this.#entry.grab_focus_without_selecting();
      return;
    }
    if (!on) this.#keyboard.grab_focus();
    this.#typing.visible = on;
    this.#makeRoom();
    if (on) this.#entry.grab_focus_without_selecting();
  }

  /** Words that come back (a message that could not go out, a dictation to read first). Never sends. */
  putBack(text: string): void {
    this.#entry.text = [this.text, text.replaceAll(/\s*\n\s*/g, ' ').trim()].filter(Boolean).join(' ');
    this.setTyping(true);
    this.#entry.set_position(-1);
  }

  /** Take the entry's text away with it. */
  takeText(): string {
    const { text } = this;
    this.#entry.text = '';
    return text;
  }

  #send(): void {
    if (this.text !== '') this.#handlers.onWrite(this.takeText());
  }

  /** For the headless probe. */
  get parts() {
    return {
      talk: this.#talk,
      disc: this.#disc,
      state: this.#state,
      tap: this.#tap,
      large: this.#large,
      small: this.#small,
      card: this.#card,
      note: this.#note,
      button: this.#button,
      entry: this.#entry,
      below: this.#below,
    };
  }
}
