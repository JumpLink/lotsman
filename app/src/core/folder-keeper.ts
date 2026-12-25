/**
 * Saves the worktree of a chat to a file and removes the folder, and brings it back (ADR 0060, points 9 to 20). The
 * rules and scripts are `@lotsman/core`'s `disk/saved-folder.ts`; this file takes the steps, one after the other.
 *
 * **At every moment the whole folder or a checked bundle is there.** Each step that is done is written down before the
 * next one begins, so whoever comes after a crash (`settle`) knows which of the two counts: up to the last look the
 * folder, and it gets its name back; from then on the bundle, and the rest of the folder goes.
 *
 * Nothing here runs by itself. A removal is a person's yes to this one folder, or its chat was put away an hour ago
 * (`archived-folders.ts`). Both take the same steps.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  DELETE_SCRIPT,
  folderStateFrom,
  FORGET_SCRIPT,
  hasNoChat,
  folderLookFrom,
  isInside,
  LOOK_SCRIPT,
  MOST_SAVED_BYTES,
  NotRemadeError,
  NotRestoredError,
  OLD_USE_SCRIPT,
  oldUseFrom,
  OWN_FOLDER_LOCK,
  ownBranchName,
  remadeFrom,
  REMAKE_SCRIPT,
  RESTORE_SCRIPT,
  restoredFrom,
  SAVE_SCRIPT,
  WHOSE_SCRIPT,
  type DeletedChat,
  type FolderAtStake,
  type FolderState,
  type FolderStays,
  type IgnoredFiles,
  type OldUse,
  type OwnFolderNote,
  type ReturnedFolder,
  type SavedFolderView,
  type SavedState,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';
import { without, type OwnFolders } from './own-folders.ts';
import { UpdateLock, type ProcessView } from './update-lock.ts';

const LOOK_MS = 60_000;
const USE_MS = 30_000;
const AT_ONCE = 3;
/** A message waits so long for a removal that has just begun. Deleting a large folder takes some seconds. */
const PATIENCE_MS = 120_000;
const BUSY_MS = 250;
/** Of the files a filter did not bring back, so many are named. */
const MISSING_SHOWN = 20;

/** The steps, in their order. What a test stops at. */
export type KeeperStep =
  | 'saved'
  | 'bundle-in-place'
  | 'removal-noted'
  | 'renamed'
  | 'looked-again'
  | 'deletion-noted'
  | 'deleted'
  | 'forgotten'
  | 'restore-noted'
  | 'restored'
  | 'back-in-place'
  | 'remade';

export interface FolderKeeperOptions {
  readonly folders: OwnFolders;
  readonly log: (line: string) => void;
  readonly now?: () => number;
  readonly mostBytes?: number;
  /** For tests. `at` is the shell function the scripts call with the name of a part; `after` follows each step. */
  readonly stops?: { readonly at?: string; readonly after?: (step: KeeperStep) => void | Promise<void> };
  readonly process?: ProcessView;
  /** At the lowest priority: for what nobody waits for. */
  readonly gentle?: boolean;
  /** What programs have to do with some folders. Of the whole computer, so a test that is not about it says it itself. */
  readonly use?: (places: readonly string[]) => Promise<OldUse | null>;
}

/** One of Lotsman's own worktrees, for a person to look at. */
export interface KeptFolder {
  readonly id: string;
  /** Where it is; for one that is saved, where it was and comes back to. */
  readonly path: string;
  readonly repository: string;
  readonly branch: string | null;
  /** The sessions it belongs to, and those that work in it. */
  readonly sessions: readonly string[];
  /** Its folder is gone, and this is what is saved. */
  readonly saved: SavedState | null;
  /** Something is at its place, such as the empty folder the chat went on in. Until that is moved it cannot come back. */
  readonly replaced: boolean;
  /** The size of the bundle, when that is all there is. */
  readonly bytes: number | null;
  readonly stays: readonly FolderStays[];
  readonly ignored: IgnoredFiles | null;
  readonly toSave: number | null;
  /** Its last chat was deleted, so what is removed now is not kept for anybody. */
  readonly deleted: boolean;
  /** The person said *Keep Folder* to its ignored files. */
  readonly kept?: boolean;
}

export interface FolderUser {
  readonly id: string;
  readonly cwd: string;
  /** It works, waits for the person, or has an agent that runs. For a removal by itself: it is not over. */
  readonly works: boolean;
}

/** Where a session works; every one there is, for who else has a folder. */
export type SessionPlace = Pick<FolderUser, 'id' | 'cwd'>;

export type AskUsers = () => readonly FolderUser[] | Promise<readonly FolderUser[]>;

export interface RemoveRequest {
  /** `IgnoredFiles.key` of the files the person was shown and does not need. */
  readonly agreed: string | null;
  /** Asked again at each look: a session can begin at any moment. Rejects when nobody knows, and the folder stays. */
  readonly users: AskUsers;
  /** Nothing in it may have changed for so long. */
  readonly quietMs?: number;
  /** The most that may be nowhere else, when somebody was told so much and it is not kept. */
  readonly most?: { readonly commits: number; readonly files: number };
  /** The person was told that nothing of it is kept, because its chat is deleted. */
  readonly forGood?: boolean;
}

export type RemovedFolder =
  | { readonly removed: true; readonly saved: SavedState }
  | {
      readonly removed: false;
      readonly stays: readonly FolderStays[];
      /** The files nobody agreed to yet. */
      readonly ignored: IgnoredFiles | null;
      readonly toSave: number | null;
    };

export interface RestoredFolder {
  readonly note: OwnFolderNote;
  /** The branch it is on now; `null`: on none, as it was. */
  readonly branch: string | null;
  /** The branch it was on, when that one has moved on or is in use elsewhere. */
  readonly before: string | null;
  /** Files a filter of the person's did not bring back. */
  readonly missing: readonly string[];
}

const lines = (...all: readonly string[]): string => `${all.join('\n')}\n`;
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const stay = (
  stays: readonly FolderStays[],
  state: Pick<FolderState, 'ignored' | 'bytes'> | null = null,
): RemovedFolder => ({
  removed: false,
  stays,
  ignored: state?.ignored ?? null,
  toSave: state?.bytes ?? null,
});

export class FolderKeeper {
  readonly #options: FolderKeeperOptions;
  readonly #folders: OwnFolders;
  readonly #now: () => number;

  constructor(options: FolderKeeperOptions) {
    this.#options = options;
    this.#folders = options.folders;
    this.#now = options.now ?? Date.now;
  }

  /** Every worktree Lotsman made that a chat has or had. Finishes first what was cut off. */
  async list(
    users: readonly FolderUser[],
    signal?: AbortSignal,
    onProgress?: (done: number, total: number) => void,
  ): Promise<readonly KeptFolder[]> {
    await this.settle();
    const all = this.#folders.ids().flatMap((id) => {
      const note = this.#folders.note(id);
      return note && note.state !== 'making' && !hasNoChat(note) ? [{ id, note }] : [];
    });
    const there = all.filter(({ note }) => note.state === 'made');
    const use = there.length === 0 ? null : await this.#use(there.map(({ id }) => this.#place(id)));
    const found: KeptFolder[] = [];
    let next = 0;
    let done = 0;
    const work = async (): Promise<void> => {
      for (let at = next++; at < all.length && !signal?.aborted; at = next++) {
        found[at] = await this.#entry(all[at]!.id, all[at]!.note, users, use, signal);
        onProgress?.(++done, all.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, all.length) }, work));
    return found.filter(Boolean);
  }

  async #entry(
    id: string,
    note: OwnFolderNote,
    users: readonly FolderUser[],
    use: OldUse | null,
    signal?: AbortSignal,
  ): Promise<KeptFolder> {
    const guests = users.filter(({ cwd }) => isInside(cwd, note.path)).map((one) => one.id);
    const about = {
      id,
      path: note.path,
      repository: note.repository,
      sessions: [...new Set([...note.sessions, ...guests])],
      deleted: note.deleted !== undefined,
    };
    // `deleting`: some of the old folder would not go. What counts is the bundle, and it can come back.
    if (note.state === 'saved' || note.state === 'deleting')
      return {
        ...about,
        replaced: isThere(note.path),
        branch: note.saved!.branch,
        saved: note.saved!,
        bytes: sizeOf(this.#folders.bundle(id)),
        stays: [],
        ignored: null,
        toSave: null,
      };
    const state = note.state === 'made' ? await this.#look(note, signal) : null;
    // A removal that was cut off, and its folder could not get its name back (`#putBack`).
    const away = this.#away(id, note);
    const isAside = note.state === 'removing' && isThere(away) && isThere(note.path);
    const waits: FolderStays = isAside ? 'aside' : existsSync(note.common) ? 'busy' : 'unknown';
    return {
      ...about,
      ...(isAside ? { path: away } : {}),
      replaced: isAside,
      branch: state?.branch ?? `refs/heads/${note.branch}`,
      saved: null,
      bytes: null,
      stays: note.state === 'made' ? this.#stays(note, state, users, use, this.#place(id)) : [waits],
      ignored: state?.ignored ?? null,
      toSave: state?.bytes ?? null,
    };
  }

  /**
   * Save the state of one and remove its folder. Every look is made anew, whatever the person saw: right before, and
   * once more when the folder has left its place and nobody can come into it by its name.
   */
  async remove(id: string, request: RemoveRequest): Promise<RemovedFolder> {
    const release = this.#take(id);
    if (release === null) return stay(['busy']);
    try {
      return await this.#remove(id, request);
    } finally {
      await this.#clear(id);
      release();
    }
  }

  async #remove(id: string, request: RemoveRequest): Promise<RemovedFolder> {
    const { agreed, users, quietMs, most } = request;
    await this.#settle(id);
    const note = this.#folders.note(id);
    if (note?.state === 'saved' && note.deleted && request.forGood) {
      this.#folders.drop(id);
      return { removed: true, saved: note.saved! };
    }
    if (note?.state !== 'made') return stay([note === null || note.state === 'saved' ? 'gone' : 'busy']);
    const place = this.#place(id);
    const [first, use] = [await this.#look(note), await this.#use([place])];
    const isAgreed = (state: FolderState | null): boolean =>
      state?.ignored === null || (agreed !== null && state?.ignored?.key === agreed);
    const because = this.#stays(note, first, await users(), use, place);
    if (because.length > 0 || !isAgreed(first)) return stay(because, first);
    if (quietMs !== undefined) {
      const why = await this.#isQuiet(note.path, quietMs);
      if (why !== null) return stay([why], first);
    }

    // It came back while some of the folder before it would not go. **From here on what is at `away` is this folder.**
    const away = this.#away(id, note);
    if (isThere(away) && !(await this.#delete(away))) return stay(['rest']);

    const work = mkdtempSync(join(this.#folders.notesDir, `.work-${id}-`));
    const state = await this.#look(note, undefined, { mode: 'save', work });
    if (state === null) return stay(['failed']);
    if (state.stays.length > 0 || state.saved === null || !isAgreed(state)) return stay(state.stays, state);
    await this.#after('saved');
    const { commits, files, branch } = state;
    if (most && (commits > most.commits || files > most.files)) return stay(['changed'], state);
    const saved: SavedState = { commit: state.saved, branch, at: this.#now(), commits, files };
    renameSync(join(work, 'part'), this.#folders.bundle(id));
    if (!(await this.#sync())) {
      this.#folders.dropBundle(id);
      return stay(['failed']);
    }
    await this.#after('bundle-in-place');
    const gone: DeletedChat | undefined =
      note.deleted && request.forGood ? { ...note.deleted, agreed: true } : note.deleted;
    const removing: OwnFolderNote = {
      ...note,
      state: 'removing',
      saved,
      ...(gone === undefined ? {} : { deleted: gone }),
    };
    this.#put(id, removing);
    await this.#after('removal-noted');

    try {
      mkdirSync(dirname(away), { recursive: true, mode: 0o700 });
      moveFolder(note.path, away);
    } catch (error) {
      this.#options.log(`a chat's working folder could not be moved: ${reasonOf(error)}`);
      await this.#putBack(id, removing);
      return stay(['failed']);
    }
    let kept: RemovedFolder | null;
    try {
      kept = await this.#lookAgain(id, removing, state, work, users);
    } catch (error) {
      this.#options.log(`a chat's working folder was kept: ${reasonOf(error)}`);
      kept = stay(['failed']);
    }
    if (kept !== null) {
      await this.#putBack(id, removing);
      return kept;
    }
    await this.#after('deletion-noted');
    await this.#finish(id, removing);
    return { removed: true, saved };
  }

  /** Now that the folder has left its place; `null` when nothing changed, and then the deletion is noted. */
  async #lookAgain(
    id: string,
    removing: OwnFolderNote,
    state: FolderState,
    work: string,
    users: RemoveRequest['users'],
  ): Promise<RemovedFolder | null> {
    const note = removing;
    const [place, away] = [this.#place(id), this.#away(id, note)];
    await this.#after('renamed');
    const left = this.#place(id, 'old');
    // Programs first: what one of them wrote until then shows in the state.
    const stillUsed = await this.#use([place, left]);
    const sessions = await users();
    const again = await this.#look(note, undefined, { mode: 'again', work, w: away });
    const now = [
      ...new Set([
        ...this.#stays(note, again, sessions, stillUsed, place),
        ...this.#stays(note, again, [], stillUsed, left),
      ]),
    ];
    const isSame =
      again?.saved === state.saved &&
      again.branch === state.branch &&
      again.ignored?.key === state.ignored?.key &&
      !existsSync(note.path);
    if (now.length > 0 || !isSame) return stay(now.length > 0 ? now : ['changed'], again);
    await this.#after('looked-again');
    this.#put(id, { ...removing, state: 'deleting' });
    return (await this.#sync()) ? null : stay(['failed']);
  }

  /** `null`: nothing in it has changed for `ms`. */
  async #isQuiet(path: string, ms: number): Promise<FolderStays | null> {
    const look = folderLookFrom((await this.#run(LOOK_SCRIPT, lines(path), LOOK_MS)).stdout);
    if (look === null) return 'unknown';
    return look.changedAt !== null && this.#now() - look.changedAt < ms ? 'recent' : null;
  }

  /** What a delete of `going` takes of the worktree `session` has; `null`: it has none, or others have it too. */
  async atStake(
    session: string,
    going: ReadonlySet<string>,
    heads: readonly SessionPlace[],
  ): Promise<FolderAtStake | null> {
    const id = this.#folders.ids().find((one) => this.#folders.note(one)?.sessions.includes(session));
    const note = id === undefined ? null : this.#folders.note(id);
    if (id === undefined || note === null || this.#others(note, going, heads).length > 0) return null;
    if (note.state === 'saved')
      return { what: 'saved', commits: note.saved!.commits, files: note.saved!.files };
    const stays: FolderAtStake = { what: 'stays', commits: 0, files: 0 };
    if (isLost(note)) return null;
    if (note.state !== 'made') return stays;
    const release = this.#take(id);
    if (release === null) return stays;
    const work = mkdtempSync(join(this.#folders.notesDir, `.work-${id}-`));
    try {
      const state = await this.#look(note, undefined, { mode: 'count', work });
      if (state === null || state.saved === null || state.stays.length > 0 || state.ignored !== null)
        return stays;
      return { what: 'there', commits: state.commits, files: state.files };
    } finally {
      await this.#clear(id);
      release();
    }
  }

  #others(note: OwnFolderNote, going: ReadonlySet<string>, heads: readonly SessionPlace[]): string[] {
    const guests = heads.filter(({ cwd }) => isInside(cwd, note.path)).map(({ id }) => id);
    return [...new Set([...note.sessions, ...guests])].filter((id) => !going.has(id));
  }

  /**
   * These sessions are deleted. A worktree somebody else has or works in is theirs from now on. Of one nobody has the
   * saved state goes at once, when the person was told so (`told`); a folder that is there goes by the rules for all.
   */
  leave(
    gone: ReadonlySet<string>,
    heads: readonly SessionPlace[],
    told: (session: string) => FolderAtStake | null,
  ): void {
    for (const id of this.#folders.ids()) {
      const before = this.#folders.note(id);
      const mine = before?.sessions.filter((one) => gone.has(one)) ?? [];
      if (before === null || mine.length === 0) continue;
      const others = this.#others(before, gone, heads);
      const note = without({ ...before, sessions: others }, gone);
      if (others.length > 0) {
        this.#folders.write(id, note);
        continue;
      }
      if (isLost(before)) {
        this.#letGo(id, note);
        continue;
      }
      const stake = mine.map(told).find((one) => one !== null) ?? null;
      // It may have been saved, or brought back, since the question. What counts is that it is no more than was said.
      const { state, saved } = before;
      const isTold =
        stake !== null &&
        stake.what !== 'stays' &&
        (saved?.commits ?? 0) <= stake.commits &&
        (saved?.files ?? 0) <= stake.files;
      const release = state === 'saved' && isTold ? this.#take(id) : null;
      if (release !== null) {
        this.#folders.drop(id);
        release();
        continue;
      }
      this.#folders.write(id, {
        ...note,
        deleted: {
          at: this.#now(),
          agreed: stake !== null && stake.what !== 'stays',
          commits: stake?.commits ?? 0,
          files: stake?.files ?? 0,
        },
      });
    }
  }

  /**
   * Bring back what is saved of the folder `cwd` is in, to the same path. `repository` is where the person says that
   * the repository is now. Throws a `NotRestoredError`, and then the bundle is there as before.
   */
  async restore(
    cwd: string,
    options: {
      readonly repository?: string | null;
      readonly signal?: AbortSignal;
      /** So long is waited for whoever is at it right now, such as a removal that has just begun. */
      readonly patienceMs?: number;
    } = {},
  ): Promise<RestoredFolder> {
    const id = this.#folders.idOf(cwd);
    const release = id === null ? null : await this.#patiently(id, options.patienceMs ?? 0);
    if (id === null || release === null) throw new NotRestoredError({ why: id === null ? 'bundle' : 'busy' });
    try {
      return await this.#restore(id, options);
    } finally {
      await this.#clear(id);
      release();
    }
  }

  async #patiently(id: string, forMs: number): Promise<(() => void) | null> {
    let release = this.#take(id);
    for (let left = forMs; release === null && left > 0; left -= BUSY_MS) {
      await new Promise((done) => setTimeout(done, BUSY_MS));
      release = this.#take(id);
    }
    return release;
  }

  async #restore(
    id: string,
    { repository, signal }: { readonly repository?: string | null; readonly signal?: AbortSignal },
  ): Promise<RestoredFolder> {
    await this.#settle(id);
    const before = this.#folders.note(id);
    // `deleting`: a rest of the old folder would not go. It is not in the way of a new one.
    if (!before?.saved || (before.state !== 'saved' && before.state !== 'deleting')) {
      if (before?.state === 'removing' && !existsSync(before.common))
        throw new NotRestoredError({ why: 'repository' });
      throw new NotRestoredError({
        why: before?.state === 'made' || before?.state === 'removing' ? 'place' : 'bundle',
      });
    }
    let { common, checkout } = before;
    if (repository) {
      const offer = await this.#folders.look(repository);
      if (offer === null) throw new NotRestoredError({ why: 'repository' });
      ({ common, checkout } = offer);
    }
    const note: OwnFolderNote = {
      ...before,
      common,
      ...(checkout === undefined ? {} : { checkout }),
      state: 'restoring',
      // A new one: what git still knows under the old mark is none of this folder's.
      mark: this.#folders.newMark(),
    };
    const fresh = this.#fresh(id, note);
    // A script goes on for a moment when its Lotsman is killed, so it may have made something after the last look.
    await this.#delete(fresh);
    await this.#forget(id, before);
    this.#put(id, note);
    await this.#after('restore-noted');
    mkdirSync(dirname(fresh), { recursive: true, mode: 0o700 });
    const work = mkdtempSync(join(this.#folders.notesDir, `.work-${id}-`));
    // Not `signal`: ended halfway, half a worktree would have to be taken back first.
    const { stdout } = await this.#run(
      RESTORE_SCRIPT,
      lines(
        common,
        note.path,
        fresh,
        note.mark,
        OWN_FOLDER_LOCK,
        this.#folders.bundle(id),
        before.saved.commit,
        before.saved.branch ?? '',
        work,
      ),
      null,
      signal,
    );
    const answer = restoredFrom(stdout);
    await this.#after('restored');
    if (answer.why !== undefined) {
      await this.#takeBack(id, note, before);
      throw new NotRestoredError(answer);
    }
    try {
      mkdirSync(dirname(note.path), { recursive: true, mode: 0o700 });
      moveFolder(fresh, note.path);
    } catch (error) {
      await this.#takeBack(id, note, before);
      throw new NotRestoredError({ why: 'failed', said: reasonOf(error) });
    }
    rmdirQuietly(dirname(fresh));
    await this.#after('back-in-place');
    const { copied: _copied, ...rest } = note;
    const made: OwnFolderNote = { ...rest, state: 'made', branch: answer.branch ?? note.branch };
    this.#put(id, made);
    const was = shortName(before.saved.branch);
    return {
      note: made,
      branch: answer.branch,
      before: was !== null && was !== answer.branch ? was : null,
      missing: answer.missing,
    };
  }

  /** What is saved of the folder `cwd` is in, while that is not there; for the card in the chat. */
  saved(cwd: string): Omit<SavedFolderView, 'coming' | 'stuck'> | null {
    const id = this.#folders.idOf(cwd);
    const note = id === null ? null : this.#folders.note(id);
    if (id === null || !note?.saved || note.state === 'made' || !existsSync(this.#folders.bundle(id)))
      return null;
    const { at, commits, files, branch } = note.saved;
    return { at, commits, files, branch: shortName(branch) };
  }

  /** `restore` for a chat: with the copies, the setup command, and what its agent has to hear. */
  async restoreFor(cwd: string, repository: string | null): Promise<ReturnedFolder> {
    const { note, branch, before, missing } = await this.restore(cwd, {
      repository,
      patienceMs: PATIENCE_MS,
    });
    return this.#ready(cwd, {
      how: 'back',
      branch,
      ...(before === null ? {} : { before }),
      ...aboutOf(note, missing),
    });
  }

  async #ready(cwd: string, news: ReturnedFolder['news']): Promise<ReturnedFolder> {
    // A subfolder that was empty is not in what git saves.
    mkdirSync(cwd, { recursive: true });
    return {
      news,
      ...(await this.#folders.readyAgain(this.#folders.idOf(cwd)!, new AbortController().signal)),
    };
  }

  /** The worktree `cwd` is in is gone, and it was not Lotsman that removed it. */
  isLost(cwd: string): boolean {
    const id = this.#folders.idOf(cwd);
    const note = id === null ? null : this.#folders.note(id);
    return note !== null && isLost(note);
  }

  /** Make one that is lost again, for its chat. Throws a `NotRemadeError`, and then nothing has changed. */
  async remakeFor(cwd: string): Promise<ReturnedFolder> {
    const id = this.#folders.idOf(cwd);
    const release = id === null ? null : await this.#patiently(id, PATIENCE_MS);
    if (id === null || release === null) throw new NotRemadeError({ why: id === null ? 'place' : 'busy' });
    let news: ReturnedFolder['news'];
    try {
      news = await this.#remake(id);
    } finally {
      await this.#clear(id);
      release();
    }
    return this.#ready(cwd, news);
  }

  async #remake(id: string): Promise<ReturnedFolder['news']> {
    await this.#settle(id);
    const note = this.#folders.note(id);
    if (note === null || !isLost(note)) throw new NotRemadeError({ why: 'place' });
    const fresh = this.#fresh(id, note);
    mkdirSync(dirname(fresh), { recursive: true, mode: 0o700 });
    const work = mkdtempSync(join(this.#folders.notesDir, `.work-${id}-`));
    const { stdout } = await this.#run(
      REMAKE_SCRIPT,
      lines(note.common, note.path, fresh, note.mark, OWN_FOLDER_LOCK, note.branch, work),
      null,
    );
    const answer = remadeFrom(stdout);
    await this.#after('remade');
    if (answer.why !== undefined) {
      await this.#delete(fresh);
      throw new NotRemadeError(answer);
    }
    try {
      mkdirSync(dirname(note.path), { recursive: true, mode: 0o700 });
      moveFolder(fresh, note.path);
    } catch (error) {
      await this.#delete(fresh);
      throw new NotRemadeError({ why: 'failed', said: reasonOf(error) });
    }
    rmdirQuietly(dirname(fresh));
    const { copied: _copied, ...rest } = note;
    this.#put(id, { ...rest, branch: answer.branch ?? note.branch });
    return { how: 'again', branch: answer.branch, ...aboutOf(note, answer.missing) };
  }

  /**
   * Nobody wants to have this one again. What git knows of it is unlocked, so that it goes with git's own clean-up,
   * and is not deleted: what was staged there may be all that is left.
   */
  #letGo(id: string, note: OwnFolderNote): void {
    const all = join(note.common, 'worktrees');
    try {
      for (const name of readdirSync(all))
        if (readQuietly(join(all, name, 'lotsman')) === note.mark)
          rmSync(join(all, name, 'locked'), { force: true });
    } catch {
      // No repository, or no worktree in it.
    }
    this.#folders.drop(id);
  }

  /** Whether something is still cut off, or another process is at it. */
  get isUnsettled(): boolean {
    return this.#folders.ids().some((id) => this.#isCutOff(id));
  }

  #isCutOff(id: string): boolean {
    const note = this.#folders.note(id);
    const state = note?.state;
    return (
      state === 'removing' ||
      state === 'deleting' ||
      state === 'restoring' ||
      this.#rests(id).length > 0 ||
      (state === 'made' &&
        (isThere(this.#place(id, 'new')) || (note!.deleted !== undefined && isLost(note!))))
    );
  }

  /** Go on where a crash or a shutdown cut something off. What another process is at right now is left alone. */
  async settle(ids: readonly string[] = this.#folders.ids()): Promise<void> {
    for (const id of ids) {
      if (!this.#isCutOff(id)) continue;
      const release = this.#take(id);
      if (release === null) continue;
      try {
        await this.#settle(id);
        await this.#clear(id);
      } catch (error) {
        this.#options.log(`a chat's working folder: ${reasonOf(error)}`);
      } finally {
        release();
      }
    }
  }

  async #settle(id: string): Promise<void> {
    const note = this.#folders.note(id);
    if (note === null) return;
    if (note.state === 'made') {
      if (note.deleted && isLost(note)) {
        this.#letGo(id, note);
        return;
      }
      // Half of one that was being made again. Nobody has worked in it.
      if (isThere(this.#place(id, 'new'))) await this.#delete(this.#fresh(id, note));
      // Cut off before anything was noted, so it has not left its place.
      if (this.#rests(id).length > 0 && (await this.#whose(note, note.path)) === 'own') this.#keep(id, note);
    } else if (note.state === 'removing') {
      await this.#putBack(id, note);
    } else if (note.state === 'deleting') {
      await this.#finish(id, note);
    } else if (note.state === 'restoring') {
      const whose = isThere(this.#fresh(id, note)) ? 'other' : await this.#whose(note, note.path);
      const { copied: _copied, ...rest } = note;
      if (whose === 'own') this.#put(id, { ...rest, state: 'made' });
      else if (whose === 'other') await this.#takeBack(id, note, { ...note, state: 'saved' });
    }
  }

  /** Half of a folder that was coming back: nobody has worked in it, and the bundle has everything. */
  async #takeBack(id: string, note: OwnFolderNote, before: OwnFolderNote): Promise<void> {
    await this.#delete(this.#fresh(id, note));
    await this.#forget(id, note);
    this.#put(id, { ...before, mark: note.mark, state: 'saved' });
  }

  /**
   * A removal that does not go on: the folder gets its name back. **The bundle goes only when the folder is proven to
   * be there**, at its place or beside it, or it could be the only copy. What cannot be told stays as it is.
   */
  async #putBack(id: string, note: OwnFolderNote): Promise<void> {
    const away = this.#away(id, note);
    if ((await this.#whose(note, note.path)) === 'own') {
      this.#keep(id, note);
      return;
    }
    if ((await this.#whose(note, away)) === 'own') {
      try {
        // Over an empty folder that somebody made there meanwhile, and over nothing else.
        moveFolder(away, note.path);
      } catch (error) {
        this.#options.log(`a chat's working folder is still at ${away}: ${reasonOf(error)}`);
        return;
      }
      rmdirQuietly(dirname(away));
      this.#keep(id, note);
      return;
    }
    // Somebody else took it. The bundle was checked before this was noted, and `#finish` finds nothing to delete.
    if (!isThere(away) && (await this.#whose(note, note.path)) === 'other') await this.#finish(id, note);
    else this.#options.log(`a chat's working folder at ${away} or ${note.path} could not be told`);
  }

  /** The folder counts, and is whole. Its bundle goes: it may hold what nobody wants to have twice. */
  #keep(id: string, note: OwnFolderNote): void {
    const { saved: _saved, ...rest } = note;
    this.#put(id, { ...rest, state: 'made' });
    this.#folders.dropBundle(id);
  }

  /** Whether the folder at `at` is the worktree of `note`, by its mark and both ways. */
  async #whose(note: OwnFolderNote, at: string): Promise<'own' | 'other' | 'unknown'> {
    const { stdout } = await this.#run(WHOSE_SCRIPT, lines(note.common, note.path, at, note.mark), LOOK_MS);
    const said = stdout.trim();
    return said === 'own' || said === 'other' ? said : 'unknown';
  }

  /** From here on the bundle counts. */
  async #finish(id: string, note: OwnFolderNote): Promise<void> {
    const isGone = await this.#delete(this.#away(id, note));
    await this.#after('deleted');
    const isForgotten = await this.#forget(id, note);
    await this.#after('forgotten');
    if (!isGone) this.#options.log(`not all of ${this.#away(id, note)} could be deleted`);
    const isOver = isGone && isForgotten;
    this.#put(id, { ...note, state: isOver ? 'saved' : 'deleting' });
    // Nobody can bring it back, and the person was told so.
    if (isOver && this.#folders.note(id)?.deleted?.agreed) this.#folders.drop(id);
  }

  async #delete(path: string): Promise<boolean> {
    return (await this.#run(DELETE_SCRIPT, lines(path), null)).stdout.includes('gone');
  }

  async #forget(id: string, note: OwnFolderNote): Promise<boolean> {
    // One Lotsman named itself, and nobody ever committed to.
    const isUnused =
      note.saved?.branch === `refs/heads/${ownBranchName(id)}` && note.saved.commits === 0 && note.start;
    const { code } = await this.#run(
      FORGET_SCRIPT,
      lines(note.common, note.mark, isUnused ? ownBranchName(id) : '', note.start),
      LOOK_MS,
    );
    // Without its repository there is nobody to tell.
    return code === 0 || !existsSync(note.common);
  }

  #stays(
    note: OwnFolderNote,
    state: FolderState | null,
    users: readonly FolderUser[],
    use: OldUse | null,
    place: string,
  ): readonly FolderStays[] {
    const found = new Set<FolderStays>(state?.stays ?? ['unknown']);
    if (found.has('lost')) return ['lost'];
    if (users.some(({ id, cwd, works }) => works && (note.sessions.includes(id) || isInside(cwd, note.path))))
      found.add('session');
    if (use === null) found.add('unknown');
    else if (use.has(place, basename(note.path))) found.add('program');
    else if (use.blind.length > 0) found.add('closed-program');
    return [...found];
  }

  /** What programs have to do with the folders in `places`. */
  async #use(places: readonly string[]): Promise<OldUse | null> {
    return (this.#options.use ?? programsIn)(places);
  }

  async #look(
    note: OwnFolderNote,
    signal?: AbortSignal,
    how: {
      readonly mode: 'look' | 'save' | 'count' | 'again';
      readonly work?: string;
      readonly w?: string;
    } = {
      mode: 'look',
    },
  ): Promise<FolderState | null> {
    const input = lines(
      note.common,
      note.path,
      how.w ?? note.path,
      note.mark,
      note.checkout ?? '/nowhere',
      how.mode,
      how.work ?? '',
      String(this.#options.mostBytes ?? MOST_SAVED_BYTES),
      ...(note.copied ?? []).map(({ path, hash }) => `${hash} ${path}`),
    );
    // Saving a lot takes its time; the amount has a limit.
    const { stdout } = await this.#run(SAVE_SCRIPT, input, how.mode === 'look' ? LOOK_MS : null, signal);
    const state = folderStateFrom(stdout);
    if (!signal?.aborted && (state === null || state.failedAt !== null))
      this.#options.log(
        `a chat's working folder was not saved: ${state?.failedAt ?? 'the script was cut off'}`,
      );
    return state;
  }

  #run(script: string, input: string, limitMs: number | null, signal?: AbortSignal) {
    const at = this.#options.stops?.at ?? 'at() { :; }';
    const nice = this.#options.gentle ? ['nice', '-n', '19'] : [];
    return runQuietly([...nice, 'sh', '-c', `${at}\n${script}`], {
      input,
      limitMs,
      ...(signal ? { signal } : {}),
    });
  }

  async #after(step: KeeperStep): Promise<void> {
    await this.#options.stops?.after?.(step);
  }

  /** Whose it is, and which of them are over, is for others to write, and may have changed since it was read. */
  #put(id: string, note: OwnFolderNote): void {
    const now = this.#folders.note(id) ?? note;
    const { ended: _ended, replaced: _replaced, deleted, ...rest } = note;
    const gone = deleted?.agreed ? deleted : now.deleted;
    this.#folders.write(id, {
      ...rest,
      sessions: now.sessions,
      ...(now.ended === undefined ? {} : { ended: now.ended }),
      ...(now.replaced === undefined ? {} : { replaced: now.replaced }),
      ...(gone === undefined ? {} : { deleted: gone }),
    });
  }

  /** That the files have the names they have is on the disk too. */
  async #sync(): Promise<boolean> {
    return (await runQuietly(['sync', '--', this.#folders.notesDir], { limitMs: null })).code === 0;
  }

  /** Rests of a run, also of one that was cut off: they can hold what is in no commit. Only with the lock. */
  async #clear(id: string): Promise<void> {
    const rests = this.#rests(id);
    if (rests.length > 0) await runQuietly(['rm', '-rf', '--', ...rests], { limitMs: null });
  }

  #rests(id: string): string[] {
    const dir = this.#folders.notesDir;
    return readdirSync(dir)
      .filter((name) => name.startsWith(`.work-${id}-`))
      .map((name) => join(dir, name));
  }

  #take(id: string): (() => void) | null {
    const lock = new UpdateLock({
      dir: this.#folders.notesDir,
      name: id,
      ...(this.#options.process ? { process: this.#options.process } : {}),
    });
    return lock.take(id);
  }

  /** The folder with the six characters, and those beside it where one waits that is going or coming. */
  #place(id: string, which?: 'old' | 'new'): string {
    return join(this.#folders.root, which ? `${id}.${which}` : id);
  }
  #away(id: string, note: OwnFolderNote): string {
    return join(this.#place(id, 'old'), basename(note.path));
  }
  #fresh(id: string, note: OwnFolderNote): string {
    return join(this.#place(id, 'new'), basename(note.path));
  }
}

/** What every program on the computer has to do with `places`; `null` when that cannot be told. */
export async function programsIn(places: readonly string[]): Promise<OldUse | null> {
  const { stdout } = await runQuietly(['sh', '-c', OLD_USE_SCRIPT], {
    input: lines(...places),
    limitMs: USE_MS,
  });
  return oldUseFrom(stdout);
}

const shortName = (branch: string | null): string | null => branch?.replace(/^refs\/heads\//, '') ?? null;

/** A lock of an earlier boot counts for ten minutes (`UpdateLock`). */
const SETTLE_AGAIN_MS = 11 * 60_000;

/**
 * For the process that hosts the sessions, once at its start: finish what a crash cut off, and look once more later
 * at what could not be told yet. Blocks nothing, and removes nothing nobody said yes to.
 */
export function settleFolders(
  keeper: FolderKeeper,
  log: (line: string) => void,
  againMs = SETTLE_AGAIN_MS,
): { close(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const settle = async (): Promise<void> => {
    try {
      if (keeper.isUnsettled) await keeper.settle();
    } catch (error) {
      log(`working folders: not finished: ${reasonOf(error)}`);
    }
  };
  if (keeper.isUnsettled) timer = setTimeout(() => void settle(), againMs);
  void settle();
  return { close: () => void (timer && clearTimeout(timer)) };
}

/** Also a link that leads nowhere, and what cannot be looked at. */
function isThere(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

const isLost = (note: OwnFolderNote): boolean => note.state === 'made' && !isThere(note.path);

const aboutOf = (note: OwnFolderNote, missing: readonly string[]) => ({
  checkout: note.checkout ?? note.common.replace(/\/\.git$/, ''),
  ...(missing.length === 0 ? {} : { missing: missing.slice(0, MISSING_SHOWN) }),
});

function readQuietly(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

/** Over nothing, or an empty folder. GJS would delete a file that is in the way, where the system says no. */
function moveFolder(from: string, to: string): void {
  if (lstatSync(to, { throwIfNoEntry: false })?.isDirectory() === false)
    throw new Error(`${to} is not a folder`);
  renameSync(from, to);
}

function rmdirQuietly(path: string): void {
  try {
    rmdirSync(path);
  } catch {
    // Not empty, or gone already.
  }
}

function sizeOf(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}
