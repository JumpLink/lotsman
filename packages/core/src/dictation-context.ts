/**
 * What the agent is told about a message that was dictated with push to talk (ADR 0010, "The
 * microphone button", point 13).
 *
 * A dictation reached the agent like typed text, and the agent took a misheard word at its word:
 * recognition swaps similar-sounding words and stumbles where a sentence mixes languages. This
 * sentence goes in front of the person's words in `session/prompt`, like the conversation's
 * `VOICE_TURN_CONTEXT`, and is never recorded as their message. It says nothing about the reply:
 * that one is read on screen, not spoken. For the agent, so in English.
 */

import { echoTokens } from './echo-net.ts';

export const DICTATED_TURN_CONTEXT = [
  'This message was dictated and transcribed by speech recognition; it may contain recognition errors:',
  'wrong or similar-sounding words, also where two languages are mixed.',
  'If a word does not fit, consider what was probably said, and ask when you are unsure instead of guessing.',
].join(' ');

/**
 * Whether a message sent from the entry still counts as dictated: `dictated` are the dictations
 * that went into the entry since it was last empty.
 *
 * **Kept when at least half of the sent words are recognised words left as they were.** A person
 * who took a dictation into the entry and corrected a name has read it, but only the place they
 * touched; the rest is still what the recogniser heard. A message they rewrote, or a typed one with
 * a few dictated words in it, is theirs. Words are compared without case and punctuation, each
 * dictated word counts once.
 */
export function stillDictated(sent: string, dictated: readonly string[]): boolean {
  const words = echoTokens(sent);
  if (words.length === 0 || dictated.length === 0) return false;
  const left = new Map<string, number>();
  for (const word of dictated.flatMap(echoTokens)) left.set(word, (left.get(word) ?? 0) + 1);
  let kept = 0;
  for (const word of words) {
    const count = left.get(word) ?? 0;
    if (count === 0) continue;
    left.set(word, count - 1);
    kept++;
  }
  return kept * 2 >= words.length;
}

/**
 * The dictations in the entry that were not sent yet: what `stillDictated` compares a sent message
 * with, so a dictation corrected by hand is still announced as one.
 */
export interface DictationDraft {
  /** A dictation went into the entry. */
  add(text: string): void;
  /**
   * The entry is empty: it holds no dictation any more. Without this a person who deleted a
   * dictation and typed the same sentence would send a typed message marked as dictated.
   */
  emptied(): void;
  /**
   * The entry is sent as `message`: whether it still counts as dictated. `heard` is what a
   * conversation heard and appended to it, a dictation of its own. Forgets the draft.
   */
  sent(message: string, heard?: string): boolean;
}

export function dictationDraft(): DictationDraft {
  let parts: string[] = [];
  return {
    add: (text) => void parts.push(text),
    emptied: () => void (parts = []),
    sent: (message, heard = '') => {
      const drafted = parts;
      parts = [];
      return stillDictated(message, heard === '' ? drafted : [...drafted, heard]);
    },
  };
}
