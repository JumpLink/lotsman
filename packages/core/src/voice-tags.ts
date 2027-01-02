/**
 * Expression tags, `[laughs]` or `[emotion=happy]`: directions in square brackets that some voices act on instead
 * of reading them (ADR 0069, point 11).
 *
 * **A closed list per model.** The agent may use what is named here and nothing else, and only while the voice that
 * will speak knows it. Left out are sounds without a speaker, accents, and whatever the vendor calls experimental.
 *
 * **On record apart from the words.** `VoiceTagFilter` takes them out of the streamed answer: what is shown, copied,
 * searched and sent on has none, and only the voice gets them (`TranscriptEntry.spoken`). Everything else in square
 * brackets is text: a link, a citation, `[x]`, code.
 */

/** What one voice knows, and how the agent should use it. */
export interface VoiceTags {
  readonly tags: readonly string[];
  /** A sentence longer than this is said without its tag. */
  readonly longestSentence?: number;
}

/** Eleven v3 and v4, all sizes. In the vendor's list of stable ones, and of use to an assistant. */
export const ELEVENLABS_TAGS: VoiceTags = {
  tags: [
    '[laughs]',
    '[chuckles]',
    '[sighs]',
    '[whispers]',
    '[curious]',
    '[excited]',
    '[surprised]',
    '[thoughtful]',
  ],
};

/**
 * Voxtral TTS 3. "A tag before a long sentence can end the audio early, at a comma", says the vendor without a
 * number: a lost half of an answer is worse than a flat one, so only short sentences keep theirs.
 */
export const VOXTRAL_TAGS: VoiceTags = {
  tags: [
    '[chuckle]',
    '[laugh]',
    '[sigh]',
    '[emotion=happy]',
    '[emotion=excited]',
    '[emotion=surprised]',
    '[emotion=curious]',
    '[emotion=apologetic]',
  ],
  longestSentence: 80,
};

const ALL = new Set([...ELEVENLABS_TAGS.tags, ...VOXTRAL_TAGS.tags]);
const LONGEST = Math.max(...[...ALL].map((tag) => tag.length));
/** After one of these a tag stands at the beginning of something, and the space behind it goes with the tag. */
const OPENS = '[\\s„“"\'(«»]';
/** Not a tag when an address follows: then it is a link that happens to be called so. */
const NAMES = `\\[(?:${[...ALL].map((tag) => tag.slice(1, -1)).join('|')})\\](?![(:])`;
const TAG = new RegExp(NAMES, 'gi');
const LEADING_TAG = new RegExp(`(^|${OPENS})${NAMES} ?`, 'gi');

const OPENING = new RegExp(OPENS);

const INTRO = 'The voice that reads this one reply acts on directions in square brackets.';

/** What the agent is told beside `VOICE_TURN_CONTEXT`. */
export function voiceTagContext({ tags }: VoiceTags): string {
  return [
    `${INTRO} You may use these, spelled exactly so and in English whatever language you speak: ${tags.join(' ')}.`,
    'Put one directly before the sentence it is for, and only where the feeling is real: most replies need none, and no reply needs more than one.',
    'Use no other direction, and never one that stands for the answer.',
  ].join(' ');
}

/** Whether a turn's context allows tags, so that they have to be taken out of the answer. */
export const allowsVoiceTags = (context: string): boolean => context.includes(INTRO);

/** `text` without any tag of any voice. */
export function withoutVoiceTags(text: string): string {
  const words = text.replace(LEADING_TAG, '$1').replace(TAG, '');
  return words === text
    ? text
    : words
        .replace(/ {2,}/g, ' ')
        .replace(/ +([,.;:!?])/g, '$1')
        .trim();
}

/**
 * One sentence as the voice gets it. What it does not know loses its brackets when it is no tag at all ("[1]", a
 * title "[WIP] …"), for such a voice takes every bracket for a direction.
 */
export function tagsFor(sentence: string, known: VoiceTags | null): string {
  if (!sentence.includes('[')) return sentence;
  const plain = withoutVoiceTags(sentence);
  if (known === null) return plain;
  if (plain.length > (known.longestSentence ?? Infinity)) return bare(plain);
  const allowed = new Set(known.tags);
  return bare(
    sentence.replace(TAG, (tag) => (allowed.has(tag.toLowerCase()) ? `\u0001${tag.slice(1, -1)}\u0002` : '')),
  )
    .replace(/\u0001/g, '[')
    .replace(/\u0002/g, ']')
    .replace(/ {2,}/g, ' ')
    .trim();
}

const bare = (text: string): string => text.replace(/[[\]]/g, '');

/** A piece of an answer: what is shown, and what the voice gets when that is something else. */
export interface FilteredText {
  readonly text: string;
  readonly spoken?: string;
}

/**
 * Takes the tags out of one streamed message. Only what may still become a tag is held back, a few characters
 * ("[lau"); text in backticks is code and goes through.
 */
export class VoiceTagFilter {
  #held = '';
  /** Tags that were taken out and have no words behind them yet. */
  #tags = '';
  #inCode = false;
  /** Whether what comes next begins something: the line, a word, a quotation. */
  #opens = true;

  feed(delta: string): FilteredText | null {
    return this.#take(this.#held + delta, false);
  }

  /** The message is over: what looked like the beginning of a tag was none. A tag with no words after it is dropped. */
  end(): FilteredText | null {
    const rest = this.#take(this.#held, true);
    this.#tags = '';
    this.#inCode = false;
    this.#opens = true;
    return rest;
  }

  #take(input: string, over: boolean): FilteredText | null {
    this.#held = '';
    let text = '';
    let spoken = this.#tags;
    for (let at = 0; at < input.length;) {
      const char = input[at]!;
      if (char === '[' && !this.#inCode) {
        const close = input.indexOf(']', at);
        const head = input.slice(at, close < 0 ? undefined : close + 1).toLowerCase();
        const next = close < 0 ? undefined : input[close + 1];
        const open = close < 0 && head.length < LONGEST && [...ALL].some((tag) => tag.startsWith(head));
        // The next character tells a tag from a link of that name.
        if (!over && (open || (ALL.has(head) && next === undefined))) {
          this.#held = input.slice(at);
          break;
        }
        if (ALL.has(head) && !(next !== undefined && '(:'.includes(next))) {
          spoken += `${input.slice(at, close + 1)} `;
          at = close + 1;
          // "That is funny [laughs]."
          if (next !== undefined && ',.;!?'.includes(next)) text = text.replace(/ $/, '');
          if (this.#opens && input[at] === ' ') at++;
          continue;
        }
      }
      if (char === '`') this.#inCode = !this.#inCode;
      this.#opens = OPENING.test(char);
      text += char;
      spoken += char;
      at++;
    }
    if (text === '') {
      this.#tags = spoken;
      return null;
    }
    this.#tags = '';
    return spoken === text ? { text } : { text, spoken };
  }
}
