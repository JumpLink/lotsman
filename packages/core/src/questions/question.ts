/**
 * Questions `listen` puts to its person: ids, expiry, and reading an answer without a model.
 *
 * Two kinds, because an agent can be stuck in two ways:
 *
 * - **`permission`** — a `session/request_permission` that neither a token nor a released area
 *   answers. The request is *held* by the `listen` process that received it; the question is how the
 *   person answers it. When that process ends, the request is gone, and a yes to it is dropped
 *   rather than applied to anything else (ADR 0002 §8).
 * - **`reply`** — the turn ended with the agent asking something. Nothing is held; an answer
 *   resumes the session with the person's text (`session/load`, else `session/resume`, else a
 *   follow-up run that carries the context — ADR 0003).
 *
 * - **`person`** — a running task called `person_needed`: only the person can go on (a login, a
 *   code, an approval). While the run waits the question is held like a permission; when the wait
 *   times out it is `deferred` — it stays open, the run is gone, and a "done" continues the session
 *   like a reply does. A code handed over in the chat lives in memory only (`person.ts`).
 *
 * Pure over its arguments: the list is a value, the clock a parameter.
 */

import type { QuestionCard } from './question-card.ts';

export type QuestionKind = 'permission' | 'reply' | 'person';
export type QuestionStatus = 'open' | 'answered' | 'expired' | 'cancelled';

/** What a yes to a permission question allows: these fields, enforced by the gate, verbatim. */
export interface QuestionAction {
  readonly tool: string;
  readonly kind: string | null;
  /** The digest of the call's arguments the single-use token is bound to. */
  readonly digest: string;
}

export interface Question {
  /** `A1`, `A2`, … per user. Shown as `#A1`. */
  readonly id: string;
  readonly user: string;
  readonly task: string;
  readonly kind: QuestionKind;
  readonly sessionId: string;
  readonly action: QuestionAction | null;
  /** What the person is shown: the call's fields unsummarised, or the agent's own question. */
  readonly text: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly status: QuestionStatus;
  /** `yes`, `no`, or `text` — never the text itself, which went to the session. */
  readonly answer: AnswerKind | null;
  readonly answeredAt: string | null;
  /** What `listen` did, as one sentence. `lotsman answer` prints it. */
  readonly resolution: string | null;
  /** `person` only: the wait ran out, the run is gone, and an answer continues the session. */
  readonly deferred?: boolean;
  /** `person` only: the person may reply with a code instead of "done". Never the code itself. */
  readonly acceptsCode?: boolean;
  /**
   * Set on a **mirror**: this question was asked on another device (ADR 0030) and lives here only so a
   * person can see and answer it. Its `id` is local (`R1`, …); `origin.id` is the origin's. An answer
   * goes to the origin device, which decides; a mirror never starts, continues or allows anything here.
   */
  readonly origin?: QuestionOrigin;
  /** A window chat's `lotsman_ask_person` (ADR 0032): the offered answers; the person may type instead. */
  readonly choices?: readonly string[];
  /**
   * A window chat's `lotsman_ask_person` only: the answer text, carried from `listen` to the window that
   * holds the waiting call. The window takes it out of the store as soon as it has read it.
   */
  readonly reply?: string;
  /** The device a person answered on, when it was not this one. */
  readonly answeredOn?: string;
  /** A window question (ADR 0034): what its card shows, sent with it so another device draws the same card. */
  readonly card?: QuestionCard;
}

/** Where a mirrored question was asked. */
export interface QuestionOrigin {
  /** The origin's device id. */
  readonly device: string;
  /** The origin's name as this device's list has it, so the question shows where it came from. */
  readonly name: string;
  /** The question's id on the origin. */
  readonly id: string;
}

export type AnswerKind = 'yes' | 'no' | 'text';
export type ParsedAnswer = { kind: 'yes' } | { kind: 'no' } | { kind: 'text'; text: string };

const ID_PREFIX = 'A';
/** Mirrored questions get their own id series, so they never collide with a local `A…` id. */
export const MIRROR_ID_PREFIX = 'R';

/** `A7` → `#A7`. */
export function formatQuestionId(id: string): string {
  return `#${id}`;
}

/** `#a7`, `A7`, ` a7 ` → `A7`; anything else `null`. */
export function normalizeQuestionId(text: string): string | null {
  const match = /^#?([a-z])(\d{1,6})$/i.exec(text.trim());
  return match ? `${match[1]!.toUpperCase()}${Number(match[2])}` : null;
}

/** The next free id for a user. Ids are never reused while the list still holds the old question. */
export function nextQuestionId(
  questions: readonly Question[],
  user: string,
  prefix: string = ID_PREFIX,
): string {
  let highest = 0;
  for (const question of questions) {
    if (question.user !== user || !question.id.startsWith(prefix)) continue;
    const number = Number(question.id.slice(prefix.length));
    if (Number.isInteger(number) && number > highest) highest = number;
  }
  return `${prefix}${highest + 1}`;
}

const YES = new Set(['yes', 'y', 'ja', 'j', 'ok', 'okay', 'allow']);
const NO = new Set(['no', 'n', 'nein', 'decline', 'deny']);

/**
 * "Yes" and "no" without a model (ADR 0002 §8). Case and one trailing punctuation mark do not
 * matter; anything longer is text for the session — "yes, but only the first one" is not a yes.
 */
export function parseAnswer(text: string): ParsedAnswer {
  const word = text.trim().toLowerCase().replace(/[.!]$/, '');
  if (YES.has(word)) return { kind: 'yes' };
  if (NO.has(word)) return { kind: 'no' };
  return { kind: 'text', text: text.trim() };
}

/**
 * The answers a question takes in one click, each a word `parseAnswer` reads. A permission question
 * has exactly two; a reply question has none, because its answer is the person's own text and a
 * guessed "yes" would put words in their mouth.
 */
export function quickReplies(kind: QuestionKind): readonly ('yes' | 'no')[] {
  return kind === 'permission' ? ['yes', 'no'] : kind === 'person' ? ['yes'] : [];
}

/**
 * Whether a turn's final message is a question to the person: its last non-empty line ends with
 * `?`. Deterministic on purpose — deciding with a model would cost a call per run, and a prompt can
 * tell the agent to end with a question when it needs one.
 */
export function isQuestionText(message: string): boolean {
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.at(-1)?.endsWith('?') ?? false;
}

export function isOpen(question: Question, now: Date): boolean {
  return question.status === 'open' && Date.parse(question.expiresAt) > now.getTime();
}

export function openQuestions(questions: readonly Question[], now: Date): Question[] {
  return questions.filter((question) => isOpen(question, now));
}

/** How many questions a task created since `since` — the per-hour ceiling's count. */
export function createdSince(questions: readonly Question[], task: string, since: Date): number {
  return questions.filter(
    (question) =>
      question.origin === undefined &&
      question.task === task &&
      Date.parse(question.createdAt) >= since.getTime(),
  ).length;
}

/** The questions with this id, newest first. More than one only when several users share an id. */
export function findQuestions(questions: readonly Question[], id: string, user?: string): Question[] {
  return questions
    .filter((question) => question.id === id && (user === undefined || question.user === user))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Closed questions older than `keepMs` leave the list; open ones always stay. */
export function pruneQuestions(questions: readonly Question[], now: Date, keepMs: number): Question[] {
  return questions.filter(
    (question) => question.status === 'open' || Date.parse(question.createdAt) > now.getTime() - keepMs,
  );
}

/** Read the store's text. A corrupt file is an empty list plus a sentence, never a crash. */
export function parseQuestions(text: string): { questions: Question[]; problem: string | null } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { questions: [], problem: 'the question store is not JSON; starting with no questions' };
  }
  if (!Array.isArray(raw)) return { questions: [], problem: 'the question store is not a list' };
  const questions = raw.filter(isQuestion);
  const dropped = raw.length - questions.length;
  return {
    questions,
    problem: dropped > 0 ? `${dropped} malformed question(s) in the store were ignored` : null,
  };
}

function isQuestion(value: unknown): value is Question {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['id'] === 'string' &&
    typeof record['user'] === 'string' &&
    typeof record['task'] === 'string' &&
    (record['kind'] === 'permission' || record['kind'] === 'reply' || record['kind'] === 'person') &&
    typeof record['sessionId'] === 'string' &&
    typeof record['text'] === 'string' &&
    typeof record['createdAt'] === 'string' &&
    typeof record['expiresAt'] === 'string' &&
    ['open', 'answered', 'expired', 'cancelled'].includes(String(record['status']))
  );
}
