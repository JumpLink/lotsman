/**
 * Which session has which temporary folder (ADR 0057 point 18). The folders are in the cache, on disk; who they
 * belong to is written in the state directory, one small file per folder, because a folder is needed before a new
 * session has its id and is still there when the session's record is gone.
 *
 * **Only what has such a file is ever removed** (`session-tmp-cleaner.ts`): another Lotsman may keep its folders
 * in the same place, and its sessions are not known here.
 */

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';

import {
  envKnob,
  isFolderName,
  isGoodRoot,
  setSessionTmp,
  type FolderOwners,
  type SessionTmp,
  type SessionTmpFolder,
} from '@lotsman/core';

import { sessionTmpRoot } from './paths.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

/** What is written down about one folder. */
export interface FolderNote extends FolderOwners {
  /** When an agent was last started with it, in milliseconds. */
  readonly openedAt: number;
  /** When a session it belonged to was deleted; that one's name is no longer here. */
  readonly leftAt?: number;
  /** The scopes its agents ran in: what one of them left running is still in there. */
  readonly scopes: readonly string[];
}

/** An old scope is over or was seen; a session that is started every hour must not grow its note for ever. */
const SCOPES_KEPT = 20;

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : [];

/** The ends in a note; what is no time says nothing, and then the session goes on. */
function endsIn(value: unknown): { ended?: Record<string, number> } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const ends = Object.entries(value).filter((one): one is [string, number] => typeof one[1] === 'number');
  return ends.length > 0 ? { ended: Object.fromEntries(ends) } : {};
}

/** The ends of the others; `null` when there are none. */
function without(
  ended: Readonly<Record<string, number>> | undefined,
  session: string | null,
): Record<string, number> | null {
  const others = Object.entries(ended ?? {}).filter(([id]) => id !== session);
  return others.length > 0 ? Object.fromEntries(others) : null;
}

export class SessionFolders implements SessionTmp {
  readonly #root: () => string;
  readonly #notes: string;
  readonly #log: (line: string) => void;
  readonly #now: () => number;
  /** Where a session was last found, so that its next start need not read every note. */
  readonly #known = new Map<string, string>();
  #failed = false;

  constructor(options: {
    readonly root: string;
    readonly stateDir: string;
    readonly log: (line: string) => void;
    readonly now?: () => number;
    /** The longest path of a folder; another one only for tests, whose own folder may be deep already. */
    readonly longest?: number;
  }) {
    this.#root = () => {
      ensureDir(options.root);
      // The cache may be a link to another disk; `/proc` names the place it leads to.
      const root = realpathSync(options.root);
      if (!isGoodRoot(root, options.longest))
        throw new Error('its path is too long or has unusual characters');
      return root;
    };
    this.#notes = join(options.stateDir, 'session-tmp');
    this.#log = options.log;
    this.#now = options.now ?? Date.now;
  }

  /** The place of all folders; throws where there can be none. */
  get root(): string {
    return this.#root();
  }

  folderFor(session: string | null, scope: string | null): SessionTmpFolder | null {
    try {
      const root = this.#root();
      const held = session === null ? null : this.#folderOf(session);
      const name = held ?? this.#freeName(root);
      const note: FolderNote | (FolderOwners & Pick<FolderNote, 'scopes'>) = (held === null
        ? null
        : this.note(held)) ?? { sessions: [], tasks: [], scopes: [] };
      const ended = without(note.ended, session);
      // Noted first: a folder nobody knows of would stay for ever, and the cleaner looks at the time.
      this.#write(name, {
        sessions: [...note.sessions],
        tasks: [...note.tasks],
        scopes: [...note.scopes, ...(scope === null ? [] : [scope])].slice(-SCOPES_KEPT),
        ...(ended ? { ended } : {}),
        openedAt: this.#now(),
      });
      const path = join(root, name);
      if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
      if (!lstatSync(path).isDirectory()) throw new Error(`${path} is not a folder`);
      chmodSync(path, 0o700);
      this.#failed = false;
      return { path, keepFor: (id, kind) => this.#keepFor(name, id, kind ?? 'chat') };
    } catch (error) {
      if (!this.#failed) this.#log(`no temporary folder of its own for an agent: ${reasonOf(error)}`);
      this.#failed = true;
      return null;
    }
  }

  /** The names of all folders that are written down here. */
  names(): string[] {
    try {
      return readdirSync(this.#notes)
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length))
        .filter(isFolderName);
    } catch {
      return [];
    }
  }

  /** `null`: not there, or not to be read. */
  note(name: string): FolderNote | null {
    try {
      const value = JSON.parse(readFileSync(this.#file(name), 'utf8')) as Record<string, unknown>;
      // Without its owners or its time a note says nothing, and must not read as "nobody's".
      if (!Array.isArray(value['sessions']) || !Array.isArray(value['tasks'])) return null;
      if (typeof value['openedAt'] !== 'number') return null;
      return {
        sessions: texts(value['sessions']),
        tasks: texts(value['tasks']),
        scopes: texts(value['scopes']),
        openedAt: value['openedAt'],
        ...(typeof value['leftAt'] === 'number' ? { leftAt: value['leftAt'] } : {}),
        ...endsIn(value['ended']),
      };
    } catch {
      return null;
    }
  }

  /**
   * The session that started `session` ended it for good. Not for a stop, and not for an agent that rests: those
   * go on with the next message. Whoever opens, starts or writes to it takes this back.
   */
  end(session: string): void {
    const at = this.#now();
    this.#each(session, (note) => ({ ...note, ended: { ...note.ended, [session]: at } }));
  }

  opened(session: string): void {
    this.#each(session, (note) => {
      if (note.ended?.[session] === undefined) return null;
      const { ended, ...rest } = note;
      const others = without(ended, session);
      return { ...rest, ...(others ? { ended: others } : {}) };
    });
  }

  /** Whether `session` was ended that way, by the note of any folder it has. */
  hasEnded(session: string): boolean {
    return this.names().some((name) => this.note(name)?.ended?.[session] !== undefined);
  }

  /** Change the note of every folder that is a chat's own; `null` leaves one as it is. */
  #each(session: string, change: (note: FolderNote) => FolderNote | null): void {
    for (const name of this.names()) {
      const note = this.note(name);
      if (note === null || !note.sessions.includes(session)) continue;
      const next = change(note);
      if (next === null) continue;
      try {
        this.#write(name, next);
      } catch (error) {
        this.#log(`a session's temporary folder was not written down: ${reasonOf(error)}`);
      }
    }
  }

  /** The folder at `from` gets a name and a note of its own, because its old name belongs to a new folder. */
  adopt(from: string, { ended: _ended, ...note }: FolderNote): void {
    const root = this.#root();
    const name = this.#freeName(root);
    // Its session came back, so nobody's end counts any more.
    this.#write(name, note);
    renameSync(from, join(root, name));
  }

  /** Its folder is gone. */
  drop(name: string): void {
    rmSync(this.#file(name), { force: true });
  }

  /** Take deleted sessions out of every note (ADR 0055). Returns the files that could not be changed. */
  forget(ids: ReadonlySet<string>): string[] {
    const left: string[] = [];
    for (const name of this.names()) {
      const note = this.note(name);
      if (note === null) continue;
      const others = (all: readonly string[]) => all.filter((id) => !ids.has(id));
      const [sessions, tasks] = [others(note.sessions), others(note.tasks)];
      if (sessions.length + tasks.length === note.sessions.length + note.tasks.length) continue;
      try {
        const { ended, ...rest } = note;
        const ends = Object.entries(ended ?? {}).filter(([id]) => !ids.has(id));
        this.#write(name, {
          ...rest,
          sessions,
          tasks,
          leftAt: this.#now(),
          ...(ends.length > 0 ? { ended: Object.fromEntries(ends) } : {}),
        });
      } catch {
        left.push(this.#file(name));
      }
    }
    return left;
  }

  #keepFor(name: string, id: string, kind: 'chat' | 'task'): void {
    try {
      const note = this.note(name);
      const field = kind === 'chat' ? 'sessions' : 'tasks';
      this.#known.set(id, name);
      if (note === null || (note[field].includes(id) && note.ended?.[id] === undefined)) return;
      const { ended, ...rest } = note;
      const others = without(ended, id);
      this.#write(name, {
        ...rest,
        [field]: [...new Set([...note[field], id])],
        ...(others ? { ended: others } : {}),
      });
    } catch (error) {
      this.#log(`a session's temporary folder was not written down: ${reasonOf(error)}`);
    }
  }

  /** The folder `session` was in last. Several sessions of one agent process share one. */
  #folderOf(session: string): string | null {
    const has = (note: FolderNote | null): note is FolderNote =>
      note !== null && (note.sessions.includes(session) || note.tasks.includes(session));
    const known = this.#known.get(session);
    if (known !== undefined && has(this.note(known))) return known;
    let found: { readonly name: string; readonly openedAt: number } | null = null;
    for (const name of this.names()) {
      const note = this.note(name);
      if (!has(note)) continue;
      if (found === null || note.openedAt > found.openedAt) found = { name, openedAt: note.openedAt };
    }
    if (found) this.#known.set(session, found.name);
    return found?.name ?? null;
  }

  #freeName(root: string): string {
    for (let tries = 0; tries < 20; tries++) {
      const name = Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
      if (!existsSync(join(root, name)) && !existsSync(this.#file(name))) return name;
    }
    throw new Error('no free name');
  }

  #write(name: string, note: FolderNote): void {
    writePrivateFile(this.#file(name), `${JSON.stringify(note)}\n`, 'tmp');
  }

  #file(name: string): string {
    return join(this.#notes, `${name}.json`);
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `null` where `LOTSMAN_SESSION_TMP=0` turned it off, and off Linux, where nothing could tell what is in use. */
export function sessionFolders(
  stateDir: string,
  log: (line: string) => void,
  env: NodeJS.ProcessEnv = process.env,
): SessionFolders | null {
  const knob = envKnob(env, 'SESSION_TMP')?.toLowerCase();
  if (knob === '0' || knob === 'false' || process.platform !== 'linux') return null;
  return new SessionFolders({ root: sessionTmpRoot(env), stateDir, log });
}

/** Give every agent this process starts a temporary folder of its session's own. */
export function installSessionTmp(stateDir: string, log: (line: string) => void): void {
  setSessionTmp(sessionFolders(stateDir, log));
}
