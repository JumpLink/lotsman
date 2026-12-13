/**
 * Where the window leaves an answer for `lotsman listen` (ADR 0030, plan 2.3).
 *
 * **The window runs no peer node.** A mirrored question is answered on the device that asked it, and only
 * `listen` holds the connection. So the window files `{question, text}` here and `listen` hands it to
 * `answerQuestion`, the one function every channel ends in, which forwards a mirror to its origin. The
 * text is the person's own: a button's `yes`/`no` or what they typed in the dialog.
 *
 * Only a mirror's id is accepted (`R1`…): the window has its own way to answer local questions, and this
 * door must not become a second one. A request nobody takes within `MAX_AGE_MS` is dropped unread, so a
 * "yes" filed while `listen` was down is not applied hours later; the question is still open, and the
 * person is asked again by the window.
 *
 * A directory of files claimed by rename, like `run-inbox.ts`: the window and `listen` are two processes.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { MIRROR_ID_PREFIX } from '@lotsman/core';

import { ensureDir, writePrivateFile } from './private-file.ts';

/** A filed answer older than this is dropped. */
export const MAX_AGE_MS = 10 * 60_000;

export interface AnswerRequest {
  /** The mirror's local id, `R1`. */
  readonly question: string;
  readonly text: string;
}

export interface AnswerInbox {
  /** File an answer. Throws for an id that is not a mirror's, or empty text. */
  submit(question: string, text: string): void;
  /** Every answer filed and still fresh, oldest first, each removed as it is returned. */
  take(now?: number): AnswerRequest[];
}

const MIRROR_ID = new RegExp(`^${MIRROR_ID_PREFIX}\\d{1,6}$`);

function parse(text: string, filedAt: number, now: number): AnswerRequest | null {
  if (now - filedAt > MAX_AGE_MS) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { question, text: answer } = value as Record<string, unknown>;
    if (typeof question !== 'string' || !MIRROR_ID.test(question)) return null;
    if (typeof answer !== 'string' || answer.trim() === '') return null;
    return { question, text: answer };
  } catch {
    return null;
  }
}

export function answerInbox(stateDir: string): AnswerInbox {
  const dir = join(stateDir, 'answer-requests');
  // Two answers in the same millisecond must still sort in the order they were filed: a sequence
  // number between time and uuid keeps the name order the filing order within this process.
  let sequence = 0;
  return {
    submit: (question, text) => {
      if (!MIRROR_ID.test(question)) throw new Error(`${question} is not a mirrored question`);
      if (text.trim() === '') throw new Error('an answer needs text');
      ensureDir(dir);
      writePrivateFile(
        join(dir, `${Date.now()}-${String(sequence++).padStart(6, '0')}-${randomUUID()}.json`),
        `${JSON.stringify({ question, text })}\n`,
        'answer',
      );
    },
    take: (now = Date.now()) => {
      if (!existsSync(dir)) return [];
      const taken: AnswerRequest[] = [];
      for (const name of readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .sort()) {
        const file = join(dir, name);
        const claimed = `${file}.taken`;
        try {
          renameSync(file, claimed);
        } catch {
          continue;
        }
        try {
          const filedAt = Number(name.slice(0, name.indexOf('-')));
          const request = parse(readFileSync(claimed, 'utf8'), filedAt, now);
          if (request) taken.push(request);
        } finally {
          rmSync(claimed, { force: true });
        }
      }
      return taken;
    },
  };
}
