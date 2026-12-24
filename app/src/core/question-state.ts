/**
 * The question store `lotsman listen` keeps under its state directory (ADR 0003 §7).
 *
 * **Two processes write here.** `listen` and `lotsman answer` both read the store fresh and write it
 * whole; `writePrivateFile` renames atomically, so a reader sees the old list or the new one, never
 * half of one. The questions hold what the person was shown — no prompt, no agent message.
 *
 * **It is looked at every second, by several readers, and changes a few times a day.** So a file that is still the
 * same one is not read again. A write is always another file put in its place, which `stat` tells for sure.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { parseQuestions, pruneQuestions, type Question, type QuestionBook } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

/** Closed questions stay this long, so `lotsman questions --all` can still say what happened. */
export const KEEP_CLOSED_MS = 7 * 86_400_000;

interface ReadBook {
  readonly file: string;
  readonly questions: readonly Question[];
  readonly problem: string | null;
}

/** Per path, what it held when it was last read, and which file that was. */
const books = new Map<string, ReadBook>();

function bookAt(path: string): ReadBook | null {
  let file: string;
  try {
    const { ino, size, mtimeMs, ctimeMs } = statSync(path);
    file = `${ino} ${size} ${mtimeMs} ${ctimeMs}`;
  } catch (error) {
    books.delete(path);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const known = books.get(path);
  if (known?.file === file) return known;
  const { questions, problem } = parseQuestions(readFileSync(path, 'utf8'));
  const book = { file, questions, problem };
  books.set(path, book);
  return book;
}

/** The question store, `questions.json`. A corrupt file is reported once and read as empty. */
export function questionBook(
  stateDir: string,
  now: () => Date,
  onProblem?: (problem: string) => void,
): QuestionBook {
  const file = join(stateDir, 'questions.json');
  return {
    read: () => {
      const book = bookAt(file);
      if (book?.problem) onProblem?.(book.problem);
      return [...(book?.questions ?? [])];
    },
    write: (questions: Question[]) => {
      const kept = pruneQuestions(questions, now(), KEEP_CLOSED_MS);
      writePrivateFile(file, `${JSON.stringify(kept, null, 2)}\n`, 'questions');
    },
  };
}
