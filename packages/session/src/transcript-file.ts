/**
 * Reading a part of a transcript file (`<id>.jsonl`, ADR 0042): its first lines, for a session's label, and
 * its last ones, for a reader that polls it (`s.read`, ADR 0034). A transcript has tens of MB after a few
 * weeks, and reading it whole every two seconds kept a core busy.
 *
 * The rules of the whole read hold here too: a line that does not parse is dropped and not counted, and a
 * last line without its line break is read again under the store's lock, because it is most likely an append
 * that another process is making.
 */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

import { windowStart, type TailWindow, type TranscriptEntry } from './model.ts';

const NEWLINE = 0x0a;
const START_BLOCK = 32 * 1024;
const SCAN_BLOCK = 1024 * 1024;
/** How many bytes before the known end must still be the same for the file to count as only appended to. */
const MARK_BYTES = 64;
/** For how many transcripts the line positions are kept: numbers only, a few KB each. */
const TAILS_KEPT = 16;
/**
 * A file whose time is this close to the look at it may change again without getting another time: file
 * systems count time in steps, some of two seconds. Such a look is not relied on.
 */
export const SETTLED_MS = 2_000;

/** Open for reading, or `null` when there is no such file. */
function openIfThere(path: string): number | null {
  try {
    return openSync(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The bytes from `from` up to `to`; fewer when the file ends before. */
function readBytes(handle: number, from: number, to: number): Uint8Array {
  const bytes = new Uint8Array(Math.max(0, to - from));
  let have = 0;
  while (have < bytes.length) {
    const read = readSync(handle, bytes, have, bytes.length - have, from + have);
    if (read <= 0) break;
    have += read;
  }
  return bytes.subarray(0, have);
}

/** What a line holds, or `undefined` for one that is blank or torn. */
function parseLine(line: string): { readonly entry: TranscriptEntry } | undefined {
  if (line === '') return undefined;
  try {
    return { entry: JSON.parse(line) as TranscriptEntry };
  } catch {
    return undefined;
  }
}

function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const both = new Uint8Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  return both;
}

/** The entries of a transcript from the first on. Reads on only while they are asked for. */
export function* transcriptStart(path: string): Generator<TranscriptEntry> {
  const handle = openIfThere(path);
  if (handle === null) return;
  try {
    const decoder = new TextDecoder();
    let rest: Uint8Array = new Uint8Array(0);
    let at = 0;
    for (let block = START_BLOCK; ; block = Math.min(block * 2, SCAN_BLOCK)) {
      const bytes = readBytes(handle, at, at + block);
      at += bytes.length;
      const ended = bytes.length < block;
      const have = joined(rest, bytes);
      const whole = ended ? have.length : have.lastIndexOf(NEWLINE) + 1;
      for (const line of decoder.decode(have.subarray(0, whole)).split('\n')) {
        const entry = parseLine(line)?.entry;
        if (typeof entry === 'object' && entry !== null) yield entry;
      }
      if (ended) return;
      rest = have.slice(whole);
    }
  } finally {
    closeSync(handle);
  }
}

/** Where the last lines of a transcript begin, so that they can be read without the ones before. */
interface LineIndex {
  readonly ino: number;
  readonly revision: number;
  /** How many positions `starts` holds at most. */
  readonly max: number;
  readonly size: number;
  readonly mtimeMs: number;
  /** Nothing can have changed since while size and time are the same (`SETTLED_MS`). */
  readonly settled: boolean;
  /** Up to where the lines are counted: behind the last line break. */
  readonly end: number;
  /** The bytes before `end`. */
  readonly mark: Uint8Array;
  readonly lines: number;
  /** Where the newest lines begin, oldest first. */
  readonly starts: readonly number[];
  /** What a last line without a line break is, as judged under the lock; `null` when there is none. */
  readonly open: 'entry' | 'torn' | null;
}

export interface TailRead {
  readonly total: number;
  readonly from: number;
  readonly entries: TranscriptEntry[];
}

/** The end of transcripts that are asked for again and again. */
export class TranscriptTails {
  readonly #locked: <T>(body: () => T) => T;
  readonly #now: () => number;
  readonly #known = new Map<string, LineIndex>();

  constructor(locked: <T>(body: () => T) => T, now: () => number) {
    this.#locked = locked;
    this.#now = now;
  }

  /** `revision`: how often the transcript was cut, from its record. Not to be called holding the lock. */
  read(path: string, revision: number, window: TailWindow): TailRead {
    return (
      this.#attempt(path, revision, window, false) ??
      this.#locked(() => this.#attempt(path, revision, window, true)!)
    );
  }

  /** `null`: the last line is open, and only a look under the lock can say what it is. */
  #attempt(path: string, revision: number, window: TailWindow, held: boolean): TailRead | null {
    const handle = openIfThere(path);
    if (handle === null) {
      this.#known.delete(path);
      return { total: 0, from: 0, entries: [] };
    }
    try {
      const index = this.#look(handle, this.#known.get(path), revision, window.max, held);
      if (index === null) return null;
      this.#keep(path, index);
      const total = index.lines + (index.open === 'entry' ? 1 : 0);
      const from = windowStart(total, window);
      if (from === total) return { total, from, entries: [] };
      const first = index.starts[index.starts.length - (index.lines - from)] ?? index.end;
      const bytes = readBytes(handle, first, index.open === 'entry' ? index.size : index.end);
      const entries = new TextDecoder()
        .decode(bytes)
        .split('\n')
        .flatMap((line) => parseLine(line)?.entry ?? []);
      return { total, from, entries };
    } finally {
      closeSync(handle);
    }
  }

  #keep(path: string, index: LineIndex): void {
    this.#known.delete(path);
    this.#known.set(path, index);
    for (const oldest of this.#known.keys()) {
      if (this.#known.size <= TAILS_KEPT) break;
      this.#known.delete(oldest);
    }
  }

  #look(
    handle: number,
    known: LineIndex | undefined,
    revision: number,
    max: number,
    held: boolean,
  ): LineIndex | null {
    const now = this.#now();
    const { ino, size, mtimeMs } = fstatSync(handle);
    const same = known?.ino === ino && known.revision === revision && known.max >= max ? known : undefined;
    const untouched = same?.size === size && same.mtimeMs === mtimeMs;
    if (same && untouched && same.settled) return same;
    const grown = same && size >= same.end && isMark(same.mark, handle, same.end) ? same : undefined;
    const from = grown ?? { end: 0, lines: 0, starts: [], mark: new Uint8Array(0) };
    const { end, lines, starts } = scan(handle, from, size, grown?.max ?? max);
    let open: LineIndex['open'] = null;
    if (end < size) {
      if (grown && untouched && grown.open !== null) open = grown.open;
      else if (!held) return null;
      else open = parseLine(new TextDecoder().decode(readBytes(handle, end, size))) ? 'entry' : 'torn';
    }
    return {
      ino,
      revision,
      max: grown?.max ?? max,
      size,
      mtimeMs,
      settled: mtimeMs < now - SETTLED_MS,
      end,
      mark: end === from.end ? from.mark : readBytes(handle, Math.max(0, end - MARK_BYTES), end).slice(),
      lines,
      starts,
      open,
    };
  }
}

function isMark(mark: Uint8Array, handle: number, end: number): boolean {
  const now = readBytes(handle, end - mark.length, end);
  return now.length === mark.length && now.every((byte, index) => byte === mark[index]);
}

/** Count the lines after `known.end`, and note where the newest `max` begin. */
function scan(
  handle: number,
  known: Pick<LineIndex, 'end' | 'lines' | 'starts'>,
  size: number,
  max: number,
): Pick<LineIndex, 'end' | 'lines' | 'starts'> {
  const decoder = new TextDecoder();
  let { end, lines } = known;
  let starts = [...known.starts];
  let rest: Uint8Array = new Uint8Array(0);
  for (let at = end; at < size;) {
    const bytes = readBytes(handle, at, Math.min(size, at + SCAN_BLOCK));
    if (bytes.length === 0) break;
    at += bytes.length;
    const have = joined(rest, bytes);
    const whole = have.lastIndexOf(NEWLINE) + 1;
    let start = 0;
    for (const line of whole === 0 ? [] : decoder.decode(have.subarray(0, whole - 1)).split('\n')) {
      if (parseLine(line)) {
        lines++;
        starts.push(end + start);
      }
      start = have.indexOf(NEWLINE, start) + 1;
    }
    if (starts.length > max) starts = starts.slice(-max);
    end += whole;
    rest = have.slice(whole);
  }
  return { end, lines, starts };
}
