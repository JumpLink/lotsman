/**
 * `LOTSMAN_ACP_TRACE`: the ACP wire of every agent lotsman starts, one JSON line per message, in
 * `<state dir>/acp-trace.jsonl`. Off by default. The file holds session text, so it is `0600` in a
 * `0700` directory, like the session records, and never leaves the machine.
 */
import { appendFileSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { TraceEntry } from '@lotsman/acp';

import { envKnob } from './env.ts';

export const ACP_TRACE_FILE = 'acp-trace.jsonl';

/** The trace file, or `null` when the knob is off (unset, `0`, `false`). */
export function acpTraceFile(env: Record<string, string | undefined>, stateDir: string): string | null {
  const value = envKnob(env, 'ACP_TRACE');
  if (!value || value === '0' || value.toLowerCase() === 'false') return null;
  return join(stateDir, ACP_TRACE_FILE);
}

/** A sink appending to `file`; creates the directory `0700` and the file `0600`. */
export function fileTraceSink(file: string): (entry: TraceEntry) => void {
  let ready = false;
  return (entry) => {
    if (!ready) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, '', { mode: 0o600 });
      chmodSync(file, 0o600);
      ready = true;
    }
    appendFileSync(file, `${JSON.stringify(entry)}\n`);
  };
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
