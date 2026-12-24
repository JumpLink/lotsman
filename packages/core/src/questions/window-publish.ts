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

import type { ConfirmationAction } from '../confirmation.ts';
import { changesText, type PermissionView } from '../permission.ts';
import type { QuestionBook } from '../task/deps.ts';
import { DEFAULT_QUESTION_LIMITS } from '../task/task.ts';
import { personAskText, readAskAnswer, type AskAnswer, type PersonAsk } from './person-ask.ts';
import { nextQuestionId, openQuestions, type Question, type QuestionAction } from './question.ts';
import { askCard, permissionCard, type QuestionCard } from './question-card.ts';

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

/** A window chat's `lotsman_ask_person`, published (ADR 0032). */
export interface PublishedAsk {
  readonly id: string;
  /**
   * Call `onAnswer` once with another device's answer, or `onGone` once when the question was closed from
   * outside without one (cancelled, expired). Returns the stop function.
   */
  watch(
    onAnswer: (answer: AskAnswer, where: string | null) => void,
    onGone: (why: string) => void,
  ): () => void;
  /** The window's card was answered (or nobody did). A no-op once the question is no longer open. */
  settle(answer: AskAnswer | 'cancelled'): void;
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
    const digest = createHash('sha256')
      .update(JSON.stringify([view.tool, view.kind, view.rawInput, view.locations]))
      .digest('hex');
    return this.#permission({
      sessionId,
      action: { tool: view.tool, kind: view.kind || null, digest },
      text: windowQuestionText(view),
      card: permissionCard(view),
    });
  }

  /**
   * Publish a yes or no that belongs to no session (ADR 0058), so it has no card to go to and is answered
   * where it is shown. A `permission` question: a device needs `grant`. `null` past the limit.
   */
  publishPlain(text: string, action: QuestionAction): PublishedQuestion | null {
    return this.#permission({ sessionId: '', action, text });
  }

  #permission(
    asked: Pick<Question, 'sessionId' | 'action' | 'text'> & { readonly card?: QuestionCard },
  ): PublishedQuestion | null {
    const now = this.#now();
    const book = this.#options.questions.read();
    const open = openQuestions(book, now).filter(
      (question) => question.user === WINDOW_USER && question.origin === undefined,
    ).length;
    if (open >= DEFAULT_QUESTION_LIMITS.maxOpen) return null;
    const question: Question = {
      id: nextQuestionId(book, WINDOW_USER, WINDOW_ID_PREFIX),
      user: WINDOW_USER,
      task: WINDOW_TASK,
      kind: 'permission',
      ...asked,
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

  /**
   * Publish a confirmation card of the window (`lotsman_mcp_add`, `lotsman_run`, ADR 0011/0027) so it is
   * answerable on every device, like an agent's permission request: a `permission` question, so a device
   * needs `grant`. A remote yes is one approval of this one card, nothing stored. `null` past the limit.
   */
  publishConfirmation(action: ConfirmationAction, sessionId: string): PublishedQuestion | null {
    return this.publish(
      {
        tool: action.summary,
        kind: action.kind,
        locations: [],
        rawInput:
          action.details.length === 0
            ? null
            : action.details.map((detail) => `${detail.label}: ${detail.value}`).join('\n'),
        options: [
          { optionId: 'yes', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'no', kind: 'reject_once', name: 'Decline' },
        ],
      } as PermissionView,
      sessionId,
    );
  }

  /**
   * Publish an agent's question to the person (ADR 0032) as a `reply` question. `null` when too many
   * window questions are open: the card in the chat still asks.
   */
  publishAsk(ask: PersonAsk, sessionId: string): PublishedAsk | null {
    const now = this.#now();
    const book = this.#options.questions.read();
    const open = openQuestions(book, now).filter(
      (question) => question.user === WINDOW_USER && question.origin === undefined,
    ).length;
    if (open >= DEFAULT_QUESTION_LIMITS.maxOpen) return null;
    const question: Question = {
      id: nextQuestionId(book, WINDOW_USER, WINDOW_ID_PREFIX),
      user: WINDOW_USER,
      task: WINDOW_TASK,
      kind: 'reply',
      sessionId,
      action: null,
      text: personAskText(ask),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + DEFAULT_QUESTION_LIMITS.expiresMs).toISOString(),
      status: 'open',
      answer: null,
      answeredAt: null,
      resolution: null,
      ...(ask.choices.length > 0 ? { choices: [...ask.choices] } : {}),
      card: askCard(ask),
    };
    this.#options.questions.write([...book, question]);
    return this.#askHandle(question.id, ask);
  }

  #askHandle(id: string, ask: PersonAsk): PublishedAsk {
    const mine = (q: Question): boolean => q.id === id && q.user === WINDOW_USER;
    return {
      id,
      watch: (onAnswer, onGone) => {
        let done = false;
        const stop = (): void => {
          done = true;
          clearInterval(timer);
        };
        const timer = setInterval(() => {
          if (done) return;
          const book = this.#options.questions.read();
          const current = book.find(mine);
          if (current === undefined) return stop();
          if (current.status === 'answered' && typeof current.reply === 'string') {
            stop();
            // The text leaves the store as soon as it is read: it went to the agent, not to a file.
            this.#options.questions.write(
              book.map((q) => {
                if (!mine(q)) return q;
                const { reply: _reply, ...rest } = q;
                return rest;
              }),
            );
            const answer = readAskAnswer(ask, current.reply);
            if (answer === null) onGone('the answer was empty');
            else onAnswer(answer, current.answeredOn ?? null);
          } else if (current.status !== 'open') {
            stop();
            onGone(current.status === 'expired' ? 'the question expired' : 'the question was cancelled');
          }
        }, this.#options.pollMs ?? POLL_MS);
        (timer as { unref?: () => void }).unref?.();
        return stop;
      },
      settle: (answer) => {
        const book = this.#options.questions.read();
        const current = book.find(mine);
        if (current === undefined || current.status !== 'open') return;
        const patch: Partial<Question> =
          answer === 'cancelled'
            ? { status: 'cancelled', resolution: 'not answered in the window' }
            : {
                status: 'answered',
                answer: 'text',
                answeredAt: this.#now().toISOString(),
                resolution: 'answered in the window',
              };
        this.#options.questions.write(book.map((q) => (mine(q) ? { ...q, ...patch } : q)));
      },
    };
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
