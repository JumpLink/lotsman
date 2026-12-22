/**
 * Streamed transcript lines, written to the store in batches instead of one write per chunk.
 *
 * **Why this exists — the measured hang.** The window persisted every `session/update` chunk with its
 * own `SessionStore.append`: read, parse and sanitize the whole file, append one line, stringify the
 * whole file, fsync, rename. On the phone this runs on, with a 4.5 MB store, that is 125 ms per chunk
 * on the main thread (Node; GJS is not faster). An answer streams several chunks a second, so one chat
 * alone kept the main loop busy most of the time, and a second chat streaming beside it pushed it past
 * 100 %: input, redraws and the other chat's updates queued behind file writes until the window stopped
 * answering and was restarted. Since ADR 0042 an append adds lines to the session's own transcript file
 * (0.2 ms measured on a copy of a 66 MB store, against 416 ms for one write of the whole file); batching
 * still keeps the number of `fsync`s down.
 *
 * **The rule.** Agent output — answer, thought, tool and system lines — waits up to `delayMs` and is
 * written together with whatever else arrived for any conversation, in one locked write (`appendMany`). A line the person or the host wrote (`user`, `host`) is written at once, with
 * everything pending before it: a prompt is durable the moment it is sent, and a host entry's write
 * still throws to the caller that asked for it (`AgentSession` turns that into a rejected promise).
 *
 * **What a crash costs.** At most `delayMs` of agent output, which the agent's own `session/load`
 * replays on the next open. `flush()` before every other read or write of the store keeps the file
 * the single truth for anything that reads it in this process.
 */

import type { SessionStore } from './store.ts';
import type { TranscriptEntry } from './model.ts';

/** How long streamed agent output may wait for the next write. */
export const TURN_WRITE_DELAY_MS = 1000;

/** Arms `run` once after `delayMs`; returns what cancels it. */
export type Schedule = (run: () => void, delayMs: number) => () => void;

export interface TurnWriter {
  /** Queue lines for a conversation; written now or within `delayMs`, see the file header. */
  append(sessionId: string, entries: readonly TranscriptEntry[]): void;
  /** Write everything queued now. Call before any other read or write of the store, and on exit. */
  flush(): void;
  /** Lines waiting for the next write, over all conversations. */
  readonly pending: number;
}

export interface TurnWriterOptions {
  readonly delayMs?: number;
  readonly schedule?: Schedule;
  /** A deferred write that failed, or lines for a conversation the store no longer has. */
  readonly onError?: (message: string) => void;
}

/** Whether a batch may wait: only agent output may; a person's or the host's line is written now. */
export function deferrable(entries: readonly TranscriptEntry[]): boolean {
  return entries.every((entry) => entry.kind !== 'user' && entry.kind !== 'host');
}

const timerSchedule: Schedule = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
};

export function createTurnWriter(
  store: Pick<SessionStore, 'appendMany'>,
  options: TurnWriterOptions = {},
): TurnWriter {
  const delayMs = options.delayMs ?? TURN_WRITE_DELAY_MS;
  const schedule = options.schedule ?? timerSchedule;
  const onError =
    options.onError ?? ((message: string) => console.log(`lotsman: transcript write — ${message}`));
  // A Map keeps insertion order, so conversations are written in the order their lines first came.
  let queued = new Map<string, TranscriptEntry[]>();
  let count = 0;
  let cancel: (() => void) | null = null;

  /** Write the queue. A deferred write logs a failure (nobody is waiting on it); an on-demand one throws it. */
  const write = (deferred: boolean): void => {
    cancel?.();
    cancel = null;
    if (count === 0) return;
    const batches = queued;
    queued = new Map();
    count = 0;
    let missing: string[];
    try {
      missing = store.appendMany(batches);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!deferred) throw error;
      onError(message);
      return;
    }
    for (const id of missing) onError(`no session with id ${id}`);
  };

  const flush = (): void => write(false);

  const append = (sessionId: string, entries: readonly TranscriptEntry[]): void => {
    if (entries.length === 0) return;
    let list = queued.get(sessionId);
    if (!list) queued.set(sessionId, (list = []));
    list.push(...entries);
    count += entries.length;
    if (!deferrable(entries)) {
      write(false);
      return;
    }
    if (cancel === null) cancel = schedule(() => write(true), delayMs);
  };

  return {
    append,
    flush,
    get pending() {
      return count;
    },
  };
}
