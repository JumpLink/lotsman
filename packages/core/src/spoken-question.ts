/**
 * Questions that wait for the person, said aloud in a conversation, and the closed answers to them
 * (ADR 0061, points 3.3 and 3.4; ADR 0010, point 3).
 *
 * **Lotsman says them, from fixed sentences.** No model writes a question a "ja" answers. What an agent
 * may put into the sentence is a file name, a short command or a host name, and only if a voice can say
 * it in full: what the person cannot hear, they have not allowed (`speakQuestion`).
 *
 * **"Ja" allows this one call, once.** Everything that lasts longer or reaches further needs a tap, and
 * the voice says so. "Nein" declines, also where only a tap can allow.
 *
 * **An answer counts only if it began after the question was said to its end.** The first question
 * contains neither "ja" nor "nein"; the second one does, so there the answer must also come
 * `ANSWER_ECHO_MS` later: Lotsman's own voice, heard back, must not answer. **And only while the question
 * is the last thing Lotsman said**: a "ja" after a sentence of an answer may be meant for that one, so it is
 * a message, and the question is said again.
 *
 * **A question of another session** (one that the conversation started) says which one, in a sentence of its own
 * before the question: its title comes from a model, so nothing of it may be part of what "ja" answers
 * (`spoken-name.ts`). It names the folder too, because that is not the one of this conversation.
 *
 * **The card on the screen is the question; this only speaks for it.** A tap, another device or a
 * stopped turn answers it as ever (`drop`), nothing here times out, and nothing said is ever a yes by
 * default.
 *
 * Pure: no `gi://`, no clock, no voice of its own.
 */

import { echoTokens } from './echo-net.ts';
import { _, _n, fmt } from './i18n.ts';
import type { PermissionQuestion, PermissionView } from './permission.ts';
import type { SpokenLine } from './read-aloud.ts';
import type { SpokenSession } from './spoken-name.ts';
import { isCorrection } from './voice-commands.ts';

/**
 * `answer`: questions are said and "ja" and "nein" count. `tell`: they are only said, the answer needs
 * a tap. The host's choice (`conversation.questions`); absent, nothing is said.
 */
export type SpokenQuestionMode = 'answer' | 'tell';

/** After a sentence with "ja" or "nein" in it, an answer that begins sooner may be its echo. */
export const ANSWER_ECHO_MS = 700;
/** What a "ja" answers a host's own question with (`askHost`). */
export const HOST_YES = 'yes';
/** How often a question is said before it is left to the screen. */
export const QUESTION_TRIES = 2;
/** How often it is said again because something else was read aloud after it. */
export const QUESTION_REPEATS = 3;
/** Longer than this is not read out, so it is not allowed by voice either. */
const NAME_MAX = 60;
const NAMES_MAX = 3;

const YES: ReadonlySet<string> = new Set(['ja', 'yes']);
const NO: ReadonlySet<string> = new Set(['nein', 'nee', 'nö', 'no', 'nope']);
const POLITE: ReadonlySet<string> = new Set(['bitte', 'danke', 'please', 'thanks']);

/** `true` for yes, `false` for no, `null` for everything else. Only the whole utterance counts. */
export function closedAnswer(text: string): boolean | null {
  const said = echoTokens(text).filter((word) => !POLITE.has(word));
  if (said.length !== 1) return null;
  const word = said[0] ?? '';
  if (YES.has(word)) return true;
  return NO.has(word) ? false : null;
}

/** What is said for a question, and whether a "ja" may answer it. */
export interface SpokenQuestion {
  readonly text: string;
  /** `false`: `text` says that something waits, and only a tap can allow it. */
  readonly byVoice: boolean;
}

/**
 * Words of a command that delete, throw work away, force, raise rights or reach other people: never by
 * voice. A help, not a proof: `npm test` runs what the project says.
 */
const RISKY: ReadonlySet<string> = new Set(
  (
    'rm rmdir unlink shred dd mkfs truncate delete del remove uninstall purge prune clean drop destroy reset ' +
    'wipe erase force hard sudo doas su pkexec run0 chmod chown kill killall pkill login logout auth eval exec ' +
    'restore checkout revert publish deploy push merge release'
  ).split(' '),
);
/** The keys of a command's input that change nothing about what is run. */
const COMMAND_KEYS: ReadonlySet<string> = new Set(['command', 'description', 'timeout']);
const PATH_KEYS = ['file_path', 'filePath', 'path', 'notebook_path'] as const;

/** What a question asks for, with everything of it a voice can say in full, or `null`: it needs a tap. */
type Sayable =
  | { readonly kind: 'read' | 'edit'; readonly files: string }
  | { readonly kind: 'execute'; readonly command: string }
  | { readonly kind: 'fetch'; readonly host: string };

function sayable(view: PermissionView, cwd: string | null): Sayable | null {
  const input = inputOf(view.rawInput);
  const oneTime = view.options.filter((option) => option.kind === 'allow_once').length === 1;
  // Whose request it is cannot be said in a word, or the card itself cannot show what would happen.
  if (
    !oneTime ||
    view.tool.startsWith('mcp__') ||
    view.foreign === true ||
    view.answering !== undefined ||
    view.changeNotShown === true
  )
    return null;
  switch (view.kind) {
    case 'read':
    case 'edit': {
      const names = namesInside(view, input, cwd);
      return names && { kind: view.kind, files: names.join(', ') };
    }
    case 'execute': {
      const command = commandToSay(input);
      return command === null ? null : { kind: 'execute', command };
    }
    case 'fetch': {
      const host = hostToSay(input);
      return host === null ? null : { kind: 'fetch', host };
    }
    default:
      return null;
  }
}

/**
 * The sentence for a permission request. `cwd` is the folder of the session that asks; without one nothing
 * counts as inside it. Unknown kinds, unknown fields and anything that cannot be said in full need a tap.
 * `from`: another session asks; `null`: one that cannot be named, so only a tap answers it.
 */
export function speakQuestion(
  view: PermissionView,
  cwd: string | null,
  from?: SpokenSession | null,
): SpokenQuestion {
  const what = sayable(view, cwd);
  return from === undefined ? speakOwn(view, what) : speakOther(what, from);
}

function speakOther(what: Sayable | null, from: SpokenSession | null): SpokenQuestion {
  if (what === null || from === null) {
    return {
      text: `${from ? fmt(_('The session {title} is waiting for you.'), { title: from.title }) : _('Another session is waiting for you.')} ${tapSentence()}`,
      byVoice: false,
    };
  }
  const { folder } = from;
  const question = (() => {
    switch (what.kind) {
      case 'read':
        return fmt(_('May this be read there, in the folder {folder}: {files}?'), { folder, ...what });
      case 'edit':
        return fmt(_('May this be changed there, in the folder {folder}: {files}?'), { folder, ...what });
      case 'execute':
        return fmt(_('May this command run there, in the folder {folder}: {command}?'), { folder, ...what });
      case 'fetch':
        return fmt(_('May a page of {host} be opened there?'), { host: what.host });
    }
  })();
  return {
    text: `${fmt(_('The session {title} has a question.'), { title: from.title })} ${question}`,
    byVoice: true,
  };
}

function speakOwn(view: PermissionView, what: Sayable | null): SpokenQuestion {
  const byTap = (sentence: string): SpokenQuestion => ({
    text: `${sentence} ${tapSentence()}`,
    byVoice: false,
  });
  const subagent = view.subagent !== undefined;
  switch (what?.kind) {
    case 'read':
      return ask(subagent ? _('May a subagent read {files}?') : _('May the agent read {files}?'), {
        files: what.files,
      });
    case 'edit':
      return ask(subagent ? _('May a subagent change {files}?') : _('May the agent change {files}?'), {
        files: what.files,
      });
    case 'execute':
      return ask(
        subagent
          ? _('May a subagent run this command: {command}?')
          : _('May the agent run this command: {command}?'),
        { command: what.command },
      );
    case 'fetch':
      return ask(
        subagent ? _('May a subagent open a page of {host}?') : _('May the agent open a page of {host}?'),
        { host: what.host },
      );
    default:
  }
  switch (view.kind) {
    case 'read':
      return byTap(_('The agent wants to read a file.'));
    case 'edit':
      return byTap(_('The agent wants to change a file.'));
    case 'execute':
      return byTap(_('The agent wants to run a command.'));
    case 'fetch':
      return byTap(_('The agent wants something from the internet.'));
    case 'delete':
      return byTap(_('The agent wants to delete something.'));
    default:
      return byTap(_('The agent asks for a permission.'));
  }
}

function ask(sentence: string, values: Record<string, string>): SpokenQuestion {
  return { text: fmt(sentence, values), byVoice: true };
}

function tapSentence(): string {
  return _('That only works with a tap.');
}

function inputOf(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Latin letters, digits and what a voice reads or may leave out without changing what is meant. A letter of
 * another script may look like a Latin one and is not said, or said as something else.
 */
const SPEAKABLE_NAME = /^[\p{Script=Latin}0-9][\p{Script=Latin}0-9 ._-]*$/u;

/** The files of a request in words, or `null` when one is outside `cwd`, hidden or not to be read out. */
function namesInside(
  view: PermissionView,
  input: Record<string, unknown> | null,
  cwd: string | null,
): string[] | null {
  // An app's own MCP tool is a "read" too, by its server's word (`limits/relay.ts`). It names no location,
  // and what it does with a path is not what the sentence says.
  if (cwd === null || view.locations.length === 0) return null;
  const paths = new Set(view.locations.map((location) => location.replace(/:\d+$/, '')));
  for (const key of PATH_KEYS) {
    const path = input?.[key];
    if (typeof path === 'string') paths.add(path);
  }
  const names = new Set<string>();
  const root = cwd.replace(/\/+$/, '');
  for (const path of paths) {
    const inside = path.startsWith('/')
      ? path.startsWith(`${root}/`)
        ? path.slice(root.length + 1)
        : null
      : path;
    if (inside === null) return null;
    const parts = inside.split('/').filter((part) => part !== '' && part !== '.');
    // `..` and a hidden folder (`.git`, `.claude`) are neither: a name must start with a letter.
    if (parts.length === 0 || parts.some((part) => !SPEAKABLE_NAME.test(part))) return null;
    const file = parts[parts.length - 1] ?? '';
    const folder = parts[parts.length - 2];
    const name = folder === undefined ? file : fmt(_('{file} in {folder}'), { file, folder });
    if (name.length > NAME_MAX) return null;
    names.add(name);
  }
  return names.size > 0 && names.size <= NAMES_MAX ? [...names] : null;
}

/** A command that can be read out as it is: one, short, without the signs a voice would swallow. */
function commandToSay(input: Record<string, unknown> | null): string | null {
  const command = input?.['command'];
  if (typeof command !== 'string' || !input) return null;
  if (Object.keys(input).some((key) => !COMMAND_KEYS.has(key))) return null;
  const said = command.trim();
  if (said.length > NAME_MAX || !/^[\p{Script=Latin}0-9][\p{Script=Latin}0-9 ._:/=@-]*$/u.test(said))
    return null;
  // A single letter is a switch nobody would understand from hearing it (`-f`, `-D`).
  if (/(^|\s)-\p{L}/u.test(said)) return null;
  if (said.split(/\s+/).some(swallowed)) return null;
  return echoTokens(said).some((word) => RISKY.has(word)) ? null : said;
}

/** A word a voice leaves out or changes: only signs (`.`, `--`), or a dot that nobody hears (`.env`, `../a`). */
function swallowed(word: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(word) || word.includes('..')) return true;
  return word.split(/[/=:@]/).some((part) => part.startsWith('.'));
}

/** The host of a plain address; one that carries data along (a query, a login) is not said in full. */
function hostToSay(input: Record<string, unknown> | null): string | null {
  const address = input?.['url'];
  if (typeof address !== 'string') return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.search !== '' || url.username !== '' || url.port !== '') return null;
  const host = url.hostname.replace(/^www\./, '');
  return host.length <= NAME_MAX && /^[a-z0-9.-]+$/.test(host) ? host : null;
}

export interface SpokenQuestionsOptions {
  /**
   * Whether questions are said, and whether an answer counts. Asked every time, so a screen that was
   * locked meanwhile holds. `null`: neither.
   */
  readonly mode: () => SpokenQuestionMode | null;
  /** A conversation is on, nobody speaks, and nothing the person said waits to be sent. */
  readonly quiet: () => boolean;
  /** Say it now. `null`: it could not be said (the person asked to wait), so it is tried again. */
  readonly say: (text: string) => SpokenLine | null;
  /** A closed answer to `id`: the agent's own option, or `HOST_YES` for a host's question; `null` declines. */
  readonly settle: (id: string, optionId: string | null) => void;
  /** The question needs the screen: show its card. */
  readonly show?: (id: string) => void;
  /** These words were taken for an unclear answer and not sent. */
  readonly onUnclear?: (text: string) => void;
}

interface Waiting {
  readonly id: string;
  /** What "ja" and "nein" answer it with (`settle`). Absent: no word answers it, not even "nein". */
  readonly answers?: { readonly yes: string | null; readonly no: string | null };
  readonly said: (mode: SpokenQuestionMode) => SpokenQuestion;
  line: SpokenLine | null;
  /** `text` had "ja" or "nein" in it. */
  words: boolean;
  tries: number;
  /** How often the voice failed on it. */
  failures: number;
  /** How often something else was said after it. */
  overtaken: number;
  /** Only the screen is left, and Lotsman has said so: from then on every word is a message. */
  left: boolean;
  /** Said together with others: "nein" would not say to which. */
  grouped: boolean;
}

/** The agent's own options. Without one the answer is a dismissal, which allows nothing. */
function answersOf({ view }: PermissionQuestion): NonNullable<Waiting['answers']> {
  const option = (kind: string) => view.options.find((one) => one.kind === kind)?.optionId ?? null;
  return { yes: option('allow_once'), no: option('reject_once') };
}

/** The questions of one chat, oldest first, one said at a time. */
export class SpokenQuestions {
  readonly #opts: SpokenQuestionsOptions;
  #waiting: Waiting[] = [];
  #current: Waiting | null = null;

  constructor(opts: SpokenQuestionsOptions) {
    this.#opts = opts;
  }

  /** A permission question is on the screen. */
  ask(question: PermissionQuestion, cwd: string | null): void {
    this.#add(
      question.id,
      (mode) => {
        const said = speakQuestion(question.view, cwd);
        if (mode === 'answer' || !said.byVoice) return said;
        return { text: `${_('The agent asks for a permission.')} ${tapSentence()}`, byVoice: false };
      },
      answersOf(question),
    );
  }

  /**
   * A permission question of another session, named by `from` (`null`: it cannot be). `id` is one of this
   * chat's making. One that needs a tap takes no "nein" either: the sentence does not say what it is about.
   */
  askFor(id: string, question: PermissionQuestion, cwd: string | null, from: SpokenSession | null): void {
    const said = speakQuestion(question.view, cwd, from);
    const told = speakOther(null, from);
    this.#add(
      id,
      (mode) => (mode === 'answer' ? said : told),
      said.byVoice ? answersOf(question) : undefined,
    );
  }

  /**
   * A question of the host's own, in its words. "Ja" settles it with `HOST_YES` and "nein" with `null`, by the same
   * rules as a permission question. Without `said.byVoice`, or in the mode `tell`, no word answers it.
   */
  askHost(id: string, said: SpokenQuestion): void {
    const told: SpokenQuestion = {
      text: `${_('A question waits on the screen.')} ${tapSentence()}`,
      byVoice: false,
    };
    this.#add(
      id,
      (mode) => (mode === 'answer' || !said.byVoice ? said : told),
      said.byVoice ? { yes: HOST_YES, no: null } : undefined,
    );
  }

  /** Something else waits that no voice may answer: `what` is the whole sentence. */
  tell(id: string, what: string): void {
    this.#add(id, () => ({ text: what, byVoice: false }));
  }

  /** It is answered or gone, by whatever way. */
  drop(id: string): void {
    this.#waiting = this.#waiting.filter((one) => one.id !== id);
    if (this.#current?.id === id) this.#current = null;
    this.next();
  }

  /** The question the voice is at, for a surface that shows one at a time; `null` for none. */
  get current(): string | null {
    return this.#current?.id ?? null;
  }

  /** A question waits for a word of the person, or to be said: nothing else may be said now. */
  get open(): boolean {
    const mode = this.#opts.mode();
    if (mode === null) return false;
    return this.#waiting.some((one) => one.tries === 0 || (!one.left && one.said(mode).byVoice));
  }

  /** The conversation ended: the next one says again what still waits. */
  rest(): void {
    this.#current = null;
    for (const one of this.#waiting) {
      one.line = null;
      one.tries = 0;
      one.failures = 0;
      one.overtaken = 0;
      one.left = false;
      one.grouped = false;
    }
  }

  /** Say what waits, if this is the moment. Call it whenever `quiet` may have changed. */
  next(): void {
    const mode = this.#opts.mode();
    if (mode === null || !this.#opts.quiet()) return;
    if (this.#current?.line?.failed) this.#unsaid(this.#current);
    if (this.#current !== null && !this.#over(this.#current)) {
      if (this.#current.line?.followed) this.#sayAgain(this.#current, mode);
      return;
    }
    const unsaid = this.#waiting.filter((one) => one.tries === 0);
    const [first] = unsaid;
    if (first === undefined) return;
    const said = first.said(mode);
    const taps = unsaid.filter((one) => !one.said(mode).byVoice);
    if (said.byVoice || taps.length < 2) {
      this.#say(first, said);
      return;
    }
    // Three reads asked for at once are one sentence, not three.
    const many = _n(
      '{count} question waits on the screen.',
      '{count} questions wait on the screen.',
      taps.length,
    );
    const line = this.#opts.say(`${fmt(many, { count: taps.length })} ${tapSentence()}`);
    if (line === null) return;
    for (const one of taps) {
      one.line = line;
      one.tries = 1;
      one.grouped = true;
    }
    this.#current = first;
    this.#opts.show?.(first.id);
  }

  /**
   * Something was said, as a whole. `true`: it was for a question and is no message.
   * `sinceVoiceMs`: how long after Lotsman's voice it began; `null` when nobody knows.
   */
  hear(text: string, sinceVoiceMs: number | null): boolean {
    const mode = this.#opts.mode();
    const current = this.#current;
    if (mode === null || current === null || current.line === null) return false;
    if (current.left || current.line.followed) return false;
    const answer = closedAnswer(text);
    const said = current.said(mode);
    if (answer === null && (!said.byVoice || isCorrection(text))) return false;
    const heardOut =
      !current.line.cut && sinceVoiceMs !== null && sinceVoiceMs >= (current.words ? ANSWER_ECHO_MS : 0);
    const answerable = mode === 'answer' && current.answers !== undefined && !current.grouped;
    if (answer !== null && heardOut && answerable && (said.byVoice || !answer)) {
      this.#answered(current, answer);
      return true;
    }
    if (!said.byVoice) {
      // A "ja" to something only a tap can allow is no message either. Its echo is not worth a word.
      if (heardOut) this.#repeat(current, tapSentence());
      return true;
    }
    this.#opts.onUnclear?.(text);
    if (current.tries >= QUESTION_TRIES) {
      this.#leave(current);
      return true;
    }
    this.#say(current, { text: `${said.text} ${_('Please say yes or no.')}`, byVoice: true });
    return true;
  }

  #add(id: string, said: Waiting['said'], answers?: Waiting['answers']): void {
    if (this.#waiting.some((one) => one.id === id)) return;
    this.#waiting.push({
      id,
      said,
      line: null,
      words: false,
      tries: 0,
      failures: 0,
      overtaken: 0,
      left: false,
      grouped: false,
      ...(answers ? { answers } : {}),
    });
    this.next();
  }

  /** The voice failed on it: said again as if it never was, but not for ever. */
  #unsaid(one: Waiting): void {
    this.#current = null;
    for (const other of this.#waiting) {
      if (other.line !== one.line) continue;
      other.line = null;
      other.grouped = false;
      other.tries = ++other.failures < QUESTION_TRIES ? 0 : QUESTION_TRIES;
    }
  }

  /** Something was read aloud after it: once more, but not after every sentence of a long answer. */
  #sayAgain(one: Waiting, mode: SpokenQuestionMode): void {
    if (one.overtaken >= QUESTION_REPEATS) this.#leave(one);
    else if (this.#repeat(one, one.said(mode).text)) one.overtaken++;
  }

  #leave(one: Waiting): void {
    one.left = true;
    this.#repeat(one, _('The question stays on the screen.'));
    this.#opts.show?.(one.id);
  }

  /** Nothing said now would be an answer to it, so the next question may be said. */
  #over(one: Waiting): boolean {
    return one.left || !this.#waiting.includes(one) || !one.said(this.#opts.mode() ?? 'tell').byVoice;
  }

  #say(one: Waiting, said: SpokenQuestion): void {
    if (!this.#repeat(one, said.text)) return;
    this.#current = one;
    one.tries++;
    if (!said.byVoice) this.#opts.show?.(one.id);
  }

  #repeat(one: Waiting, text: string): boolean {
    const line = this.#opts.say(text);
    if (line === null) return false;
    one.line = line;
    one.words = echoTokens(text).some((word) => YES.has(word) || NO.has(word));
    return true;
  }

  #answered(one: Waiting, yes: boolean): void {
    this.#waiting = this.#waiting.filter((other) => other !== one);
    this.#current = null;
    // Said first: a misheard word is noticed while the call is still running.
    this.#opts.say(yes ? _('Allowed.') : _('Declined.'));
    this.#opts.settle(one.id, (yes ? one.answers?.yes : one.answers?.no) ?? null);
  }
}
