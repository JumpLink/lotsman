/**
 * `LOTSMAN_ACP_TRACE`: the ACP wire of every agent lotsman starts, one JSON line per message, in
 * `<state dir>/acp-trace.jsonl`. Off by default. The file holds session text, so it is `0600` in a
 * `0700` directory, like the session records, and never leaves the machine. It keeps the last
 * `ACP_TRACE_MAX_BYTES` at least and twice that at most: a full file becomes `acp-trace.1.jsonl`.
 */
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { TraceEntry } from '@lotsman/acp';

import { envKnob } from './env.ts';

export const ACP_TRACE_FILE = 'acp-trace.jsonl';
const ACP_TRACE_OLDER = 'acp-trace.1.jsonl';

/** The size at which the trace starts over: hours of several busy agents, still quick to search. */
export const ACP_TRACE_MAX_BYTES = 64 * 1024 * 1024;

/** The trace file, or `null` when the knob is off (unset, `0`, `false`). */
export function acpTraceFile(env: Record<string, string | undefined>, stateDir: string): string | null {
  const value = envKnob(env, 'ACP_TRACE');
  if (!value || value === '0' || value.toLowerCase() === 'false') return null;
  return join(stateDir, ACP_TRACE_FILE);
}

/**
 * Make room: a full `file` becomes the older one. One that is far over the limit was written before
 * there was a limit, and is dropped instead of being kept for another round.
 */
function rotate(file: string, maxBytes: number): void {
  // Asked each time, not counted: the window and `lotsman listen` append to the same file.
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size < maxBytes) return;
  if (size > 2 * maxBytes) return rmSync(file, { force: true });
  try {
    renameSync(file, join(dirname(file), ACP_TRACE_OLDER));
  } catch {
    // The other process moved it first; the line still goes into the new file.
  }
}

/** A sink appending to `file`; creates the directory `0700` and the file `0600`. */
export function fileTraceSink(
  file: string,
  maxBytes: number = ACP_TRACE_MAX_BYTES,
): (entry: TraceEntry) => void {
  let ready = false;
  return (entry) => {
    if (!ready) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, '', { mode: 0o600 });
      chmodSync(file, 0o600);
      ready = true;
    }
    rotate(file, maxBytes);
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  };
}

/** The trace kept in `stateDir`, the older file first; `null` when there is none. */
export function readAcpTrace(stateDir: string): string | null {
  const parts = [ACP_TRACE_OLDER, ACP_TRACE_FILE].flatMap((name) => {
    try {
      return [readFileSync(join(stateDir, name), 'utf8')];
    } catch {
      return [];
    }
  });
  return parts.length > 0 ? parts.join('') : null;
}

/**
 * Take deleted sessions out of the trace: every line of a connection that named one, its handshake and
 * whatever else ran on it included. It is a debugging aid, so a line too many may go, and one that the other
 * process adds during the rewrite may be lost. Returns the files that could not be changed.
 */
export function dropFromTrace(stateDir: string, sessionIds: readonly string[]): string[] {
  const names = sessionIds.map((id) => JSON.stringify(id).slice(1, -1));
  const left: string[] = [];
  const texts = new Map<string, string>();
  for (const name of [ACP_TRACE_OLDER, ACP_TRACE_FILE]) {
    const file = join(stateDir, name);
    if (!statSync(file, { throwIfNoEntry: false })) continue;
    try {
      texts.set(file, readFileSync(file, 'utf8'));
    } catch {
      left.push(file);
    }
  }
  // Mostly there is nothing to find, and then nothing is parsed or written.
  if (![...texts.values()].some((text) => names.some((name) => text.includes(name)))) return left;
  const connOf = (raw: string): string | null => {
    try {
      const { run, conn } = JSON.parse(raw) as Partial<TraceEntry>;
      return conn === undefined ? null : `${run ?? ''}:${conn}`;
    } catch {
      return null;
    }
  };
  const conns = new Set<string>();
  for (const text of texts.values())
    for (const raw of text.split('\n')) {
      const conn = names.some((name) => raw.includes(name)) ? connOf(raw) : null;
      if (conn !== null) conns.add(conn);
    }
  for (const [file, text] of texts) {
    const kept = text.split('\n').filter((raw) => {
      if (raw === '') return false;
      const conn = connOf(raw);
      return conn === null ? !names.some((name) => raw.includes(name)) : !conns.has(conn);
    });
    try {
      writeFileSync(`${file}.tmp`, kept.map((raw) => `${raw}\n`).join(''), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      rmSync(`${file}.tmp`, { force: true });
      left.push(file);
    }
  }
  return left;
}

let defaultSink: ((entry: TraceEntry) => void) | null = null;

/** Set once by the app at start (it knows the state directory); `openAgent` traces through it. */
export function setAcpTrace(sink: ((entry: TraceEntry) => void) | null): void {
  defaultSink = sink;
}

export function acpTraceSink(): ((entry: TraceEntry) => void) | null {
  return defaultSink;
}

/**
 * The trace lines of one session from a trace file's text: every line of each connection that ever
 * named `sessionId` (its handshake included, which never names it), oldest first, the last `last`.
 * A line that is not an entry is skipped.
 */
export interface TraceFilter {
  /** Only this ACP method: its requests and notifications, plus the answers to those requests. */
  readonly method?: string;
  /** Only entries at or after this ISO time. */
  readonly since?: string;
}

export function traceOfSession(
  text: string,
  sessionId: string,
  last: number,
  filter: TraceFilter = {},
): string[] {
  const entries: { conn: string | undefined; raw: string; line: string; at: string }[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    try {
      const entry = JSON.parse(raw) as Partial<TraceEntry>;
      if (typeof entry.line !== 'string') continue;
      entries.push({
        // Entries from before `run` existed keep their bare number.
        conn: entry.conn === undefined ? undefined : `${entry.run ?? ''}:${entry.conn}`,
        raw,
        line: entry.line,
        at: typeof entry.at === 'string' ? entry.at : '',
      });
    } catch {
      // not an entry
    }
  }
  const named = `"${sessionId}"`;
  const conns = new Set(entries.filter((e) => e.line.includes(named)).map((e) => e.conn));
  let mine = entries.filter((e) => (e.conn === undefined ? e.line.includes(named) : conns.has(e.conn)));
  if (filter.method !== undefined) {
    const ids = new Set<string>();
    mine = mine.filter((e) => {
      let message: { id?: unknown; method?: unknown };
      try {
        message = JSON.parse(e.line) as typeof message;
      } catch {
        return false;
      }
      const key = `${e.conn}:${JSON.stringify(message.id)}`;
      if (message.method === filter.method) {
        if (message.id !== undefined) ids.add(key);
        return true;
      }
      return message.method === undefined && message.id !== undefined && ids.has(key);
    });
  }
  if (filter.since !== undefined) {
    const since = Date.parse(filter.since);
    mine = mine.filter((e) => Date.parse(e.at) >= since);
  }
  return mine.slice(Math.max(0, mine.length - last)).map((e) => e.raw);
}
