/**
 * Saves and removes the worktrees of chats that were put away, by itself (ADR 0060, points 11 to 13). When one's turn
 * has come is for `@lotsman/core`'s `disk/over-folder.ts`; whether it may go, and how, is for `FolderKeeper.remove`,
 * the only way there is. This file counts the time, takes them one after the other, and remembers why one stayed.
 *
 * **For the one process that hosts the sessions**, from a timer. No tool leads here. Over the link a person can only
 * answer the question about the files git ignores.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  envKnob,
  folderOver,
  isDue,
  isInside,
  OVER_TIMES,
  sessionOver,
  waitOn,
  type ArchivedFolderView,
  type FolderAtStake,
  type FolderWait,
  type Over,
  type OverTimes,
  type ShelfFolders,
} from '@lotsman/core';
import type { SessionHead } from '@lotsman/session';

import type { FolderKeeper, FolderUser, KeptFolder, RemovedFolder } from './folder-keeper.ts';
import type { OwnFolders } from './own-folders.ts';
import { writePrivateFile } from './private-file.ts';

export interface ArchivedFoldersOptions {
  readonly folders: OwnFolders;
  readonly keeper: FolderKeeper;
  readonly stateDir: string;
  /** Every session there is, freshly read. Throws when they cannot be read. */
  readonly heads: () => readonly SessionHead[];
  /** Whether one works, waits for the person, or has an agent that runs. */
  readonly works: (id: string) => boolean;
  /** The person's setting. */
  readonly isOn: () => boolean;
  readonly log: (line: string) => void;
  readonly times?: OverTimes;
  /** Milliseconds that only ever go forward. */
  readonly clock?: () => number;
}

const FILE = 'archived-folders.json';

interface Kept {
  /** By the six characters. */
  readonly waits: Readonly<Record<string, FolderWait>>;
  /** *Keep Folder*: for exactly these files (`IgnoredFiles.key`). */
  readonly keeps: Readonly<Record<string, string>>;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** The mark names sessions, and nothing here has to: a session that is deleted is not looked for in this file. */
const digest = ({ mark, ...rest }: Over): Over => ({
  mark: createHash('sha256').update(mark).digest('hex').slice(0, 32),
  ...rest,
});

export class ArchivedFolders implements ShelfFolders {
  readonly #options: ArchivedFoldersOptions;
  readonly #times: OverTimes;
  readonly #clock: () => number;
  #waits: Record<string, FolderWait>;
  #keeps: Record<string, string>;
  /** When it was looked at last, in this process; what passed before that nobody saw. */
  #seenAt: number | null = null;
  #running: Promise<unknown> = Promise.resolve();
  #closed = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #changes = 0;

  constructor(options: ArchivedFoldersOptions) {
    this.#options = options;
    this.#times = options.times ?? OVER_TIMES;
    this.#clock = options.clock ?? (() => performance.now());
    const { waits, keeps } = readKept(options.stateDir);
    this.#waits = { ...waits };
    this.#keeps = { ...keeps };
  }

  /** Another number whenever the answer of `about` may be another one. */
  get changes(): number {
    return this.#changes;
  }

  /** How often it is looked: the time is counted from one look to the next. */
  get everyMs(): number {
    return this.#times.again / 12;
  }

  /** One look at all of them. Costs nothing but reading the notes while none is due. */
  pass(): Promise<void> {
    return this.#inTurn(() => this.#pass());
  }

  /** One after the other, the answers of the person included. */
  #inTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.#running.then(run);
    this.#running = mine.catch(() => undefined);
    return mine;
  }

  async #pass(): Promise<void> {
    const { folders, isOn } = this.#options;
    const now = this.#clock();
    // Later than it should be: the computer slept, or something held this process up. That is no time seen.
    const passed = this.#seenAt === null ? 0 : Math.min(now - this.#seenAt, this.everyMs * 2);
    this.#seenAt = now;
    const before = JSON.stringify(this.#waits);
    const ids = folders.ids();
    if (ids.length === 0 && before === '{}') return;
    const heads = this.#options.heads();
    // A store with nothing in it is one that was not read, or a new one. Neither says that somebody is over.
    if (heads.length === 0) return;
    if (!isOn()) this.#waits = {};
    else {
      const over = sessionOver(heads, this.#times);
      const waits: Record<string, FolderWait> = {};
      for (const id of ids) {
        const note = folders.note(id);
        const end = note?.state === 'made' ? folderOver(note, heads, over) : null;
        if (end !== null) waits[id] = waitOn(this.#waits[id], digest(end), passed);
      }
      this.#waits = waits;
    }
    if (JSON.stringify(this.#waits) !== before) this.#save();
    for (const [id, wait] of Object.entries(this.#waits)) {
      if (this.#closed) return;
      if (isDue(wait)) await this.#one(id, null);
    }
  }

  /** `agreed`: the files the person was shown and does not need. */
  async #one(id: string, agreed: string | null): Promise<void> {
    const { folders, keeper, log } = this.#options;
    const note = folders.note(id);
    const wait = this.#waits[id];
    if (note === null || wait === undefined) return;
    let result: RemovedFolder;
    try {
      result = await keeper.remove(id, {
        agreed,
        users: () => this.#users(id),
        // A person who answers is there and knows what they did in it, as with *Remove Now*.
        ...(agreed === null ? { quietMs: this.#times.again } : {}),
        ...(note.deleted?.agreed ? { most: note.deleted } : {}),
      });
    } catch (error) {
      log(`working folders: ${note.path} was kept: ${reasonOf(error)}`);
      result = { removed: false, stays: ['unknown'], ignored: null, toSave: null };
    }
    if (result.removed) {
      delete this.#waits[id];
      delete this.#keeps[id];
      log(`working folders: saved and removed ${note.path}`);
    } else {
      const { stays, ignored, toSave } = result;
      const words = stays.join(', ') || (ignored ? 'files that git ignores' : 'unknown');
      if (words !== (wait.stays?.join(', ') || (wait.ignored ? 'files that git ignores' : '')))
        log(`working folders: ${note.path} stays: ${words}`);
      const { stays: _stays, ignored: _ignored, toSave: _toSave, ...rest } = wait;
      this.#waits[id] = {
        ...rest,
        next: wait.waited + (wait.again ?? this.#times.again),
        ...(stays.length > 0 ? { stays } : {}),
        ...(toSave === null ? {} : { toSave }),
        ...(stays.length === 0 && ignored ? { ignored } : {}),
      };
    }
    this.#save();
  }

  /** Asked at each look of the keeper, so as it is right then. Everybody who is not over keeps the folder. */
  #users(id: string): readonly FolderUser[] {
    const { folders, isOn } = this.#options;
    const heads = this.#options.heads();
    const note = folders.note(id);
    if (heads.length === 0 || note === null) throw new Error('the sessions cannot be read');
    if (!isOn()) throw new Error('it was switched off');
    const over = sessionOver(heads, this.#times);
    // Also one of its own that is not found, and the case that the end is another one than was waited for.
    const end = folderOver(note, heads, over);
    const isSame = end !== null && digest(end).mark === this.#waits[id]?.mark;
    return [
      ...heads
        .filter((head) => note.sessions.includes(head.id) || isInside(head.cwd, note.path))
        .map((head) => ({
          id: head.id,
          cwd: head.cwd,
          works: over(head.id, note) === null || this.#options.works(head.id),
        })),
      ...(isSame ? [] : [{ id: '', cwd: note.path, works: true }]),
    ];
  }

  about(session: string): ArchivedFolderView | null {
    const { folders, isOn } = this.#options;
    const id = folders.ids().find((one) => folders.note(one)?.sessions.includes(session));
    const note = id === undefined ? null : folders.note(id);
    if (id === undefined || note === null) return null;
    if (note.state === 'saved' || note.state === 'deleting')
      return existsSync(note.path) ? null : { what: 'saved' };
    if (note.state !== 'made' || !isOn()) return null;
    const heads = this.#options.heads();
    const end = folderOver(note, heads, sessionOver(heads, this.#times));
    if (end === null) return { what: 'stays', why: 'session', toSave: null };
    const waits: ArchivedFolderView = {
      what: 'waits',
      ...(end.waitMs === this.#times.aged ? { long: true as const } : {}),
    };
    const wait = this.#waits[id];
    if (wait?.mark !== digest(end).mark) return waits;
    const why = wait.stays?.[0];
    if (why !== undefined) return { what: 'stays', why, toSave: wait.toSave ?? null };
    if (wait.ignored === undefined) return waits;
    return this.#keeps[id] === wait.ignored.key ? { what: 'kept' } : { what: 'asks', ignored: wait.ignored };
  }

  /** *Remove Anyway* or *Keep Folder*, to exactly the files of `key`. */
  async answer(session: string, key: string, remove: boolean): Promise<ArchivedFolderView | null> {
    const { folders } = this.#options;
    const id = folders.ids().find((one) => folders.note(one)?.sessions.includes(session));
    // Whatever it is about now, it is not what was asked.
    if (id === undefined || this.#waits[id]?.ignored?.key !== key) return this.about(session);
    if (remove) await this.#inTurn(() => this.#one(id, key));
    else {
      this.#keeps[id] = key;
      this.#save();
    }
    return this.about(session);
  }

  atStake(session: string, going: ReadonlySet<string>): Promise<FolderAtStake | null> {
    return this.#options.keeper.atStake(session, going, this.#options.heads());
  }

  forget(gone: ReadonlySet<string>, told: (session: string) => FolderAtStake | null): void {
    this.#options.keeper.leave(gone, this.#options.heads(), told);
    this.#changes++;
  }

  #save(): void {
    this.#changes++;
    const ids = new Set(this.#options.folders.ids());
    this.#keeps = Object.fromEntries(Object.entries(this.#keeps).filter(([id]) => ids.has(id)));
    try {
      const text = JSON.stringify({ waits: this.#waits, keeps: this.#keeps } satisfies Kept);
      writePrivateFile(join(this.#options.stateDir, FILE), `${text}\n`, 'archived-folders');
    } catch (error) {
      this.#options.log(`working folders: not written down: ${reasonOf(error)}`);
    }
  }

  /**
   * From now on, seldom, and not right now: at a start there is enough to do. **Only for the process that hosts the
   * sessions**, once it does.
   */
  start(): void {
    // Elsewhere nobody can tell which programs work in a folder: there the person presses *Remove Now*.
    if (process.platform === 'linux') this.#next(this.everyMs * 2);
  }

  #next(ms: number): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      this.pass()
        .catch((error: unknown) => this.#options.log(`working folders: not looked at: ${reasonOf(error)}`))
        .finally(() => this.#next(this.everyMs));
    }, ms);
  }

  /** What is being removed is finished or put back; nothing new begins. */
  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
  }
}

const isWait = (value: unknown): value is FolderWait => {
  const { mark, waited, next, again, stays, ignored } = (value ?? {}) as Record<string, unknown>;
  const { names, count, key } = (ignored ?? {}) as Record<string, unknown>;
  return (
    typeof mark === 'string' &&
    Number.isFinite(waited) &&
    Number.isFinite(next) &&
    (again === undefined || Number.isFinite(again)) &&
    (stays === undefined || Array.isArray(stays)) &&
    (ignored === undefined || (Array.isArray(names) && typeof count === 'number' && typeof key === 'string'))
  );
};

const NOTHING: Kept = { waits: {}, keeps: {} };

/** What was counted and answered until now. Unreadable: nothing, and everything is waited for anew. */
function readKept(stateDir: string): Kept {
  try {
    const { waits, keeps } = JSON.parse(readFileSync(join(stateDir, FILE), 'utf8')) as Record<string, object>;
    const of = <T>(all: object | undefined, is: (one: unknown) => one is T): Record<string, T> =>
      Object.fromEntries(Object.entries(all ?? {}).filter((entry): entry is [string, T] => is(entry[1])));
    return { waits: of(waits, isWait), keeps: of(keeps, (one) => typeof one === 'string') };
  } catch {
    return NOTHING;
  }
}

/** The person's *Keep Folder*, for whoever shows the folders in another process. */
export const keptFolders = (stateDir: string): Readonly<Record<string, string>> => readKept(stateDir).keeps;

export const withKept = (
  all: readonly KeptFolder[],
  keeps: Readonly<Record<string, string>>,
): readonly KeptFolder[] =>
  all.map((one) => ({ ...one, kept: one.ignored !== null && keeps[one.id] === one.ignored.key }));

/**
 * The length of an hour here, in milliseconds. **For tests, and only in a home of their own**: a real one always
 * waits its hour.
 */
export function overTimes(env: NodeJS.ProcessEnv = process.env): OverTimes {
  const hour = Number(envKnob(env, 'FOLDER_HOUR_MS'));
  return envKnob(env, 'DATA_DIR') && hour > 0
    ? { archived: hour, ended: 24 * hour, again: hour, aged: 14 * 24 * hour }
    : OVER_TIMES;
}
