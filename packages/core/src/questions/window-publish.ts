/**
 * A window's own permission request, put into the question store so other devices see it (ADR 0030, plan 2.4).
 *
 * **The window stays the first place asked.** Its dialog is on screen before anything is published, and
 * the published question is only a second way to answer the same request. The first answer wins: a
 * window answer closes the question in the store, a remote answer (`listen` writes it through
 * `answerQuestion`, like any permission question) closes the dialog. Nothing is held in the store: the
 * request lives in the window, so **a remote yes mints its token here** — the window answers the agent's
 * own `allow_once` option, exactly what a click on "Allow" would have sent.
 *
 * Ids are `W1`, `W2`, … so they never collide with a `listen` user's `A…` ids. Two processes write the
 * store whole; a rare lost update leaves a question open that nobody holds, and it expires.
 *
 * Pure over its arguments: the store and the clock are parameters, the timer is injectable.
 */

import { createHash } from 'node:crypto';

import { changesText, type PermissionView } from '../permission.ts';
import type { QuestionBook } from '../task/deps.ts';
import { DEFAULT_QUESTION_LIMITS } from '../task/task.ts';
import { nextQuestionId, openQuestions, type Question } from './question.ts';

export const WINDOW_ID_PREFIX = 'W';
export const WINDOW_USER = 'window';
export const WINDOW_TASK = 'window';

const POLL_MS = 1_000;

export type RemoteAnswer = 'yes' | 'no';

/** What the other devices are shown: the call's fields unsummarised, like a `listen` question. */
export function windowQuestionText(view: PermissionView): string {
  const lines = [`Allow once: ${view.tool}`];
  if (view.kind) lines.push(`kind: ${view.kind}`);
  for (const location of view.locations) lines.push(`at: ${location}`);
  if (view.rawInput !== null) lines.push(`input: ${view.rawInput}`);
  const changes = changesText(view);
  if (changes !== null) lines.push(changes);
  return lines.join('\n');
}

/**
 * The option id a remote answer stands for: a yes is the agent's `allow_once` (never an `allow_always`),
 * a no its `reject_once`, else `null`, which is the dismissal and fails closed.
 */
export function remoteChoice(view: PermissionView, answer: RemoteAnswer): string | null {
  const kind = answer === 'yes' ? 'allow_once' : 'reject_once';
  return view.options.find((option) => option.kind === kind)?.optionId ?? null;
}

/** What a button in the window means to the store: allow* is a yes, reject* a no, nothing a cancel. */
export function localAnswer(view: PermissionView, optionId: string | null): RemoteAnswer | 'cancelled' {
  const option = view.options.find((candidate) => candidate.optionId === optionId);
  if (option === undefined) return 'cancelled';
  return option.kind.startsWith('allow') ? 'yes' : 'no';
}

export interface PublishedQuestion {
  readonly id: string;
  /** Call `onAnswer` once if another device answers. Returns the stop function. */
  watch(onAnswer: (answer: RemoteAnswer) => void): () => void;
  /** The window decided (or nobody did). A no-op when the question is no longer open: first answer wins. */
  settle(answer: RemoteAnswer | 'cancelled'): void;
}

export interface WindowQuestionsOptions {
  readonly questions: QuestionBook;
  readonly now?: () => Date;
  readonly pollMs?: number;
}

export class WindowQuestions {
  readonly #options: WindowQuestionsOptions;

  constructor(options: WindowQuestionsOptions) {
    this.#options = options;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  /** Questions of an earlier window that died with the request still unanswered: nothing holds them. */
  cancelStale(): number {
    const book = this.#options.questions.read();
    let count = 0;
    const next = book.map((question) => {
      if (question.status !== 'open' || !question.id.startsWith(WINDOW_ID_PREFIX)) return question;
      if (question.user !== WINDOW_USER) return question;
      count += 1;
      return { ...question, status: 'cancelled' as const, resolution: 'the window that asked is gone' };
    });
    if (count > 0) this.#options.questions.write(next);
    return count;
  }

  /** Publish one request. `null` when too many window questions are open: the dialog still asks. */
  publish(view: PermissionView, sessionId: string): PublishedQuestion | null {
    const now = this.#now();
    const book = this.#options.questions.read();
    const open = openQuestions(book, now).filter(
      (question) => question.user === WINDOW_USER && question.origin === undefined,
    ).length;
    if (open >= DEFAULT_QUESTION_LIMITS.maxOpen) return null;
    const digest = createHash('sha256')
      .update(JSON.stringify([view.tool, view.kind, view.rawInput, view.locations]))
      .digest('hex');
    const question: Question = {
      id: nextQuestionId(book, WINDOW_USER, WINDOW_ID_PREFIX),
      user: WINDOW_USER,
      task: WINDOW_TASK,
      kind: 'permission',
      sessionId,
      action: { tool: view.tool, kind: view.kind || null, digest },
      text: windowQuestionText(view),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + DEFAULT_QUESTION_LIMITS.expiresMs).toISOString(),
      status: 'open',
      answer: null,
      answeredAt: null,
      resolution: null,
    };
    this.#options.questions.write([...book, question]);
    return this.#handle(question.id);
  }

  #current(id: string): Question | undefined {
    return this.#options.questions.read().find((q) => q.id === id && q.user === WINDOW_USER);
  }

  #handle(id: string): PublishedQuestion {
    return {
      id,
      watch: (onAnswer) => {
        let done = false;
        const timer = setInterval(() => {
          if (done) return;
          const current = this.#current(id);
          if (current === undefined) return;
          if (current.status === 'answered' && (current.answer === 'yes' || current.answer === 'no')) {
            done = true;
            clearInterval(timer);
            onAnswer(current.answer);
          } else if (current.status !== 'open') {
            // Cancelled or expired from outside: the dialog stays, nobody else can answer it.
            done = true;
            clearInterval(timer);
          }
        }, this.#options.pollMs ?? POLL_MS);
        (timer as { unref?: () => void }).unref?.();
        return () => {
          done = true;
          clearInterval(timer);
        };
      },
      settle: (answer) => {
        const book = this.#options.questions.read();
        const current = book.find((q) => q.id === id && q.user === WINDOW_USER);
        if (current === undefined || current.status !== 'open') return;
        const patch: Partial<Question> =
          answer === 'cancelled'
            ? { status: 'cancelled', resolution: 'not answered in the window' }
            : {
                status: 'answered',
                answer,
                answeredAt: this.#now().toISOString(),
                resolution: answer === 'yes' ? 'allowed once in the window' : 'declined in the window',
              };
        this.#options.questions.write(
          book.map((q) => (q.id === id && q.user === WINDOW_USER ? { ...q, ...patch } : q)),
        );
      },
    };
  }
}
