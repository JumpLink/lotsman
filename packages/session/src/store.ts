/**
 * The session store: one JSON file, written atomically, holding the records `packages/session`
 * models. No database, no daemon, no migration framework.
 *
 * Three things it takes seriously:
 *
 * - **Atomicity.** Write to a sibling temp file, `fsync` it, then `rename` over the target. A
 *   half-written session file is a lost conversation, and a rename on the same filesystem is the
 *   only way to get "either the old file or the new one" out of a filesystem.
 * - **Mode `0600`.** The file holds the text of a person's conversations with an agent. The
 *   directory is `0700`. Set explicitly, not inherited, because the umask of whoever started the
 *   process is not a decision lotsman may leave to chance.
 * - **One writer at a time.** Several processes write the file (the window, `lotsman listen`,
 *   `lotsman mcp`). Each write is read, change, write; without a lock, a process that read before
 *   another's write and wrote after it dropped that write — a rename came back undone. A lock file
 *   beside the store (`<file>.lock`, created exclusively, holding the writer's pid) serialises them.
 * - **Location is the caller's.** The store takes a path and never decides one. The app resolves
 *   `$XDG_DATA_HOME`; a test passes a temp dir. That is what keeps the store free of any opinion
 *   about the machine it runs on.
 */

import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  openSync,
  fsyncSync,
  closeSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { assertScopeIsNotAuthority } from '@lotsman/acp/gate';

import {
  appendTurns,
  byRecency,
  type HostRecord,
  type McpCall,
  type SessionRecord,
  type ToolCallRecord,
  type TranscriptEntry,
} from './model.ts';

export interface SessionStore {
  all(): SessionRecord[];
  get(id: string): SessionRecord | undefined;
  create(record: SessionRecord): SessionRecord;
  update(id: string, change: (record: SessionRecord) => SessionRecord): SessionRecord;
  append(id: string, entries: TranscriptEntry[]): SessionRecord;
  /**
   * Append to several conversations in ONE read-modify-write. Returns the ids that were not found;
   * their entries are dropped and the rest are written — one conversation deleted mid-stream must not
   * cost another its lines.
   */
  appendMany(batches: ReadonlyMap<string, readonly TranscriptEntry[]>): string[];
  remove(id: string): boolean;
}

interface StoreFile {
  version: 1;
  sessions: SessionRecord[];
}

const FILE_VERSION = 1;

/** How long a write waits for another process's lock before it fails, naming the holder. */
export const LOCK_WAIT_MS = 10_000;
/** A lock older than this is a writer that died mid-write, whatever its pid says. */
export const LOCK_STALE_MS = 60_000;
const LOCK_POLL_MS = 5;

export interface SessionStoreLockOptions {
  readonly waitMs?: number;
  readonly staleMs?: number;
  /** Whether a process exists. Default: `process.kill(pid, 0)`. */
  readonly alive?: (pid: number) => boolean;
  /** Block for `ms`. The store is synchronous, so the wait is too. */
  readonly sleep?: (ms: number) => void;
  readonly now?: () => number;
}

export interface SessionStoreOptions {
  readonly lock?: SessionStoreLockOptions;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is somebody else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Block the thread: `Atomics.wait` where the runtime allows it on this thread, a spin where not. */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // spin: a lock is held for one write, a few milliseconds to a few hundred
    }
  }
}

/**
 * Run `body` holding `<file>.lock`. The lock is created with `wx` (exclusive), so exactly one process
 * gets it; it holds that process's pid. A lock whose holder is gone, that this very process left (a
 * write that threw before its `finally`, which cannot happen, or a nested write), or that is older than
 * `staleMs`, is taken over. A live holder is waited for up to `waitMs`, then the write fails.
 */
function withFileLock<T>(file: string, options: SessionStoreLockOptions, body: () => T): T {
  const lock = `${file}.lock`;
  const waitMs = options.waitMs ?? LOCK_WAIT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const alive = options.alive ?? processExists;
  const sleep = options.sleep ?? sleepSync;
  const now = options.now ?? Date.now;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let waited = 0;
  for (;;) {
    try {
      const handle = openSync(lock, 'wx', 0o600);
      try {
        writeFileSync(handle, `${process.pid}\n`);
      } finally {
        closeSync(handle);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let holder = NaN;
    let age = 0;
    try {
      holder = Number.parseInt(readFileSync(lock, 'utf8').trim(), 10);
      age = now() - statSync(lock).mtimeMs;
    } catch {
      continue; // let go between our open and our read: try again
    }
    if (!Number.isInteger(holder) || holder === process.pid || !alive(holder) || age > staleMs) {
      rmSync(lock, { force: true });
      continue;
    }
    if (waited >= waitMs) throw new Error(`${file} is being written by process ${holder}; try again`);
    sleep(LOCK_POLL_MS);
    waited += LOCK_POLL_MS;
  }
  try {
    return body();
  } finally {
    rmSync(lock, { force: true });
  }
}

export function createSessionStore(file: string, options: SessionStoreOptions = {}): SessionStore {
  const locked = <T>(body: () => T): T => withFileLock(file, options.lock ?? {}, body);

  const read = (): StoreFile => {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: FILE_VERSION, sessions: [] };
      }
      throw error;
    }
    let parsed: StoreFile;
    try {
      parsed = JSON.parse(raw) as StoreFile;
    } catch (error) {
      // Named, because the bare parser message ("unexpected end of data at line 1 column 31") is
      // what the GUI's error page showed, and it says what broke but not where. The file is the
      // one thing a person needs to go and look at.
      throw new Error(`${file} is not valid JSON: ${(error as Error).message}`);
    }
    if (parsed?.version !== FILE_VERSION || !Array.isArray(parsed.sessions)) {
      throw new Error(
        `${file} is not a lotsman session file (version ${String(parsed?.version)}, expected ${FILE_VERSION})`,
      );
    }
    for (const record of parsed.sessions) {
      // A file that grew an authority field by hand is exactly the case the canary exists for, and
      // it is caught on read rather than on the next write.
      assertScopeIsNotAuthority(record as unknown as Record<string, unknown>);
      sanitizeTitles(record);
      if (Array.isArray(record?.turns)) record.turns.forEach(sanitizeEntry);
    }
    return parsed;
  };

  /**
   * The state this store last wrote, and the file's identity right after that write.
   *
   * **Only the write paths use it**, and only while the file on disk is still the one this store wrote
   * (same inode, size and mtime): another process — the CLI, `lotsman mcp` — that writes the file
   * changes that identity and the next write reads the file again. Why it exists: every streamed chunk
   * was a read + parse + sanitize of the whole file before its write, measured 70 of 125 ms per append
   * on a 4.5 MB store on the phone this runs on. `all()` and `get()` still parse fresh, so a caller
   * holding a record can never alias the cached one.
   */
  let cached: { state: StoreFile; ino: number; size: number; mtimeMs: number } | null = null;

  const identity = (): { ino: number; size: number; mtimeMs: number } | null => {
    try {
      const stat = statSync(file);
      return { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
    } catch {
      return null;
    }
  };

  const readForWrite = (): StoreFile => {
    if (cached) {
      const now = identity();
      if (now && now.ino === cached.ino && now.size === cached.size && now.mtimeMs === cached.mtimeMs)
        return cached.state;
    }
    return read();
  };

  const write = (state: StoreFile): void => {
    const dir = dirname(file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${FILE_VERSION}-${process.pid}-${Date.now()}.tmp`);
    try {
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      // fsync before the rename: the rename is atomic with respect to *other readers*, but without
      // the flush a crash can still leave the renamed file empty on disk.
      const handle = openSync(temp, 'r+');
      try {
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      renameSync(temp, file);
    } catch (error) {
      cached = null;
      rmSync(temp, { force: true });
      throw error;
    }
    const written = identity();
    cached = written ? { state, ...written } : null;
  };

  /**
   * Declared as named functions rather than an object literal with `append: (id, e) => this.update(…)`:
   * a `this` inside the literal silently becomes `undefined` the moment somebody writes
   * `const { append } = store`, and the failure is a `TypeError` in a code path that only runs when
   * a transcript is written. A closure over `read`/`write` has no such failure mode.
   */
  const all = (): SessionRecord[] => read().sessions.slice().sort(byRecency);

  const get = (id: string): SessionRecord | undefined => read().sessions.find((record) => record.id === id);

  const create = (record: SessionRecord): SessionRecord => {
    assertScopeIsNotAuthority(record as unknown as Record<string, unknown>);
    return locked(() => {
      const state = readForWrite();
      if (state.sessions.some((existing) => existing.id === record.id)) {
        throw new Error(`a session with id ${record.id} already exists`);
      }
      write({ ...state, sessions: [record, ...state.sessions] });
      return record;
    });
  };

  const update = (id: string, change: (record: SessionRecord) => SessionRecord): SessionRecord =>
    locked(() => {
      const state = readForWrite();
      const index = state.sessions.findIndex((record) => record.id === id);
      const current = state.sessions[index];
      if (index < 0 || !current) throw new Error(`no session with id ${id}`);
      const next = change(current);
      // The change function is caller code and may well have spread something in. Checked on the way
      // out, not only on the way in.
      assertScopeIsNotAuthority(next as unknown as Record<string, unknown>);
      const sessions = state.sessions.slice();
      sessions[index] = next;
      write({ ...state, sessions });
      return next;
    });

  const append = (id: string, entries: TranscriptEntry[]): SessionRecord =>
    update(id, (record) => appendTurns(record, entries));

  const appendMany = (batches: ReadonlyMap<string, readonly TranscriptEntry[]>): string[] =>
    locked(() => {
      const state = readForWrite();
      const sessions = state.sessions.slice();
      const missing: string[] = [];
      let changed = false;
      for (const [id, entries] of batches) {
        if (entries.length === 0) continue;
        const index = sessions.findIndex((record) => record.id === id);
        const current = sessions[index];
        if (index < 0 || !current) {
          missing.push(id);
          continue;
        }
        const next = appendTurns(current, [...entries]);
        assertScopeIsNotAuthority(next as unknown as Record<string, unknown>);
        sessions[index] = next;
        changed = true;
      }
      if (changed) write({ ...state, sessions });
      return missing;
    });

  const remove = (id: string): boolean =>
    locked(() => {
      const state = readForWrite();
      const sessions = state.sessions.filter((record) => record.id !== id);
      if (sessions.length === state.sessions.length) return false;
      write({ ...state, sessions });
      return true;
    });

  return { all, get, create, update, append, appendMany, remove };
}

/**
 * Drop a turn's `tool` or `host` field when it is not the shape the model says, in place.
 *
 * **Degrade, never reject.** The fields are an addition beside `text`, and `text` alone is the whole
 * line a person reads — so a hand-edited or half-understood `tool` costs the structured view of one
 * line, not access to every conversation in the file. Rejecting the file, as a wrong `version`
 * rightly does, would turn a cosmetic field into a lock-out. An entry without either field is left
 * byte-for-byte alone, so a file older lotsman wrote reads back exactly as written.
 */
function sanitizeEntry(entry: TranscriptEntry): void {
  if (!entry || typeof entry !== 'object') return;
  if ('tool' in entry && !isToolRecord(entry.tool)) delete entry.tool;
  if ('host' in entry && !isHostRecord(entry.host)) delete entry.host;
  if ('agentTitle' in entry && typeof entry.agentTitle !== 'string') delete entry.agentTitle;
  if ('images' in entry && !(Array.isArray(entry.images) && entry.images.every(isEntryImage)))
    delete entry.images;
}

function isEntryImage(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const image = value as Record<string, unknown>;
  return (
    typeof image.mimeType === 'string' &&
    typeof image.data === 'string' &&
    typeof image.width === 'number' &&
    typeof image.height === 'number'
  );
}

/**
 * Drop a `userTitle` or `agentTitle` that is not a non-empty string, in place — the same
 * degrade-never-reject rule as `sanitizeEntry`: a hand-edited name costs the name, and `labelOf`
 * falls back to the next title down, not the whole file.
 */
function sanitizeTitles(record: SessionRecord): void {
  if (!record || typeof record !== 'object') return;
  if ('parent' in record && (typeof record.parent !== 'string' || record.parent === '')) delete record.parent;
  if (
    'parentDevice' in record &&
    (typeof record.parentDevice !== 'string' || record.parentDevice === '' || record.parent === undefined)
  )
    delete record.parentDevice;
  for (const key of ['userTitle', 'agentTitle'] as const) {
    if (key in record && (typeof record[key] !== 'string' || record[key]?.trim() === '')) delete record[key];
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

function isMcpCall(value: unknown): value is McpCall {
  return (
    isObject(value) &&
    typeof value.server === 'string' &&
    typeof value.tool === 'string' &&
    (value.source === 'reported' || value.source === 'code') &&
    isOptionalString(value.status)
  );
}

function isToolRecord(value: unknown): value is ToolCallRecord {
  if (!isObject(value)) return false;
  if (!isOptionalString(value.kind) || !isOptionalString(value.title) || !isOptionalString(value.status)) {
    return false;
  }
  if (value.rawInputOmitted !== undefined && value.rawInputOmitted !== true) return false;
  return value.mcp === undefined || (Array.isArray(value.mcp) && value.mcp.every(isMcpCall));
}

function isHostRecord(value: unknown): value is HostRecord {
  return (
    isObject(value) && typeof value.type === 'string' && value.type !== '' && isOptionalString(value.icon)
  );
}
