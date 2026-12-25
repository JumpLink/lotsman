/**
 * The safety net behind the echo handling of hands-free: is this recognised text Lotsman's own voice,
 * heard back through the microphone? (ADR 0010, "Lotsman's own voice", point 2.)
 *
 * The microphone logic keeps the voice out by time (`hands-free.ts`). This compares the words, for
 * the case time missed: an utterance that arrives during or shortly after read-aloud and repeats what
 * was just spoken is dropped, never sent. Owner report 2026-12-12, phone speaker, four answers in a
 * row came back as messages: "…ohne auf die Pause zu warten." as "ohne auf die Post zu warten.",
 * "…als deine Eingabe versteht." as "abe verstehen.".
 *
 * What an echo looks like in those reports, and so what the rule is:
 *
 * - **a run of the spoken words in their order**, with single words misheard ("Post" for "Pause",
 *   "Kopfhören" for "Kopfhörer") and the first one clipped ("abe" for "Eingabe");
 * - **the shorter, the stricter**, because a person answers with words of the question ("Den
 *   Kopfhörer."): three words or more may match anywhere in what was spoken, two only at the end of
 *   a sentence, a single word only when it is a whole spoken sentence ("Echo.");
 * - one word in five may be wrong, so three or four words must all match: "Ja, den Kopfhörer." is the
 *   person, because nobody said "ja".
 *
 * **The price**: a reply that is exactly the last two words of a spoken sentence ("Den Kopfhörer."
 * after "…oder den Kopfhörer?"), or three and more of its words in a row, is taken for the echo
 * within `ECHO_NET_MS`. The person sees that it was ignored and says it again, or differently.
 *
 * Pure text, no clock: the caller decides when a comparison is due (`ECHO_NET_MS`).
 */

/** How long after Lotsman's voice ended an utterance is still compared with what it said. */
export const ECHO_NET_MS = 5000;
/** Sentences of its own that read-aloud remembers for the comparison. */
export const ECHO_NET_SENTENCES = 12;

/** Lowercase words without punctuation; letters and digits of any script stay. */
export function echoTokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== '');
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_unused, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}

/** The same word as the recogniser may have heard it: equal, or a few letters off in a long word. */
function sameWord(heard: string, spoken: string): boolean {
  if (heard === spoken) return true;
  const longer = Math.max(heard.length, spoken.length);
  if (longer < 5) return false;
  return editDistance(heard, spoken) <= Math.floor(longer / 4);
}

/** A first word whose beginning the microphone missed: the end of the spoken one, three letters or more. */
function clipped(heard: string, spoken: string): boolean {
  return heard.length >= 3 && heard.length < spoken.length && spoken.endsWith(heard);
}

/**
 * The fewest wrong words when `heard` is laid over a run of `spoken` that ends at `end` (exclusive),
 * or anywhere when `end` is absent. Words may be swapped, missing or extra, each counts one.
 */
function mismatches(
  heard: readonly string[],
  spoken: readonly string[],
  end?: number,
  clipping = true,
): number {
  // Sellers: row i is the cost of matching the first i heard words against a run ending at column j.
  let previous = new Array<number>(spoken.length + 1).fill(0);
  for (let i = 1; i <= heard.length; i++) {
    const row = [i];
    for (let j = 1; j <= spoken.length; j++) {
      const word = heard[i - 1] ?? '';
      const against = spoken[j - 1] ?? '';
      const same = sameWord(word, against) || (clipping && i === 1 && clipped(word, against));
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (same ? 0 : 1),
        // Two words written as one: "laut sagen" comes back as "Lautsagen".
        j > 1 && word === (spoken[j - 2] ?? '') + against ? (previous[j - 2] ?? 0) : Number.POSITIVE_INFINITY,
      );
    }
    previous = row;
  }
  if (end !== undefined) return previous[end] ?? heard.length;
  return Math.min(...previous);
}

/**
 * Whether `heard` is an echo of what was `spoken` (sentences, oldest first). The rule is in the file
 * comment. `''` and an empty `spoken` are never an echo.
 */
export function isEcho(heard: string, spoken: readonly string[]): boolean {
  const words = echoTokens(heard);
  if (words.length === 0) return false;
  const sentences = spoken.map(echoTokens).filter((sentence) => sentence.length > 0);
  if (sentences.length === 0) return false;
  if (words.length === 1) {
    const word = words[0] ?? '';
    return sentences.some((sentence) => sentence.length === 1 && sameWord(word, sentence[0] ?? ''));
  }
  if (words.length === 2) {
    return sentences.some((sentence) => mismatches(words, sentence, sentence.length) === 0);
  }
  // An echo runs across sentence ends, so the comparison is against everything said, in order.
  return mismatches(words, sentences.flat()) <= Math.floor(words.length / 5);
}

/**
 * What the person said, out of a text that starts with Lotsman's own words: talking over the voice, the
 * microphone first hears what the echo canceller left of it ("Ich habe mir die drei Sitzungen. Nein,
 * die andere…"). The longest start that repeats the voice is cut. Its last words must match exactly, or
 * the one wrong word a long echo may have would swallow the person's first.
 */
export function withoutEchoPrefix(heard: string, spoken: readonly string[]): string {
  const raw = heard.split(/\s+/).filter((word) => word !== '');
  for (let length = raw.length; length > 0; length--) {
    const start = raw.slice(0, length).join(' ');
    if (!isEchoWhileSpeaking(start, spoken)) continue;
    if (echoTokens(start).length > 4 && !isEcho(start, spoken)) continue;
    return raw.slice(length).join(' ');
  }
  return heard.trim();
}

/**
 * The same question while the voice is still running, for the barge-in rule: do the last words the
 * recogniser made of the microphone repeat what is being spoken? Then they are the canceller's
 * residue, and nobody is talking over the voice. Looser than `isEcho` for one or two words, because
 * a word heard *during* the voice that the voice is saying is far more likely its echo than a reply.
 */
export function isEchoWhileSpeaking(heard: string, spoken: readonly string[]): boolean {
  const words = echoTokens(heard).slice(-4);
  if (words.length === 0) return false;
  const said = spoken.flatMap(echoTokens);
  if (said.length === 0) return false;
  // A single word is taken whole: "halt" is not the end of "Inhalt" when it is all that was said.
  return mismatches(words, said, undefined, words.length > 1) === 0;
}
