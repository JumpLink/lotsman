/**
 * A chat's two faces: its text, as ever, and the talk view (`talk-view.ts`), for a host that asked for one.
 *
 * **Switching changes what is drawn and nothing else.** The conversation, the turn, the queue and the questions belong
 * to the chat and go on, so a switch in the middle of a sentence cuts nothing off.
 *
 * **Without the option nothing of this is built**, and the chat's tree is the one of `chat.blp`.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import type GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';

import { _, talkControl, talkWords, type TalkFacts, type TalkWordsInput } from '@lotsman/core';

import { CSS } from './css.ts';
import type { KeyboardInsetTargets } from './keyboard-inset.ts';
import { TalkView, type TalkHandlers, type TalkLine, type TalkQuestion } from './talk-view.ts';

/** Which side of the chat is shown. */
export type ChatFace = 'text' | 'talk';

/** `LotsmanChatOptions.talkView`. */
export interface TalkViewOptions {
  /** The face the chat opens with. Absent: `talk`. */
  readonly face?: ChatFace;
  /**
   * Another face is shown. `chosen`: by the person, so a host may remember it. Otherwise the chat needed the text, or
   * went back from it. What an on-screen keyboard has to move changes with it (`keyboardTargets`).
   */
  readonly onFace?: (face: ChatFace, chosen: boolean) => void;
  /** Said before anything was. Absent: a sentence of Lotsman's. */
  readonly greeting?: string;
  /** The name of a symbolic icon for the control; it floats on the water. Absent: a microphone. */
  readonly icon?: string;
  /** A widget of the host's under the words. It gives way to a question and to the entry on a small screen. */
  readonly below?: Gtk.Widget;
  /** `false` for a message of the host's own, such as a notice: it is not shown as the person's words. */
  readonly person?: (text: string) => boolean;
}

/** A question as the chat knows it; its card is built only when it is shown. */
export interface TalkAsking {
  readonly id: string;
  readonly title: string | null;
  readonly sentence: string | null;
  readonly card: () => Gtk.Widget;
}

export interface TalkFaceParts extends Omit<TalkHandlers, 'onShowText'> {
  readonly toolbar: Adw.ToolbarView;
  /** The pages of the text face. */
  readonly pages: Gtk.Stack;
  /** The notices, the usage line and the composer. */
  readonly bars: Gtk.Box;
  /** Those of `bars` that are the text face's alone. */
  readonly textBars: readonly Gtk.Widget[];
  readonly facts: () => TalkFacts & { readonly canHold: boolean; readonly quiet: boolean };
  readonly words: () => Omit<TalkWordsInput, 'greeting' | 'person'>;
  readonly line: () => TalkLine;
  readonly questions: () => readonly TalkAsking[];
  /** The one the voice is at, or that a jump asked for. */
  readonly current: () => string | null;
  /** The text is on screen, or not: rows that nobody sees are not drawn. */
  readonly onText: (shown: boolean) => void;
  /** Words left in the talk view's entry go into the composer. */
  readonly onLeft: (text: string) => void;
}

/** Pages of the text face that stand for "nothing can be said here yet". */
const TEXT_ONLY = new Set(['closed', 'checking', 'no-agent', 'onboarding']);
/** A streaming answer is laid out this often at most. */
const WORDS_MS = 250;

export class TalkFace {
  readonly view: TalkView;
  /** In the text, the way to the talk view. */
  readonly switchButton: Gtk.Button;
  readonly #options: TalkViewOptions;
  readonly #parts: TalkFaceParts;
  readonly #faces = new Gtk.Stack({ vexpand: true, hhomogeneous: false, vhomogeneous: false });
  /** What is wanted; the page may allow only the text. */
  #wanted: ChatFace;
  #shown: ChatFace = 'text';
  #timer = 0;
  readonly #rooted: number;
  #drawnAt = 0;
  /** The host's word on whether anybody can see it. */
  #hostSees = true;
  #window: { readonly object: GObject.Object; readonly id: number } | null = null;
  /** Something changed while nobody saw it. */
  #owed = false;
  #sentences = '';

  constructor(options: TalkViewOptions, parts: TalkFaceParts) {
    this.#options = options;
    this.#parts = parts;
    this.#wanted = options.face ?? 'talk';
    this.view = new TalkView(
      { ...parts, onShowText: () => this.show('text', true) },
      options.icon,
      options.below,
    );
    parts.toolbar.content = null as unknown as Gtk.Widget;
    this.#faces.add_named(parts.pages, 'text');
    this.#faces.add_named(this.view.widget, 'talk');
    parts.toolbar.content = this.#faces;

    this.switchButton = new Gtk.Button({
      child: new Adw.ButtonContent({ iconName: 'view-fullscreen-symbolic', label: _('Large view') }),
      tooltipText: _('Show what was said last in large type, with one large button to talk'),
      cssClasses: ['flat', CSS.talkSwitch],
      hexpand: true,
      halign: Gtk.Align.END,
      valign: Gtk.Align.CENTER,
    });
    this.switchButton.connect('clicked', () => this.show('talk', true));

    parts.pages.connect('notify::visible-child-name', () => this.#apply(false));
    this.#rooted = this.#faces.connect('notify::root', () => this.#watchWindow());
    this.#faces.connect('map', () => this.#sight());
    this.#faces.connect('unmap', () => this.#sight());
    this.#apply(false);
  }

  get shown(): ChatFace {
    return this.#shown;
  }

  /** What is shown as soon as the page of the text allows it. */
  get wanted(): ChatFace {
    return this.#wanted;
  }

  show(face: ChatFace, chosen: boolean): void {
    this.#wanted = face;
    this.#apply(chosen);
  }

  /** The host knows better than the toolkit whether anybody can see it: the screen is locked, say. */
  setSeen(seen: boolean): void {
    this.#hostSees = seen;
    this.#sight();
  }

  get keyboardTargets(): KeyboardInsetTargets {
    return { bottom: this.view.bottom, scroller: this.view.scroller };
  }

  /** The state moved: the control at once, the words soon. */
  render(): void {
    if (!this.#draws()) return;
    this.#control();
    if (this.#timer) return;
    const wait = Math.max(0, WORDS_MS - (GLib.get_monotonic_time() / 1000 - this.#drawnAt));
    this.#timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, Math.ceil(wait), () => {
      this.#timer = 0;
      this.#words();
      return GLib.SOURCE_REMOVE;
    });
  }

  setLevel(rms: number): void {
    if (this.#shown === 'talk') this.view.setLevel(rms);
  }

  dispose(): void {
    if (this.#timer) GLib.source_remove(this.#timer);
    this.#timer = 0;
    this.#faces.disconnect(this.#rooted);
    this.#leaveWindow();
  }

  #apply(chosen: boolean): void {
    const { bars, textBars, toolbar, pages } = this.#parts;
    const only = TEXT_ONLY.has(pages.visibleChildName ?? '');
    const face = only ? 'text' : this.#wanted;
    this.switchButton.visible = !only;
    if (face === this.#shown) return;
    this.#shown = face;
    const talk = face === 'talk';
    if (!talk) {
      const left = this.view.takeText();
      this.view.setTyping(false);
      if (left !== '') this.#parts.onLeft(left);
    }
    for (const bar of textBars) bar.visible = !talk;
    // Over the talk view a notice comes from above: from below it would push the control up.
    toolbar.remove(bars);
    if (talk) toolbar.add_top_bar(bars);
    else toolbar.add_bottom_bar(bars);
    this.#parts.onText(!talk);
    // Else GTK moves the focus from the pressed button to a message, which marks all of its text.
    const root = this.#faces.get_root();
    if (chosen && root instanceof Gtk.Window) root.set_focus(null);
    this.#faces.visibleChildName = face;
    if (talk) {
      this.#control();
      this.#words();
    }
    if (chosen) (talk ? this.view : { grabFocus: () => this.switchButton.grab_focus() }).grabFocus();
    this.#options.onFace?.(face, chosen);
  }

  #watchWindow(): void {
    this.#leaveWindow();
    const root = this.#faces.get_root();
    if (root instanceof Gtk.Window)
      this.#window = { object: root, id: root.connect('notify::suspended', () => this.#sight()) };
    this.#sight();
  }

  #leaveWindow(): void {
    if (this.#window) this.#window.object.disconnect(this.#window.id);
    this.#window = null;
  }

  get #seen(): boolean {
    const root = this.#faces.get_root();
    return this.#hostSees && this.#faces.get_mapped() && !(root instanceof Gtk.Window && root.suspended);
  }

  #sight(): void {
    const seen = this.#seen;
    this.view.setSeen(seen);
    if (!seen || !this.#owed) return;
    this.#owed = false;
    this.render();
  }

  /** Whether a change is worth a redraw now; else it is owed until somebody looks. */
  #draws(): boolean {
    if (this.#shown !== 'talk') return false;
    if (this.#seen) return true;
    this.#owed = true;
    return false;
  }

  #control(): void {
    const { canHold, quiet, ...facts } = this.#parts.facts();
    this.view.setControl(talkControl(facts), canHold, quiet);
  }

  #words(): void {
    this.#drawnAt = GLib.get_monotonic_time() / 1000;
    const input = this.#parts.words();
    const said = talkWords({
      ...input,
      greeting: this.#options.greeting ?? _('What can I do for you?'),
      ...(this.#options.person ? { person: this.#options.person } : {}),
    });
    const waiting = this.#parts.questions();
    const current = this.#parts.current();
    const asked = waiting.find(({ id }) => id === current) ?? waiting[0] ?? null;
    const line = this.#parts.line();
    this.view.setWords(
      said,
      asked && this.#drawn(asked),
      Math.max(0, waiting.length - 1),
      said.failed && line.button === null ? { ...line, button: 'again' } : line,
    );
    this.#tell(asked ? null : said.news === 'said' && !input.busy ? said.said : null);
  }

  /** The question with its card, and the same card as long as it is the same question. */
  #asked: TalkQuestion | null = null;
  #drawn(asking: TalkAsking): TalkQuestion {
    if (this.#asked?.id !== asking.id) this.#asked = { ...asking, card: asking.card() };
    return this.#asked;
  }

  /** An answer that no voice reads is told to a screen reader, whole and once. */
  #tell(answer: string | null): void {
    if (answer === null || answer === this.#sentences) return;
    const first = this.#sentences === '';
    this.#sentences = answer;
    if (!first && !this.#parts.facts().quiet) this.view.announce(answer);
  }
}
