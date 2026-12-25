/**
 * Removes the temporary folders of sessions that have ended, by itself (ADR 0057 point 18). The rules are
 * `@lotsman/core`'s `disk/session-folders.ts`; this file looks, in processes of their own, and removes.
 *
 * **For the one process that hosts the sessions**, from a timer. Nothing calls it over a link, there is no tool
 * and no setting for it, so neither an agent nor a paired device can start it or change its rule.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  COMMITS_SCRIPT,
  folderEndedAt,
  folderKeptBecause,
  folderLookFrom,
  inUseFrom,
  isAllPushed,
  isInside,
  isOpen,
  isSafeCheckout,
  LEAVING,
  LOOK_SCRIPT,
  QUIET_MS,
  REMOVE_SCRIPT,
  REPOSITORY_SCRIPT,
  repositoryFrom,
  usePattern,
  USE_SCRIPT,
  worktreeStateFrom,
  type FolderKept,
  type FolderLook,
  type InUse,
  type Repository,
} from '@lotsman/core';
import { archivedIds, localParentOf, type SessionHead } from '@lotsman/session';

import { runQuietly } from './disk-script.ts';
import { writePrivateFile } from './private-file.ts';
import { questionBook } from './question-state.ts';
import type { FolderNote, SessionFolders } from './session-tmp.ts';
import { INSPECT_SCRIPT } from './worktree-desk.ts';

const LOOK_MS = 60_000;
const ONE_MS = 20_000;
/** More checkouts than this in one folder are not gone through; the folder stays. */
const CHECKOUTS_MOST = 50;

/** So many notes are read before the main loop has its turn again. */
const AT_ONCE = 10;
const breath = (): Promise<void> => new Promise((done) => setTimeout(done, 1));

const FIRST_MS = 10 * 60_000;
const EVERY_MS = 60 * 60_000;

/** Why a folder stayed at the last look, and when it is worth another one. */
export interface KeptNote {
  readonly at: number;
  readonly because: readonly FolderKept[];
  readonly again: number;
}

export interface CleanerOptions {
  readonly folders: SessionFolders;
  readonly stateDir: string;
  /** Every session there is, freshly read. Throws when they cannot be read. */
  readonly heads: () => readonly SessionHead[];
  readonly log: (line: string) => void;
  readonly now?: () => number;
  /**
   * For a person who looks at *Disk Use*: the folders of sessions that go on, but whose agent does not run, of
   * which this says so. Without it only what has ended counts, and that goes by itself.
   */
  readonly rests?: (session: string) => boolean;
}

/** The temporary folder of sessions that rest, which a person may empty. */
export interface RestingFolder {
  readonly name: string;
  readonly sessions: readonly string[];
  readonly bytes: number;
}

export interface PassResult {
  readonly removed: readonly string[];
  readonly kept: ReadonlyMap<string, readonly FolderKept[]>;
}

/** When each archived session was put away: by itself, or with what it hangs under. */
function archivedTimes(heads: readonly SessionHead[]): (id: string) => number | null {
  const byId = new Map(heads.map((head) => [head.id, head]));
  const away = archivedIds(heads);
  return (id) => {
    if (!away.has(id)) return null;
    const seen = new Set<string>();
    for (let at = byId.get(id); at && !seen.has(at.id);) {
      seen.add(at.id);
      if (at.archivedAt !== undefined) return Date.parse(at.archivedAt);
      const up = localParentOf(at);
      at = up === null ? undefined : byId.get(up);
    }
    return null;
  };
}

export const keptFile = (stateDir: string): string => join(stateDir, 'session-tmp-kept.json');

export class SessionTmpCleaner {
  readonly #options: CleanerOptions;
  readonly #now: () => number;
  #kept: Record<string, KeptNote>;
  #running: Promise<PassResult> | null = null;

  constructor(options: CleanerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#kept = readKept(options.stateDir);
  }

  /** One look at everything that may go. Costs nothing but reading the notes while nothing may. */
  pass(): Promise<PassResult> {
    this.#running ??= this.#pass().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #pass(): Promise<PassResult> {
    const { folders } = this.#options;
    const names = folders.names();
    const root = names.length > 0 ? folders.root : '';
    const endedAt = this.#ends(root);
    const due: string[] = [];
    for (const [at, name] of names.entries()) {
      if (at % AT_ONCE === 0) await breath();
      if (this.#isDue(root, name, endedAt)) due.push(name);
    }
    const removed: string[] = [];
    const kept = new Map<string, readonly FolderKept[]>();
    const use = due.length > 0 ? await this.#inUse(root) : null;
    for (const name of due) {
      await breath();
      const because = await this.#one(root, name, use);
      if (because === null) removed.push(name);
      else kept.set(name, because);
    }
    this.#remember(names, removed, kept);
    return { removed, kept };
  }

  /** With `rests`: the folders a person may have removed, largest first. What has a reason to stay is left out. */
  async resting(): Promise<readonly RestingFolder[]> {
    const { folders } = this.#options;
    const names = folders.names();
    if (names.length === 0) return [];
    const root = folders.root;
    const ends = this.#ends(root);
    const found: RestingFolder[] = [];
    let use: InUse | null = null;
    for (const [at, name] of names.entries()) {
      if (at % AT_ONCE === 0) await breath();
      const [note, path] = [folders.note(name), join(root, name)];
      if (note === null || ends(note, name) === null || !existsSync(path) || isEmpty(path)) continue;
      use ??= await this.#inUse(root);
      const look = await this.#look(path);
      if (look === null || this.#because(note, look, use, name).length > 0) continue;
      if ((await this.#outsideWorktrees(path, look)) === null) continue;
      found.push({ name, sessions: note.sessions, bytes: look.bytes });
    }
    return found.sort((a, b) => b.bytes - a.bytes);
  }

  /** With `rests`: remove one of them, by every rule but the end of its sessions. */
  async removeResting(name: string): Promise<boolean> {
    const { folders } = this.#options;
    const root = folders.root;
    if (!folders.names().includes(name) || existsSync(join(root, LEAVING + name))) return false;
    return (await this.#one(root, name, await this.#inUse(root))) === null;
  }

  /** Whether a look is worth it: cheap, from the notes alone. */
  #isDue(root: string, name: string, endOf: (note: FolderNote, name: string) => number | null): boolean {
    const note = this.#options.folders.note(name);
    if (note === null) return false;
    const last = this.#kept[name];
    if (last && this.#now() < last.again && note.openedAt <= last.at) return false;
    if (existsSync(join(root, LEAVING + name)) || !existsSync(join(root, name))) return true;
    const endedAt = endOf(note, name);
    return endedAt === null || this.#now() - Math.max(endedAt, note.openedAt) < QUIET_MS
      ? isEmpty(join(root, name))
      : true;
  }

  /**
   * When everybody a folder belongs to had ended, as the sessions are right now; `null` while one goes on. One
   * that goes on and works in the folder counts too: a session can end after it gave a child a worktree in there.
   */
  #ends(root: string): (note: FolderNote, name: string) => number | null {
    const now = new Date(this.#now());
    const questions = questionBook(this.#options.stateDir, () => now).read();
    const heads = this.#options.heads();
    const archivedAt = archivedTimes(heads);
    const guests = heads.filter(({ id, cwd }) => cwd?.startsWith(`${root}/`) && archivedAt(id) === null);
    const about = {
      archivedAt,
      asks: (id: string) =>
        questions.some((q) => q.sessionId === id && q.origin === undefined && isOpen(q, now)),
    };
    const { rests } = this.#options;
    /** 0: nobody asks for an end, so only the folder's own times count. */
    const restsNow = (note: FolderNote): number | null =>
      note.sessions.length > 0 && note.tasks.length === 0 && note.sessions.every((id) => rests!(id))
        ? 0
        : null;
    return (note, name) => {
      const isUsed = guests.some(
        ({ id, cwd }) =>
          isInside(cwd, join(root, name)) &&
          !note.sessions.includes(id) &&
          !this.#options.folders.hasEnded(id),
      );
      const at = isUsed ? null : folderEndedAt(note, about);
      // What has ended is not offered: it goes by itself.
      if (rests) return isUsed || at !== null ? null : restsNow(note);
      return at === null ? null : Math.max(at, note.leftAt ?? 0);
    };
  }

  /** `null`: it is gone. */
  async #one(root: string, name: string, use: InUse | null): Promise<readonly FolderKept[] | null> {
    const { folders, log } = this.#options;
    const note = folders.note(name);
    if (note === null) return ['unknown'];
    const [path, leaving] = [join(root, name), join(root, LEAVING + name)];
    if (existsSync(leaving)) return this.#finish(root, name, use);
    if (!existsSync(path)) {
      // Made right after its note is written.
      if (this.#now() - note.openedAt < QUIET_MS) return ['recent'];
      return this.#drop(root, name, note) ? null : ['goes-on'];
    }

    if (isEmpty(path)) return this.#emptyOne(root, name, note, use);
    const look = await this.#look(path);
    const because = this.#because(note, look, use, name);
    if (because.length > 0 || look === null) return because;
    const worktrees = await this.#outsideWorktrees(path, look);
    if (worktrees === null) return ['work'];
    if (worktrees.length > 0) {
      const still = this.#because(note, look, await this.#inUse(root), name);
      if (still.length > 0) return still;
    }
    for (const { common, at } of worktrees) {
      // From its repository, which would go on listing it. Never with `--force`: git looks once more.
      const argv = ['git', `--git-dir=${common}`, 'worktree', 'remove', '--', at];
      if ((await runQuietly(argv, { limitMs: null })).code !== 0) return ['work'];
    }
    const before = worktrees.length > 0 ? await this.#look(path) : look;
    if (before === null) return ['unknown'];

    // Out of the way first, and then the last look: whoever starts now gets a new folder, and nothing can come
    // into this one by its name any more.
    renameSync(path, leaving);
    const [after, usedNow] = [await this.#look(leaving), await this.#inUse(root)];
    const noteNow = folders.note(name);
    const again =
      noteNow === null || after === null
        ? (['unknown'] as const)
        : this.#because(noteNow, { ...after, changedAt: look.changedAt }, usedNow, name);
    const changed = JSON.stringify(noteNow) !== JSON.stringify(note) || after?.changedAt !== before.changedAt;
    if (again.length > 0 || changed) {
      try {
        // Also over the empty folder a new start has made.
        renameSync(leaving, path);
      } catch {
        // The new one has files in it already. Left as `x-`, this one would pass for a removal that was cut off.
        try {
          folders.adopt(leaving, note);
        } catch (error) {
          log(`temporary files: ${name} could not be put back: ${reasonOf(error)}`);
        }
      }
      return again.length > 0 ? again : ['recent'];
    }
    return this.#remove(root, name, before.bytes, note);
  }

  /** `rmdir` takes nothing but an empty folder, so there is nothing to look at and nothing to say. */
  #emptyOne(root: string, name: string, note: FolderNote, use: InUse | null): readonly FolderKept[] | null {
    const { folders } = this.#options;
    const path = join(root, name);
    const nothing = {
      changedAt: null,
      bytes: 0,
      otherUser: false,
      otherDisk: false,
      checkouts: [],
      heads: [],
    };
    const because = this.#because(note, nothing, use, name);
    if (because.length > 0) return because;
    try {
      rmdirSync(path);
    } catch {
      return ['recent'];
    }
    // An agent that another process started just now counts on it.
    if (JSON.stringify(folders.note(name)) !== JSON.stringify(note)) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      return ['recent'];
    }
    this.#drop(root, name, note);
    return null;
  }

  /**
   * The note goes after its folder. Not yet while it is what says that a session has ended which worked in the
   * folder of another one: that folder would wait for it for ever.
   */
  #drop(root: string, name: string, note: FolderNote | null): boolean {
    const isAsked = this.#options.heads().some(({ id, cwd }) => {
      if (note?.ended?.[id] === undefined || !cwd?.startsWith(`${root}/`)) return false;
      const other = cwd.slice(root.length + 1).split('/')[0]!;
      return other !== name && existsSync(join(root, other));
    });
    if (!isAsked) this.#options.folders.drop(name);
    return !isAsked;
  }

  /** A removal that was cut off, by a crash or a shutdown. Still a day of quiet, in case the last look was not made. */
  async #finish(root: string, name: string, use: InUse | null): Promise<readonly FolderKept[] | null> {
    const look = await this.#look(join(root, LEAVING + name));
    const about = { goesOn: false, used: use === null ? null : use.folders.has(name), lastAt: 0 };
    const because = folderKeptBecause(look, about, this.#now());
    const note = this.#options.folders.note(name);
    return because.length > 0 ? because : this.#remove(root, name, look?.bytes ?? 0, note);
  }

  async #remove(
    root: string,
    name: string,
    bytes: number,
    note: FolderNote | null,
  ): Promise<readonly FolderKept[] | null> {
    const { folders, log } = this.#options;
    const leaving = join(root, LEAVING + name);
    // No limit: ended halfway, half a folder would be left until the next pass.
    await runQuietly(['sh', '-c', REMOVE_SCRIPT], { input: `${leaving}\n`, limitMs: null });
    if (existsSync(leaving)) return ['unknown'];
    // Its session came back meanwhile: the note is about the new folder now, even before that is made.
    const isSame = JSON.stringify(folders.note(name)) === JSON.stringify(note);
    if (isSame && !existsSync(join(root, name))) this.#drop(root, name, note);
    log(`temporary files: removed ${name}, ${Math.round(bytes / 1_000_000)} MB`);
    return null;
  }

  #because(
    note: FolderNote,
    look: FolderLook | null,
    use: InUse | null,
    name: string,
  ): readonly FolderKept[] {
    const endedAt = this.#ends(this.#options.folders.root)(note, name);
    const used =
      use === null ? null : use.folders.has(name) || note.scopes.some((one) => use.scopes.has(one));
    const lastAt = Math.max(note.openedAt, endedAt ?? 0);
    return folderKeptBecause(look, { goesOn: endedAt === null, used, lastAt }, this.#now());
  }

  async #look(path: string): Promise<FolderLook | null> {
    return folderLookFrom(await run(LOOK_SCRIPT, path, LOOK_MS));
  }

  async #inUse(root: string): Promise<InUse | null> {
    return inUseFrom(await run(USE_SCRIPT, usePattern(root), ONE_MS));
  }

  /**
   * Whether every checkout in the folder is safe to lose (`null` when not), and which of them are worktrees of a
   * repository that stays.
   */
  async #outsideWorktrees(
    folder: string,
    look: FolderLook,
  ): Promise<readonly { readonly common: string; readonly at: string }[] | null> {
    const isBare = (head: string): boolean => {
      const dir = head.slice(0, -'/HEAD'.length);
      return existsSync(join(dir, 'objects')) && existsSync(join(dir, 'refs'));
    };
    if (look.checkouts.length > CHECKOUTS_MOST || look.heads.some(isBare)) return null;
    // Outside the temporary folders it is the person's own repository, and its settings are theirs.
    const places = [folder.slice(0, folder.lastIndexOf('/')), '/tmp', '/var/tmp'];
    const repositories: { path: string; repository: Repository }[] = [];
    for (const path of look.checkouts) {
      if (!isInside(path, folder)) return null;
      const repository = repositoryFrom(await run(REPOSITORY_SCRIPT, path, ONE_MS));
      if (repository === null) return null;
      if (!repository.isPlain && places.some((place) => isInside(repository.common, place))) return null;
      repositories.push({ path, repository });
    }
    // Only when all of them are known: `git status` in one goes into those that are nested in it.
    const worktrees: { common: string; at: string }[] = [];
    for (const { path, repository } of repositories) {
      const outside = !isInside(repository.common, folder);
      const state = worktreeStateFrom(await run(INSPECT_SCRIPT, path, ONE_MS), path);
      const allPushed = !repository.isLinked && isAllPushed(await run(COMMITS_SCRIPT, path, ONE_MS));
      if (!isSafeCheckout(folder, { path, repository, state, allPushed }, this.#now())) return null;
      if (repository.isLinked && outside) worktrees.push({ common: repository.common, at: path });
    }
    return worktrees;
  }

  /** What stays says why, once; a folder that has to wait is not gone through every hour. */
  #remember(
    names: readonly string[],
    removed: readonly string[],
    kept: ReadonlyMap<string, readonly FolderKept[]>,
  ): void {
    const now = this.#now();
    const next: Record<string, KeptNote> = {};
    for (const name of names) {
      const last = this.#kept[name];
      const because = kept.get(name);
      if (removed.includes(name)) continue;
      if (because === undefined) {
        if (last) next[name] = last;
        continue;
      }
      const waits = because.every((reason) => reason === 'program');
      next[name] = { at: now, because, again: now + (waits ? EVERY_MS : QUIET_MS) };
      const words = because.join(', ');
      const isNews = because.some((reason) => reason !== 'goes-on' && reason !== 'recent');
      if (isNews && words !== last?.because.join(', '))
        this.#options.log(`temporary files: ${name} stays: ${words}`);
    }
    if (JSON.stringify(next) === JSON.stringify(this.#kept)) return;
    this.#kept = next;
    try {
      writePrivateFile(keptFile(this.#options.stateDir), `${JSON.stringify(next)}\n`, 'tmp-kept');
    } catch (error) {
      this.#options.log(`temporary files: not kept: ${reasonOf(error)}`);
    }
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const run = async (script: string, input: string, limitMs: number): Promise<string> =>
  (await runQuietly(['sh', '-c', script], { input: `${input}\n`, limitMs })).stdout;

/** Whether nothing at all is in it. A link or a file with its name is not a folder of ours. */
function isEmpty(path: string): boolean {
  try {
    return lstatSync(path).isDirectory() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

function readKept(stateDir: string): Record<string, KeptNote> {
  try {
    const value = JSON.parse(readFileSync(keptFile(stateDir), 'utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, KeptNote>).filter(
        ([, one]) =>
          typeof one?.at === 'number' && typeof one.again === 'number' && Array.isArray(one.because),
      ),
    );
  } catch {
    return {};
  }
}

/** Seldom, from now on. For the process that hosts the sessions, and only while it does. */
export function cleanSessionTmp(options: CleanerOptions): { close(): void } {
  const cleaner = new SessionTmpCleaner(options);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const next = (ms: number): void => {
    if (closed) return;
    timer = setTimeout(() => {
      cleaner
        .pass()
        .catch((error: unknown) => options.log(`temporary files: not looked at: ${reasonOf(error)}`))
        .finally(() => next(EVERY_MS));
    }, ms);
  };
  next(FIRST_MS);
  return {
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
    },
  };
}
