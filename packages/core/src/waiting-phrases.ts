/**
 * What Lotsman says while an agent works in a conversation, so that it does not sound dead: little, and then
 * nothing (ADR 0061, point 1.3). Fixed sentences, no model.
 */

import { _ } from './i18n.ts';

export interface WaitingPhrase {
  /** How long nothing may have been said before this one, in ms. */
  readonly afterMs: number;
  readonly text: string;
}

export interface WaitingPhrases {
  /** Before the first sentence of the answer, counted from the person's message. */
  readonly first: readonly WaitingPhrase[];
  /** Once in the turn, also after the agent has said what it is about to do. */
  readonly long: WaitingPhrase;
}

/** The first one is said only after a second: before a quick answer it would cost half a second itself. */
export function waitingPhrases(): WaitingPhrases {
  return {
    first: [
      { afterMs: 1000, text: _('Mmh…') },
      { afterMs: 4000, text: _('One moment.') },
    ],
    long: { afterMs: 20_000, text: _('I am still working on it.') },
  };
}
