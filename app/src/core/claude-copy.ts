/**
 * Reading and copying Claude Code's file of a session, of whatever size (ADR 0056). What of it goes is
 * `ClaudeFile`'s; this is the disk, in slices that leave the main loop its turn (`file-lines.ts`).
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { open, statfs, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  ClaudeFile,
  claudeProblem,
  diskText,
  lineOf,
  parseRewindMark,
  unreadableLine,
  type ClaudeChoice,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { eachLine, type Slices } from './file-lines.ts';

/** A file that was read once, and how it looked then. */
export interface ReadClaudeFile {
  readonly path: string;
  readonly file: ClaudeFile;
  /** What goes of it. */
  readonly choice: ClaudeChoice;
  /** Whether it is still the file that was read. */
  unchanged(): boolean;
}

const looks = (path: string): string => {
  const { size, mtimeMs, ino } = statSync(path);
  return `${ino} ${size} ${mtimeMs}`;
};

const looksOr = (path: string): string | null => (existsSync(path) ? looks(path) : null);

const decoder = new TextDecoder();

export const noFile = (): string =>
  _('The agent has no file of this chat here. It may have cleared it, as agents do with old chats.');

/** The file was written to while it was read: worth another try, once nobody writes (`whenStill`). */
class FileChangedError extends Error {
  constructor() {
    super(_('The agent’s file of this chat changed while it was read. Try again.'));
  }
}

/** So often a file that changes is read anew. One that still changes has somebody at work in it. */
const TRIES = 5;
const STILL_MS = 400;

/**
 * Do `work` with the session's file at `path`, again when the file changed meanwhile and after it was left alone
 * for a moment: an agent that was just ended may have a last line to write. `work` must leave nothing behind when
 * it fails.
 */
export async function whenStill<T>(
  path: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
  stillMs = STILL_MS,
): Promise<T> {
  for (let tries = 1; ; tries += 1)
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof FileChangedError) || tries === TRIES) throw error;
      // Bounded: whether it is still is for the next try to say.
      for (let waits = 0; waits < TRIES; waits += 1) {
        const before = looksOr(path);
        await new Promise((resolve) => setTimeout(resolve, stillMs));
        signal?.throwIfAborted();
        if (looksOr(path) === before) break;
      }
    }
}

/** An error of the file system in a sentence; the ones thrown here are sentences already. */
const inWords = (error: unknown, sentence: string): unknown =>
  typeof (error as NodeJS.ErrnoException)?.code === 'string'
    ? new Error(fmt(sentence, { reason: (error as Error).message }), { cause: error })
    : error;

/**
 * Read the file Claude Code has of `sessionId` in `dir`, without what a rewind dropped, and without its oldest
 * parts when it is over `budget` bytes. Throws a sentence when it cannot go.
 */
export async function readClaudeFile(
  dir: string,
  sessionId: string,
  budget: number | null,
  slices: Slices,
): Promise<ReadClaudeFile> {
  const path = join(dir, `${sessionId}.jsonl`);
  if (!existsSync(path)) throw new Error(noFile());
  const before = looks(path);
  const file = new ClaudeFile();
  let whole = true;
  await eachLine(path, slices, (line, at) => {
    const text = decoder.decode(line);
    whole = text.trim() === '' || file.add(text, at, line.length);
    return whole;
  }).catch((error: unknown) => {
    throw inWords(error, _('The agent’s file of this chat could not be read: {reason}'));
  });
  const unchanged = (): boolean => looksOr(path) === before;
  // A line that is only half there is being written.
  if (!whole) throw unchanged() ? new Error(unreadableLine()) : new FileChangedError();
  const rewind = join(dir, sessionId, 'rewind.json');
  const mark = existsSync(rewind) ? parseRewindMark(readFileSync(rewind, 'utf8')) : null;
  // Without it the messages the person took back would be back on the other side.
  if (mark === null && existsSync(rewind)) throw new Error(claudeProblem('rewind'));
  await slices.pause();
  const steps = file.choosing(mark, budget);
  let step = steps.next();
  while (!step.done) {
    if (slices.due) await slices.pause();
    step = steps.next();
  }
  const choice = step.value;
  if (typeof choice === 'string') throw new Error(claudeProblem(choice));
  await slices.pause();
  if (!unchanged()) throw new FileChangedError();
  return { path, file, choice, unchanged };
}

/** From here on it is quicker to open the file again than to read what lies between two lines. */
const FAR = 8 * 1024 * 1024;

/** The chosen lines as they go, in order. With `cwd` the folder they name is that one. */
async function eachChosen(
  { path, choice, unchanged }: ReadClaudeFile,
  slices: Slices,
  give: (text: string) => void | Promise<void>,
  cwd?: string,
): Promise<void> {
  const places = [...choice.lines.keys()];
  for (let next = 0; next < places.length;) {
    const start = places[next]!;
    await eachLine(
      path,
      slices,
      async (line, at) => {
        const change = choice.lines.get(at);
        if (change === undefined) return true;
        const out = lineOf(decoder.decode(line), change, cwd);
        if (out === null) throw new FileChangedError();
        await give(out);
        next += 1;
        const following = places[next];
        return following !== undefined && following - at < FAR;
      },
      start,
    );
    // The file ended before the line that is due: it is another one than was read.
    if (places[next] === start) throw new FileChangedError();
  }
  for (const row of choice.added) await give(JSON.stringify(row));
  if (!unchanged()) throw new FileChangedError();
}

/** The chosen lines as one text: for a transfer, which is far below what a string can hold. */
export async function claudeText(read: ReadClaudeFile, slices: Slices): Promise<string> {
  const lines: string[] = [];
  await eachChosen(read, slices, (line) => void lines.push(line));
  return `${lines.join('\n')}\n`;
}

/** Left free on the disk: the agent goes on writing, and so does everything else. */
const RESERVE = 64 * 1000 ** 2;

/** What can still be written where `path` is, or `null` when nobody says. */
export type FreeSpace = (path: string) => Promise<number | null>;

export const freeSpace: FreeSpace = async (path) => {
  try {
    const { bavail, bsize } = await statfs(path);
    return bavail * bsize;
  } catch {
    return null;
  }
};

const diskFull = (needed: number, free: number): string =>
  fmt(
    _(
      'There is not enough space on the disk: the copy needs {needed}, and {free} is free. Free some, then try again.',
    ),
    { needed: diskText(needed), free: diskText(free) },
  );

/** Have the disk hold the file before its name says that it is there. By a program, as it can take seconds. */
const onDisk = (path: string): Promise<void> =>
  // Best effort: without it a power cut in the next seconds could cost the copy, and never the original.
  new Promise((resolve) => execFile('sync', ['-d', path], { timeout: 60_000 }, () => resolve()));

const BATCH = 512 * 1024;

/** Made folders that hold nothing are taken away again. */
export function removeEmpty(dir: string, upTo: string): void {
  for (let at = dir; at !== upTo && at.startsWith(upTo); at = dirname(at))
    try {
      rmdirSync(at);
    } catch {
      return;
    }
}

/** The nearest folder above `path` that is there. */
export function folderAbove(path: string): string {
  let at = dirname(path);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
}

/**
 * Write the chosen lines to `to`, a name no agent reads: the caller renames it. `0600`, in a `0700` folder.
 * Throws with nothing left behind.
 */
export async function writeClaudeCopy(
  read: ReadClaudeFile,
  to: string,
  cwd: string,
  slices: Slices,
  free: FreeSpace = freeSpace,
): Promise<void> {
  const above = folderAbove(to);
  const { bytes } = read.choice;
  const left = await free(above);
  if (left !== null && left < bytes + RESERVE) throw new Error(diskFull(bytes + RESERVE, left));
  let handle: FileHandle | null = null;
  try {
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    // Of a move that was cut off.
    rmSync(to, { force: true });
    handle = await open(to, 'wx', 0o600);
    let batch: string[] = [];
    let size = 0;
    const write = async (): Promise<void> => {
      if (batch.length === 0) return;
      const text = `${batch.join('\n')}\n`;
      batch = [];
      size = 0;
      await handle!.appendFile(Buffer.from(text));
    };
    await eachChosen(
      read,
      slices,
      async (line) => {
        batch.push(line);
        size += line.length;
        if (size >= BATCH) await write();
      },
      cwd,
    );
    await write();
    await handle.close();
    handle = null;
    await onDisk(to);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    // Asked before the half copy goes. The disk may have filled up meanwhile, and the error of a write does
    // not always say so.
    const now = await free(above);
    rmSync(to, { force: true });
    removeEmpty(dirname(to), above);
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC' || (now !== null && now < RESERVE / 8))
      throw new Error(diskFull(bytes + RESERVE, now ?? 0), { cause: error });
    throw inWords(error, _('The copy could not be written: {reason}'));
  }
}
