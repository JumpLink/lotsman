/**
 * Has the person finished, or are they only thinking? (ADR 0010, "Silence, the warning and the end
 * of a turn", point 6.)
 *
 * The recogniser reports an endpoint after a fixed silence. That silence cannot tell "Der
 * Freihandmodus ist … an" from "Der Freihandmodus ist an": both go quiet after "ist". What differs is
 * the text, so this reads it: a fragment that ends on a word that cannot end a sentence is waited
 * on much longer than one that could stand alone, and a closed answer ("ja", "stop") is not waited
 * on at all. The wait itself, and the merging of what is said during it, are `hands-free.ts`.
 *
 * **A word list, not a model.** It is wrong sometimes, and the price of being wrong is bounded on
 * both sides: a finished sentence taken for an open one is sent a few seconds late, an open one
 * taken for finished still waits the shorter grace, in which a continuation merges.
 *
 * **Punctuation is not evidence.** The streaming model closes every fragment with a full stop,
 * wherever it was cut ("Der Feuermodus ist."), so a final `.`, `?` or `!` says nothing. A comma, a
 * colon or a dash at the end does: the model wrote that it expects more.
 *
 * Pure: no `gi://`, no clock.
 */

/** How long hands-free waits before it takes an utterance for finished; a person's setting. */
export type Patience = 'short' | 'normal' | 'long';

export const PATIENCES: readonly Patience[] = ['short', 'normal', 'long'];

/** Patient by default: the owner asked for the wait, and a late send costs less than a split one. */
export const DEFAULT_PATIENCE: Patience = 'normal';

export function isPatience(value: unknown): value is Patience {
  return value === 'short' || value === 'normal' || value === 'long';
}

export interface PatienceTimes {
  /** Silence after the last word at which the recogniser reports the endpoint, in ms. */
  readonly silenceMs: number;
  /** What a fragment that looks finished waits on top, in ms of audio. */
  readonly finishedMs: number;
  /** What a fragment that looks unfinished waits on top, in ms of audio. */
  readonly unfinishedMs: number;
}

/**
 * From the last word to the send: a closed answer `silenceMs`, a finished sentence
 * `silenceMs + finishedMs`, an open fragment `silenceMs + unfinishedMs`.
 *
 * | | answer | finished | unfinished |
 * |---|---|---|---|
 * | short | 1.2 s | 1.5 s | 3.0 s |
 * | normal | 1.5 s | 2.5 s | 5.0 s |
 * | long | 1.8 s | 4.0 s | 8.0 s |
 *
 * Until 2026-12-12 every utterance was sent after a flat 1.8 s.
 */
const TIMES: Readonly<Record<Patience, PatienceTimes>> = {
  short: { silenceMs: 1200, finishedMs: 300, unfinishedMs: 1800 },
  normal: { silenceMs: 1500, finishedMs: 1000, unfinishedMs: 3500 },
  long: { silenceMs: 1800, finishedMs: 2200, unfinishedMs: 6200 },
};

export function patienceTimes(patience: Patience): PatienceTimes {
  return TIMES[patience];
}

/** The shortest silence a recogniser is ever asked to end an utterance at. */
export const MIN_END_OF_TURN_MS = TIMES.short.silenceMs;

/**
 * `answer`: a closed reply that needs no wait. `finished`: could stand alone. `unfinished`: ends on
 * something a sentence does not end on.
 */
export type TurnEnd = 'answer' | 'finished' | 'unfinished';

export type TurnLanguage = 'de' | 'en';

interface Lexicon {
  /** Words a whole short reply may consist of. */
  readonly answers: ReadonlySet<string>;
  /** Words that cannot end a sentence: articles, conjunctions, prepositions that are no verb prefix. */
  readonly open: ReadonlySet<string>;
  /**
   * Copulas, auxiliaries and modals. They end a subordinate clause ("…, wo das ist", "what it is")
   * and nothing else, so they count as open only where no `subordinators` word came before.
   */
  readonly verbs: ReadonlySet<string>;
  readonly subordinators: ReadonlySet<string>;
  /**
   * Words that do end a sentence here although another language lists them as open: German "an"
   * ("Mach das Licht an") is the English article, German "was" ("Weißt du was") the English copula.
   */
  readonly closers: ReadonlySet<string>;
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter((w) => w !== ''));

const LEXICONS: Readonly<Record<TurnLanguage, Lexicon>> = {
  de: {
    answers: words(
      'ja nein doch jo nee nö stopp stop halt ok okay genau richtig stimmt falsch danke bitte gerne klar ' +
        'alles weiter abbrechen fertig gut super passt',
    ),
    // No separable verb prefix is in here (an, auf, aus, ein, mit, zu, vor, nach, ab, bei, um): "Hör
    // auf" and "Schalt es ein" are whole sentences. Nor "das" ("Was ist das").
    open: words(
      'der die den dem des eine einen einem einer eines kein keine keinen keinem keiner ' +
        'mein meine meinen meinem meiner dein deine deinen deinem deiner seine seinen seinem seiner ' +
        'ihre ihren ihrem unser unsere unseren unserem euer eure ' +
        'und oder aber denn sondern sowie sowohl dass weil wenn ob obwohl damit sodass falls bevor nachdem ' +
        'während sobald solange ' +
        'in im am vom zum zur beim für von ohne gegen wegen seit bis als ins ans aufs ' +
        'äh ähm ehm öhm hm hmm mh also',
    ),
    verbs: words(
      'ist sind war waren bin bist seid wird wurde wäre hat habe hast hatte hätte ' +
        'kann kannst muss musst soll sollst will willst möchte möchtest würde würdest könnte sollte ' +
        'müsste darf',
    ),
    subordinators: words(
      'dass ob weil wenn wo wie was wer wen wem warum wieso weshalb wann welche welcher welches welchen ' +
        'obwohl damit falls bevor nachdem während bis seit sobald solange als',
    ),
    closers: words('an was'),
  },
  en: {
    answers: words(
      'yes no yeah yep nope stop ok okay right correct wrong thanks please sure cancel continue done ' +
        'good fine go on',
    ),
    // Almost no preposition: English ends sentences on them ("turn it on", "what is it for").
    open: words('the a an and or but because if of to my your their our um uh erm hmm'),
    verbs: words('is are was were am'),
    subordinators: words('that what where who why how when whether if because which'),
    closers: words('in'),
  },
};

const DEFAULT_LANGUAGES: readonly TurnLanguage[] = ['de', 'en'];

/** The longest reply that can be a closed answer, in words ("ja bitte gerne"). */
const ANSWER_MAX_WORDS = 3;

/** Trailing marks the streaming model sets at any cut, and quotes around them. */
const FINAL_MARKS = /[.!?…"'»«”“)\]]+$/u;
/** A mark at the very end that says more is coming. */
const OPEN_MARK = /[,;:\-–—]$/u;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((word) => word !== '');
}

/**
 * Does this fragment look finished? `languages` are the ones the person may be speaking; with both,
 * a word counts as open when either lists it and neither names it a closer.
 */
export function turnEnd(text: string, languages: readonly TurnLanguage[] = DEFAULT_LANGUAGES): TurnEnd {
  const trimmed = text.trim();
  const said = tokens(trimmed);
  const last = said[said.length - 1];
  if (last === undefined) return 'finished';
  const lexicons = (languages.length > 0 ? languages : DEFAULT_LANGUAGES).map((lang) => LEXICONS[lang]);
  if (OPEN_MARK.test(trimmed.replace(FINAL_MARKS, ''))) return 'unfinished';
  if (said.length <= ANSWER_MAX_WORDS && said.every((word) => lexicons.some((l) => l.answers.has(word))))
    return 'answer';
  if (lexicons.some((l) => l.closers.has(last))) return 'finished';
  if (lexicons.some((l) => l.open.has(last))) return 'unfinished';
  if (lexicons.some((l) => l.verbs.has(last))) {
    // "Was ist" is open; "wo das ist" is a clause that ends on its verb: the subordinator needs at
    // least one word between itself and that verb.
    const clause = said.slice(0, -2).some((word) => lexicons.some((l) => l.subordinators.has(word)));
    return clause ? 'finished' : 'unfinished';
  }
  return 'finished';
}

/** What a fragment waits after its endpoint before it is sent, in ms of audio. */
export function graceMs(end: TurnEnd, times: PatienceTimes): number {
  if (end === 'answer') return 0;
  return end === 'unfinished' ? times.unfinishedMs : times.finishedMs;
}

/**
 * One message out of a fragment and what was said after the pause. The full stop the model set at
 * the cut goes when the fragment was open or the continuation starts in lower case: the person went
 * on with the same sentence. Two sentences stay two.
 */
export function joinFragments(
  earlier: string,
  later: string,
  languages: readonly TurnLanguage[] = DEFAULT_LANGUAGES,
): string {
  const first = earlier.trim();
  const second = later.trim();
  if (first === '') return second;
  if (second === '') return first;
  const sameSentence = turnEnd(first, languages) === 'unfinished' || /^\p{Ll}/u.test(second);
  return `${sameSentence ? first.replace(/[.!?…]+$/u, '') : first} ${second}`;
}
