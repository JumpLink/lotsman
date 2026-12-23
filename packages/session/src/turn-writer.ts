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
 *
 * **What a failed write costs.** Nothing at first: the lines stay queued and are tried again, later each
 * time. After `MAX_TRIES` deferred writes they are given up, so a conversation whose file is broken does
 * not make every `flush()` throw for good. Only the caller's own `user` or `host` line leaves the queue at
 * once: its caller was told that it failed and may send it again.
 */

import type { SessionStore } from './store.ts';
import type { TranscriptEntry } from './model.ts';

/** How long streamed agent output may wait for the next write. */
export const TURN_WRITE_DELAY_MS = 1000;

/** How many deferred writes a conversation's lines get: at the default delay, about half a minute. */
export const MAX_TRIES = 5;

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
  /** Deferred writes that failed so far, per conversation with lines still queued. */
  const tries = new Map<string, number>();
  let cancel: (() => void) | null = null;

  const arm = (): void => {
    if (cancel !== null || queued.size === 0) return;
    cancel = schedule(writeLater, delayMs * 2 ** Math.max(0, ...tries.values()));
  };

  /** Write the queue. What fails stays in it and is returned; the caller arms the next try. */
  const write = (): ReadonlyMap<string, Error> => {
    cancel?.();
    cancel = null;
    if (queued.size === 0) return new Map();
    const batches = queued;
    let failed: ReadonlyMap<string, Error>;
    try {
      const result = store.appendMany(batches);
      failed = result.failed;
      for (const id of result.missing) onError(`no session with id ${id}`);
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      failed = new Map([...batches.keys()].map((id) => [id, error]));
    }
    queued = new Map([...batches].filter(([id]) => failed.has(id)));
    for (const id of tries.keys()) if (!queued.has(id)) tries.delete(id);
    return failed;
  };

  /** The timer's write: nobody waits on it, so a failure is reported, and counted. */
  const writeLater = (): void => {
    for (const [id, error] of write()) {
      const count = (tries.get(id) ?? 0) + 1;
      if (count < MAX_TRIES) {
        tries.set(id, count);
        onError(`${error.message} (will try again)`);
      } else {
        onError(`${error.message} (gave up, ${queued.get(id)?.length ?? 0} lines lost)`);
        queued.delete(id);
        tries.delete(id);
      }
    }
    arm();
  };

  const flush = (): void => {
    const [error] = write().values();
    arm();
    if (error) throw error;
  };

  const append = (sessionId: string, entries: readonly TranscriptEntry[]): void => {
    if (entries.length === 0) return;
    const list = queued.get(sessionId) ?? [];
    list.push(...entries);
    queued.set(sessionId, list);
    if (deferrable(entries)) return arm();
    const failed = write();
    const own = failed.get(sessionId);
    if (own) {
      list.splice(list.length - entries.length);
      if (list.length === 0) queued.delete(sessionId);
    }
    arm();
    if (own) throw own;
    // Another conversation's lines are not this caller's business; they are tried again.
    for (const error of failed.values()) onError(`${error.message} (will try again)`);
  };

  return {
    append,
    flush,
    get pending() {
      return [...queued.values()].reduce((sum, list) => sum + list.length, 0);
    },
  };
}
