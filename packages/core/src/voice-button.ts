/**
 * The composer's voice button as a state machine: what a press, a release and an activation mean.
 *
 * **A tap switches, and only push to talk is held** (owner report 2026-12-10, ADR 0010 "The
 * microphone button", point 7). The button has two states. Microphone: push to talk is armed, a hold
 * records. A tap switches to the hands-free conversation **and that starts it**; the next tap ends
 * it and the microphone is back. Before, hands-free was a mode to select with a tap and then start
 * with a hold, the same gesture push to talk already uses for something else.
 *
 * **Nothing waits before recording starts.** `pressed` calls `talk.press` in the same call, whatever
 * the press turns out to be; the release classifies it (`isTap`) and a tap throws the recording away.
 *
 * **While a conversation is on, the press records nothing** and its release ends the conversation,
 * however long it was held: a hold has no second meaning there.
 *
 * **Nothing is remembered across runs.** Which state the button is in is whether a conversation
 * runs, and none runs at start-up: an app that opened the microphone because it did so yesterday
 * would be listening unasked.
 *
 * Pure: the ports are the host's, so every path runs in a test on GJS and on Node.
 */

import { isTap } from './hands-free.ts';

/** Push to talk, as the button drives it. */
export interface VoiceButtonTalk {
  /** The button went down: start recording now. */
  press(): void;
  /** It came up after a hold: transcribe. */
  release(): void;
  /** The press was a tap, or was taken away: drop the recording silently. Absent: `release`. */
  cancel?(): void;
  /**
   * The surface took the press away in mid-hold. Absent: `cancel`. Apart from `cancel` because a tap
   * is the person's own doing and says nothing, while a recording that was taken from them must.
   */
  interrupted?(): void;
  /**
   * The press started or met a model download instead of a recording. Its release, short or long,
   * is then `release` and switches nothing: `cancel` would stop the download the press began, and
   * the switch would start the conversation's own download beside it. Absent: never.
   */
  downloading?(): boolean;
}

/** The hands-free conversation, as the button drives it. */
export interface VoiceButtonConversation {
  /** A conversation is on or starting. */
  active(): boolean;
  /** Start it, or end it. */
  toggle(): void;
}

export interface VoiceButtonOptions {
  /** Absent: the host offers no push to talk, and the button is a plain tap. */
  readonly talk?: VoiceButtonTalk;
  /** Absent: the host offers no conversation, and a tap only drops its recording. */
  readonly conversation?: VoiceButtonConversation;
}

/** What the button stands for right now. */
export type VoiceButtonFace = 'talk' | 'conversation';

export class VoiceButton {
  readonly #talk: VoiceButtonTalk | undefined;
  readonly #conversation: VoiceButtonConversation | undefined;
  /** What the press under way began as; `null` with no press. Read at release, never re-derived. */
  #press: VoiceButtonFace | null = null;

  constructor(options: VoiceButtonOptions) {
    this.#talk = options.talk;
    this.#conversation = options.conversation;
  }

  /** The host offered neither: there is no voice button. */
  get offered(): boolean {
    return this.#talk !== undefined || this.#conversation !== undefined;
  }

  /** The pointer is reported as press and release; otherwise the button is a plain tap. */
  get holds(): boolean {
    return this.#talk !== undefined;
  }

  /** Both are offered, so a tap has something to switch to. */
  get switches(): boolean {
    return this.#talk !== undefined && this.#conversation !== undefined;
  }

  /** A press is under way. */
  get pressing(): boolean {
    return this.#press !== null;
  }

  /**
   * The microphone or the headset; `null` when nothing is offered. A press under way keeps the face
   * it began with, so the button does not change under the finger.
   */
  get face(): VoiceButtonFace | null {
    if (this.#press !== null) return this.#press;
    if (this.#conversation?.active() === true || this.#talk === undefined) {
      return this.#conversation ? 'conversation' : null;
    }
    return 'talk';
  }

  /** The button went down. */
  pressed(): void {
    if (this.#press !== null) return;
    const face = this.face;
    if (face === null) return;
    this.#press = face;
    if (face === 'talk') this.#talk?.press();
  }

  /** The button came up after `heldMs`. */
  released(heldMs: number): void {
    const press = this.#press;
    this.#press = null;
    if (press === null) return;
    if (press === 'conversation') {
      // The press meant "end it". One that ended by itself meanwhile (silence, an error) stays
      // ended: this release must not start the next conversation.
      this.setConversation(false);
      return;
    }
    if (!isTap(heldMs) || this.#talk?.downloading?.() === true) {
      this.#talk?.release();
      return;
    }
    this.#drop();
    this.#conversation?.toggle();
  }

  /** The press was taken away (the window lost it, the bar went): nothing is kept, nothing switches. */
  cancelled(): void {
    const press = this.#press;
    this.#press = null;
    if (press !== 'talk' || this.#talk?.downloading?.() === true) return;
    if (this.#talk?.interrupted) this.#talk.interrupted();
    else this.#drop();
  }

  /** Activated without a press: the keyboard, or the tap of a button that does not hold. */
  activated(): void {
    this.#conversation?.toggle();
  }

  /**
   * The same switch from somewhere else (the row in the options sheet): make the conversation `on`.
   * Nothing happens when it already is, so a row that mirrors the state cannot toggle it back.
   */
  setConversation(on: boolean): void {
    if (this.#conversation && this.#conversation.active() !== on) this.#conversation.toggle();
  }

  #drop(): void {
    if (this.#talk?.cancel) this.#talk.cancel();
    else this.#talk?.release();
  }
}
