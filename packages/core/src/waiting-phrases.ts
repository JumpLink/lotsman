/**
 * What Lotsman says while an agent works in a conversation, so that it does not sound dead: little, and then
 * nothing (ADR 0061, point 1.3). Fixed sentences, no model.
 *
 * **Words, no "Mmh…".** A voice reads a sound like that the same way every time, and some voices read it as letters.
 */

import { _, N_ } from './i18n.ts';

export interface WaitingPhrase {
  /** How long nothing may have been said before this one, in ms. */
  readonly afterMs: number;
  /** Chosen when it is said, so that one nobody heard is not spent. */
  readonly text: () => string;
}

export interface WaitingPhrases {
  /** Before the first sentence of the answer, counted from the person's message. */
  readonly first: readonly WaitingPhrase[];
  /** Once in the turn, also after the agent has said what it is about to do. */
  readonly long: WaitingPhrase;
}

/** Most answers begin before this: whoever hears one often waits no longer for a person either. */
const SHORT_MS = 2500;
const WAIT_MS = 8000;
const LONG_MS = 20_000;

const SHORT = [N_('Let me see.'), N_('Let me think.'), N_('Let me have a look.')];
const WAIT = [N_('One moment.'), N_('This takes a moment.'), N_('I need a little longer.')];
const LONG = [
  N_('I am still working on it.'),
  N_('I am not done yet.'),
  N_('It takes longer, I am still on it.'),
];

/** The waiting phrases of one chat: it remembers what it said last, so that nothing comes twice running. */
export class WaitingWords {
  readonly #random: () => number;
  readonly #last = new Map<readonly string[], string>();
  #shortInTurn = false;

  constructor(random: () => number = Math.random) {
    this.#random = random;
  }

  /**
   * The phrases of a turn that begins now. Never a short one in two turns running: with a slow model every answer
   * would begin with one. Without `fillers` only the one after 20 s is left: that is no filler but news, for
   * nobody who listens without looking can tell work from a breakdown.
   */
  turn(fillers = true): WaitingPhrases {
    const rest = this.#shortInTurn;
    this.#shortInTurn = false;
    const short = { afterMs: SHORT_MS, text: () => ((this.#shortInTurn = true), this.#pick(SHORT)) };
    const wait = { afterMs: WAIT_MS, text: () => this.#pick(WAIT) };
    return {
      first: fillers ? (rest ? [wait] : [short, wait]) : [],
      long: { afterMs: LONG_MS, text: () => this.#pick(LONG) },
    };
  }

  #pick(from: readonly string[]): string {
    const others = from.filter((one) => one !== this.#last.get(from));
    const text = others[Math.floor(this.#random() * others.length)]!;
    this.#last.set(from, text);
    return _(text);
  }
}
