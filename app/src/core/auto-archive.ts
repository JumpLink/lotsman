/**
 * Puts chats nobody touched for a while into the archive, by itself (ADR 0067). Which ones is for `@lotsman/core`'s
 * `host/aged-sessions.ts`, and whether one works for the shelf, the only way into the archive. This file looks now and
 * then, keeps the clock, and holds back what waits for the person.
 *
 * **For the one process that hosts the sessions**, from a timer. No tool and no call over a link starts it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  agedSessions,
  envKnob,
  lookAt,
  parseAgeClock,
  type AgeClock,
  type AgedNews,
  type SessionShelf,
} from '@lotsman/core';
import type { SessionHead } from '@lotsman/session';

import { journalFile } from './host-turns.ts';
import { interruptedFile } from './interrupted.ts';
import { MAIN_PIN_FILE } from './main-session.ts';
import { writePrivateFile } from './private-file.ts';
import { unsentFile } from './unsent-store.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Not while everything starts. */
const FIRST_MS = 15 * MINUTE;
const EVERY_MS = 3 * 60 * MINUTE;
/** So many are put away before the main loop has its turn again: each is a file that is written. */
const AT_ONCE = 10;
const breath = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

const FILE = 'auto-archive.json';

/** What is kept of it: how much time was seen, and whether the person knows. No session is named. */
export class AutoArchiveState implements AgedNews {
  readonly #file: string;
  #kept: { clock: AgeClock | null; told: boolean } | null = null;

  constructor(stateDir: string) {
    this.#file = join(stateDir, FILE);
  }

  /** Written down with every look, also while nothing is archived: whoever switches it on later has the time. */
  look(now: number): AgeClock {
    const { clock, told } = this.#read();
    const next = lookAt(clock, now);
    this.#write({ clock: next, told });
    return next;
  }

  isTold(): boolean {
    return this.#read().told;
  }

  setTold(): void {
    const kept = this.#read();
    if (!kept.told) this.#write({ ...kept, told: true });
  }

  #read(): { clock: AgeClock | null; told: boolean } {
    if (this.#kept) return this.#kept;
    let value: Record<string, unknown> = {};
    try {
      value = (JSON.parse(readFileSync(this.#file, 'utf8')) ?? {}) as Record<string, unknown>;
    } catch {
      // The first look, or nobody can read it: the time begins now.
    }
    this.#kept = { clock: parseAgeClock(value['clock']), told: value['told'] === true };
    return this.#kept;
  }

  #write(kept: { clock: AgeClock | null; told: boolean }): void {
    this.#kept = kept;
    writePrivateFile(this.#file, `${JSON.stringify(kept)}\n`, 'auto-archive');
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A file that is not there says nothing; one that cannot be read throws, and then nothing is archived. */
function contentOf(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isObject(value)) throw new Error(file);
  return value;
}

/**
 * The sessions that wait for something, by what this profile has written down: words that were not sent, a turn to be
 * continued, a question or a notice that is still owed. And the main sessions of all profiles.
 */
export function waitingSessions(stateDir: string): ReadonlySet<string> {
  const unfinished = contentOf(interruptedFile(stateDir));
  const list = (key: string): unknown[] => (Array.isArray(unfinished[key]) ? unfinished[key] : []);
  const idOf = (entry: unknown): unknown => (isObject(entry) ? entry['id'] : entry);
  const keys = (value: unknown): string[] => (isObject(value) ? Object.keys(value) : []);
  const pins = contentOf(join(stateDir, MAIN_PIN_FILE))['sessions'];
  return new Set(
    [
      ...keys(contentOf(unsentFile(stateDir))),
      ...keys(contentOf(journalFile(stateDir))),
      ...[...list('sessions'), ...list('lost'), ...list('awaited')].map(idOf),
      ...keys(unfinished['notices']),
      ...(isObject(pins) ? Object.values(pins) : []),
    ].filter((id): id is string => typeof id === 'string'),
  );
}

export interface AutoArchiveOptions {
  readonly stateDir: string;
  readonly state: AutoArchiveState;
  readonly shelf: Pick<SessionShelf, 'archiveAged'>;
  /** Every session of the person, freshly read. Throws when they cannot be read. */
  readonly heads: () => readonly SessionHead[];
  /** Whether a window has it open right now, or its agent waits for something. */
  readonly isOpen: (id: string) => boolean;
  /** The setting; 0 is never, and so is one nobody can read. */
  readonly days: () => number;
  readonly log: (line: string) => void;
  readonly now?: () => number;
  readonly firstMs?: number;
}

export class AutoArchive {
  readonly #options: AutoArchiveOptions;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(options: AutoArchiveOptions) {
    this.#options = options;
  }

  /** One look. Returns what went into the archive. */
  async pass(): Promise<readonly string[]> {
    const { state, shelf, stateDir, heads, isOpen, days, log } = this.#options;
    const clock = state.look((this.#options.now ?? Date.now)());
    const gone: string[] = [];
    const tried = new Set<string>();
    while (!this.#closed) {
      // Everything anew each time: the person goes on working meanwhile.
      const after = days() * DAY;
      if (after <= 0) break;
      const waiting = waitingSessions(stateDir);
      const due = agedSessions(heads(), clock, after, (id) => waiting.has(id) || isOpen(id))
        .filter((id) => !tried.has(id))
        .slice(0, AT_ONCE);
      if (due.length === 0) break;
      for (const id of due) tried.add(id);
      gone.push(...shelf.archiveAged(due).done);
      await breath();
    }
    if (gone.length > 0) log(`archived ${gone.length} chats nobody touched for ${days()} days`);
    return gone;
  }

  /** From now on, seldom. */
  start(): void {
    this.#next(this.#options.firstMs ?? FIRST_MS);
  }

  #next(ms: number): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      this.pass()
        .catch((error: unknown) =>
          this.#options.log(`not archived: ${error instanceof Error ? error.message : String(error)}`),
        )
        .finally(() => this.#next(EVERY_MS));
    }, ms);
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
  }
}

/** When it is looked first, in milliseconds. **For tests, and only in a home of their own.** */
export function firstLookMs(env: NodeJS.ProcessEnv = process.env): number {
  const ms = Number(envKnob(env, 'AUTO_ARCHIVE_MS'));
  return envKnob(env, 'DATA_DIR') && ms > 0 ? ms : FIRST_MS;
}
