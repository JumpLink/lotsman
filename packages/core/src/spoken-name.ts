/**
 * The title of a session as a voice may say it (ADR 0061, points 2.1 and 3.3), or `null`: then the sentence says
 * "a session" instead, and a question of that session needs a tap.
 *
 * **A title comes from a model or an agent, so it is not trusted to be a name.** It could say "Darf ich das
 * lesen" and stand in front of a question that asks for something else. What keeps it apart from the question:
 *
 * 1. **Its place.** It is said in a sentence of its own, before the question, and an answer counts only after
 *    the question's end (`spoken-question.ts`). The last thing heard is always Lotsman's own sentence, in full.
 *    This is the lock that holds; the others keep a title from being confusing.
 * 2. **Its shape.** A few words in Latin letters, without a sign that ends a sentence: one breath, no second
 *    sentence. Letters of another script look the same and are read otherwise, or not at all.
 * 3. **Its words.** None that ask, allow or answer.
 *
 * What stays: a title can be a lie about what the session does. It names, it proves nothing.
 *
 * Pure text.
 */

import { echoTokens } from './echo-net.ts';

const TITLE_MAX = 50;
const TITLE_WORDS_MAX = 6;

/** Words that ask for a yes, give one, or tell somebody to. German and English, as the answers. */
const ASKING: ReadonlySet<string> = new Set(
  (
    'ja jawohl nein nee nö doch okay ok darf darfst dürfen dürfte soll sollen sollte kann können könnte ' +
    'erlaube erlauben erlaubt erlaubnis genehmige genehmigen genehmigt freigeben freigabe zulassen zustimmen ' +
    'zustimmung bestätige bestätigen bestätigt ablehnen abgelehnt antwort antworte antworten frage fragt sag sage ' +
    'bitte tipp ' +
    'yes yep no nope may can could shall should allow allowed permit permission approve approved approval grant ' +
    'granted confirm confirmed accept deny denied decline declined answer question say please tap'
  ).split(' '),
);

/** `title` in words, or `null` where a voice should not say it. */
export function sayableTitle(title: string): string | null {
  // A sign is not heard; without it nothing in a title sounds like the end of a sentence.
  const words = title
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
  if (words.length === 0 || words.length > TITLE_WORDS_MAX) return null;
  if (words.some((word) => !/^[\p{Script=Latin}0-9]+$/u.test(word))) return null;
  const said = words.join(' ');
  if (said.length > TITLE_MAX || !/\p{L}/u.test(said)) return null;
  return echoTokens(said).some((word) => ASKING.has(word)) ? null : said;
}

/** A session other than the one being talked to, as the voice names it. */
export interface SpokenSession {
  readonly title: string;
  /** The name of its folder: where the files of a question are, and where a command runs. */
  readonly folder: string;
}

export interface SessionToName {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
}

const nameOf = (cwd: string): string => cwd.replace(/\/+$/, '').split('/').pop() ?? '';

/**
 * How a question of `session` names it, or `null` when that would not say which one: a title or a folder that
 * cannot be said, or one that `others` have too.
 */
export function nameSession(session: SessionToName, others: readonly SessionToName[]): SpokenSession | null {
  const title = sayableTitle(session.title);
  const folder = nameOf(session.cwd);
  if (title === null || sayableTitle(folder) === null || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(folder))
    return null;
  const heard = (text: string): string => echoTokens(text).join(' ');
  const same = others.some(
    (other) =>
      other.id !== session.id &&
      (heard(other.title) === heard(title) ||
        (other.cwd !== session.cwd && heard(nameOf(other.cwd)) === heard(folder))),
  );
  return same ? null : { title, folder };
}
