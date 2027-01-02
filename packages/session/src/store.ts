/**
 * The session store: one record file and one transcript file per session in `sessions.d/` beside the
 * path it is given, which holds a marker (ADR 0042). No database, no daemon, no migration framework; the
 * one move from the single file of version 1 is made here, once.
 *
 * What it takes seriously:
 *
 * - **Atomicity.** A record file, and a transcript that is rewritten, go through a sibling temp file,
 *   `fsync`, then `rename` over the target: a rename on the same filesystem is the only way to get
 *   "either the old file or the new one" out of a filesystem. An append adds lines to the transcript and
 *   `fsync`s; a torn last line is dropped on read.
 * - **Mode `0600`.** The files hold the text of a person's conversations with an agent. The
 *   directories are `0700`. Set explicitly, not inherited, because the umask of whoever started the
 *   process is not a decision lotsman may leave to chance.
 * - **One writer at a time.** Several processes write the store (the window, `lotsman listen`,
 *   `lotsman mcp`). Each write is read, change, write; without a lock, a process that read before
 *   another's write and wrote after it dropped that write — a rename came back undone. A lock file
 *   beside the store (`<file>.lock`, created exclusively, holding the writer's pid) serialises them.
 * - **Location is the caller's.** The store takes a path and never decides one. The app resolves
 *   `$XDG_DATA_HOME`; a test passes a temp dir. That is what keeps the store free of any opinion
 *   about the machine it runs on.
 */

import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { assertScopeIsNotAuthority } from '@lotsman/acp/gate';

import {
  endsUnanswered,
  appendTurns,
  cleanMcp,
  cleanWanted,
  byRecency,
  holdsPrompt,
  isAgentChild,
  isPageName,
  labelFromStart,
  localParentOf,
  withoutArchived,
  type HostRecord,
  type ListedSession,
  type McpCall,
  type SessionHead,
  type SessionRecord,
  type TailWindow,
  type ToolCallRecord,
  type TranscriptEntry,
  type TranscriptTail,
} from './model.ts';
import { SETTLED_MS, TranscriptTails, transcriptStart } from './transcript-file.ts';

export interface SessionStore {
  /**
   * Every record, newest first. **A subagent's (`agentChild`) comes without its transcript**: a parent starts
   * dozens a day, and every start of the app reads this list. `get` reads the whole record.
   */
  all(): SessionRecord[];
  /**
   * Every record without its transcript, newest first: what a list, a tree or a mark is read from. Cheap to
   * ask again, so this and not `all` is what anything that runs more than once reads. A record file changed
   * in place, by hand and not by a Lotsman, shows within `HEADS_LOOK_MS`.
   */
  heads(): ListedSession[];
  /** One of them, always as the file is now. */
  head(id: string): ListedSession | undefined;
  /**
   * The end of one transcript, for a reader that polls it: a transcript that did not change is not read
   * again, and of one that grew only the new lines are. Only positions are kept in memory, no text.
   */
  tail(id: string, window: TailWindow): TranscriptTail | undefined;
  /** How often a message written here brought a session back out of the archive (ADR 0055). */
  broughtBack(): number;
  get(id: string): SessionRecord | undefined;
  create(record: SessionRecord): SessionRecord;
  update(id: string, change: (record: SessionRecord) => SessionRecord): SessionRecord;
  /**
   * `update` for what stands in the record itself, a mark or a name. The transcript is neither read nor
   * written, so this costs the same for a session of any length.
   */
  updateHead(id: string, change: (head: SessionHead) => SessionHead): SessionHead;
  append(id: string, entries: TranscriptEntry[]): SessionRecord;
  /**
   * Append to several conversations in ONE read-modify-write. Each stands for itself: one deleted
   * mid-stream or one that cannot be written must not cost another its lines. Throws, with nothing
   * written, when the store cannot be written at all.
   */
  appendMany(batches: ReadonlyMap<string, readonly TranscriptEntry[]>): AppendResult;
  /**
   * Keep a page beside the transcript of `id` (ADR 0066), for a line whose `fragment.page` is `name`
   * (`isPageName`). It goes with the session, and with the last line that has it. Throws when there is no such
   * session. Kept before the line is written: a crash in between leaves a file nobody names, never a line
   * without its page.
   */
  keepPage(id: string, name: string, html: string): void;
  /** A kept page, `null` when it is not here. */
  page(id: string, name: string): string | null;
  /**
   * Drop the end of a transcript (a rewind, ADR 0044). The dropped lines are kept in `<id>.rewound.jsonl`
   * until the session is removed; pages only they had are deleted. Throws, changing nothing, when the first line
   * to drop is not `first`.
   */
  truncate(id: string, cut: TranscriptCut): SessionRecord;
  /**
   * Remove a session with its transcript, and the subagents it ran (`agentChild`) with theirs. Returns the ids
   * that went, empty when there was none. Copies of the whole store from before keep it: `removeFromCopies`.
   */
  remove(id: string): readonly string[];
  /**
   * Take sessions out of what the move to one file per session left (ADR 0042): the backup of the single
   * file and directories put aside. Returns the files that could not be cleaned, for the person to know.
   * Reads the backup, which is as large as the store was: once for several ids.
   */
  removeFromCopies(ids: readonly string[]): readonly string[];
}

/** What `appendMany` could not write. */
export interface AppendResult {
  /** The ids that were not found; their entries are dropped. */
  readonly missing: readonly string[];
  /** The ids whose write failed; NONE of their entries is in the transcript, so they can be tried again. */
  readonly failed: ReadonlyMap<string, Error>;
}

/** Where to cut a transcript. */
export interface TranscriptCut {
  /** How many lines stay. */
  readonly keep: number;
  /** The first line to go, as the caller saw it. */
  readonly first: Pick<TranscriptEntry, 'text' | 'at'>;
  /** When, ISO 8601. */
  readonly at: string;
}

interface StoreFile {
  version: 1;
  sessions: SessionRecord[];
}

const FILE_VERSION = 1;

/**
 * How long a write waits for another process's lock before it fails, naming the holder. Generous: a
 * phone writes this file (tens of MB) in seconds, and failing a write costs a transcript line.
 */
export const LOCK_WAIT_MS = 30_000;
/**
 * A lock older than this is taken over even though a process with its pid lives: that pid was reused
 * after the writer died, or the holder runs in another pid namespace and cannot be probed.
 */
export const LOCK_STALE_MS = 10 * 60_000;
/** A lock that does not name a holder (written by hand, or read between its create and its write) is left alone this long. */
const LOCK_UNREADABLE_GRACE_MS = 2_000;
/** Breaking a stale lock takes microseconds; a breaker older than this was left by a crash. */
const BREAKER_STALE_MS = 5_000;
const LOCK_POLL_MS = 5;

export interface SessionStoreLockOptions {
  readonly waitMs?: number;
  readonly staleMs?: number;
  /** Whether a process exists. Default: `process.kill(pid, 0)`. */
  readonly alive?: (pid: number) => boolean;
  /**
   * Block for `ms`. The store is synchronous, so the wait is too. Default: `Atomics.wait` where the
   * runtime has it (Node), else a spin; GJS has no `Atomics`, so the app passes `GLib.usleep`.
   */
  readonly sleep?: (ms: number) => void;
  readonly now?: () => number;
}

export interface SessionStoreOptions {
  readonly lock?: SessionStoreLockOptions;
  /** The clock `heads` and `tail` judge the age of a look with. Default: `Date.now`. */
  readonly now?: () => number;
}

/** How long `heads` goes by the directory alone before it reads every record file again. */
export const HEADS_LOOK_MS = 10_000;

/** Names this process in a lock it holds, beside its pid: a pid alone can be reused or repeat across namespaces. */
const PROCESS_TOKEN = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** This process's pid namespace (`pid:[…]`), or `-` where it cannot be read: a pid is only probed within one. */
const PID_NAMESPACE = (() => {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return '-';
  }
})();

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is somebody else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleepSync(ms: number): void {
  const atomics = (globalThis as { Atomics?: typeof Atomics }).Atomics;
  if (atomics && typeof SharedArrayBuffer === 'function') {
    try {
      atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      return;
    } catch {
      // not allowed on this thread: spin below
    }
  }
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // spin: a lock is held for one write, a few milliseconds to a few seconds
  }
}

interface LockHolder {
  readonly pid: number;
  readonly token: string;
  readonly namespace: string;
  readonly text: string;
}

function readLock(path: string): LockHolder | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const [pid, token, namespace] = text.trim().split(/\s+/);
  return { pid: Number.parseInt(pid ?? '', 10), token: token ?? '', namespace: namespace ?? '', text };
}

function ageOf(path: string, now: () => number): number | null {
  try {
    return now() - statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Create `path` holding `content`, exclusively (`O_EXCL`): `true` if this call made it. A reader may see
 * it blank for a moment, which the unreadable grace covers.
 *
 * **Not a `link` of a finished file**, which would never be blank: GJS has no hard-link call, so there
 * `linkSync` starts an `ln` process, on the main loop, for every write of a streaming turn.
 */
function createExclusive(path: string, content: string): boolean {
  let handle: number;
  try {
    handle = openSync(path, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeFileSync(handle, content);
  } catch (error) {
    // Nobody could tell whose it is; do not leave it for the others to wait out.
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(handle);
  }
  return true;
}

/**
 * Run `body` holding `<file>.lock`.
 *
 * - **Taking it** is one exclusive create of a file holding `<pid> <token> <pid namespace>`.
 * - **A stale lock** (holder gone, this very process, or too old) is broken under a second exclusive
 *   file, `<lock>.break`: holding it, the lock is read again and removed only if it is still the one
 *   judged stale. Nobody else removes a lock but its holder, so a fresh lock that replaced the stale
 *   one in between can never be removed by mistake, and two processes are never inside `body` at once.
 * - **A live holder** is waited for up to `waitMs` of real time, then the write fails naming it. A
 *   holder in another pid namespace cannot be probed and is judged by the lock's age alone.
 */
function withFileLock<T>(file: string, options: SessionStoreLockOptions, body: () => T): T {
  const lock = `${file}.lock`;
  const breaker = `${lock}.break`;
  const waitMs = options.waitMs ?? LOCK_WAIT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const alive = options.alive ?? processExists;
  const sleep = options.sleep ?? sleepSync;
  const now = options.now ?? Date.now;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const mine = `${process.pid} ${PROCESS_TOKEN} ${PID_NAMESPACE}\n`;
  const started = now();
  for (;;) {
    // Read back: stopped for longer than the grace between the create and the write, this process may
    // have had its still blank lock broken, and the file is somebody else's.
    if (createExclusive(lock, mine) && readLock(lock)?.token === PROCESS_TOKEN) break;
    const held = readLock(lock);
    const age = ageOf(lock, now);
    if (!held || age === null) {
      // Let go between our create and our read. Bounded, for a directory that only looks writable.
      if (now() - started >= waitMs) throw new Error(`${file} cannot be locked; try again`);
      sleep(1);
      continue;
    }
    if (isStale(held, age, staleMs, alive)) {
      breakStale(lock, breaker, held.text, mine, now);
      continue;
    }
    if (now() - started >= waitMs)
      throw new Error(`${file} is being written by process ${held.pid}; try again`);
    sleep(LOCK_POLL_MS);
  }
  try {
    return body();
  } finally {
    // Only our own: a lock judged stale and broken (it outlived `staleMs`) is somebody else's now.
    if (readLock(lock)?.token === PROCESS_TOKEN) rmSync(lock, { force: true });
  }
}

function isStale(held: LockHolder, age: number, staleMs: number, alive: (pid: number) => boolean): boolean {
  if (!Number.isInteger(held.pid) || held.token === '') return age > LOCK_UNREADABLE_GRACE_MS;
  if (held.token === PROCESS_TOKEN) return true;
  if (age > staleMs) return true;
  // Only a pid of this namespace can be probed; another namespace's lock waits for its age.
  const probeable = held.namespace === PID_NAMESPACE && PID_NAMESPACE !== '-';
  return probeable && !alive(held.pid);
}

/** Remove the lock judged stale (`judged` is its text), holding `<lock>.break`; see `withFileLock`. */
function breakStale(lock: string, breaker: string, judged: string, mine: string, now: () => number): void {
  if (!createExclusive(breaker, mine)) {
    // Somebody else is breaking it; a breaker left by a crash is cleared after a while.
    const age = ageOf(breaker, now);
    if (age !== null && age > BREAKER_STALE_MS) rmSync(breaker, { force: true });
    return;
  }
  try {
    if (readLock(lock)?.text === judged) rmSync(lock, { force: true });
  } finally {
    rmSync(breaker, { force: true });
  }
}

/** What `sessions.json` holds once the sessions live in their own files (ADR 0042). */
interface StoreMarker {
  version: 2;
  layout: string;
}

const MARKER_VERSION = 2;

/** The directory beside `file` that holds one record and one transcript per session: `sessions.d`. */
export function sessionsDirOf(file: string): string {
  return join(dirname(file), `${basename(file).replace(/\.json$/, '')}.d`);
}

/**
 * The file name of a session, from its id. The id is the agent's and opaque, so it is encoded: `/`
 * cannot reach another directory, and `.` is encoded as well, so `..` and a leading dot cannot either.
 * An id too long for a file name keeps its start and gets a hash of the whole; the record file holds
 * the real id, and a read checks it.
 */
const fileKey = (id: string): string => {
  const key = encodeURIComponent(id).replace(/\./g, '%2E');
  return key.length <= 160 ? key : `${key.slice(0, 100)}~${hashHex(id)}`;
};

/** Two FNV-1a passes with different seeds: 16 hex digits, for a file name, not for security. */
function hashHex(text: string): string {
  const pass = (seed: number): string => {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  };
  return pass(0x811c9dc5) + pass(0x050c5d1f);
}

/** `fsync` a directory, so a rename in it survives a power cut. Best effort: not every platform opens one. */
function fsyncDir(path: string): void {
  try {
    const handle = openSync(path, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  } catch {
    // A rename that is not yet on disk is the old state, which every reader handles.
  }
}

/** Write all of `text` at the end of an open file: a write may take fewer bytes than it was given. */
function writeAll(handle: number, text: string): void {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  while (offset < bytes.length) offset += writeSync(handle, bytes, offset, bytes.length - offset);
}

let tempCounter = 0;

/** Write `content` to `target` through a temp file in the same directory, `fsync`ed, then `rename`d. */
function writeAtomic(target: string, content: string): void {
  const temp = join(dirname(target), `.${process.pid}-${Date.now()}-${tempCounter++}.tmp`);
  try {
    writeFileSync(temp, content, { mode: 0o600 });
    // fsync before the rename: the rename is atomic with respect to *other readers*, but without
    // the flush a crash can still leave the renamed file empty on disk.
    const handle = openSync(temp, 'r+');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

const transcriptText = (turns: readonly TranscriptEntry[]): string =>
  turns.map((turn) => `${JSON.stringify(turn)}\n`).join('');

/** Whether `next` is `current` with lines added at the end: the same entries, by identity, then more. */
const isAppend = (current: readonly TranscriptEntry[], next: readonly TranscriptEntry[]): boolean =>
  next.length >= current.length && current.every((entry, index) => next[index] === entry);

export function createSessionStore(file: string, options: SessionStoreOptions = {}): SessionStore {
  const locked = <T>(body: () => T): T => withFileLock(file, options.lock ?? {}, body);
  const dir = sessionsDirOf(file);
  const recordPath = (id: string): string => join(dir, `${fileKey(id)}.json`);
  const turnsPath = (id: string): string => join(dir, `${fileKey(id)}.jsonl`);
  /** The lines rewinds dropped. No session's own file: `fileKey` encodes every `.` of an id. */
  const rewoundPath = (id: string): string => join(dir, `${fileKey(id)}.rewound.jsonl`);

  /** Before the name of each kept page. No other session's file begins like this, for the same reason. */
  const pageStart = (id: string): string => `${fileKey(id)}.page.`;
  const pagePath = (id: string, name: string): string => join(dir, `${pageStart(id)}${name}.html`);

  /** `sessions.json` as it is: missing, the old store holding every session, or the marker. */
  const readTop = (): { kind: 'none' } | { kind: 'v1'; state: StoreFile } | { kind: 'split' } => {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'none' };
      throw error;
    }
    let parsed: StoreFile | StoreMarker;
    try {
      parsed = JSON.parse(raw) as StoreFile | StoreMarker;
    } catch (error) {
      // Named, because the bare parser message ("unexpected end of data at line 1 column 31") is
      // what the GUI's error page showed, and it says what broke but not where. The file is the
      // one thing a person needs to go and look at.
      throw new Error(`${file} is not valid JSON: ${(error as Error).message}`);
    }
    if (parsed?.version === MARKER_VERSION) return { kind: 'split' };
    if (parsed?.version !== FILE_VERSION || !Array.isArray((parsed as StoreFile).sessions)) {
      throw new Error(
        `${file} is not a lotsman session file (version ${String(parsed?.version)}, expected ${FILE_VERSION} or ${MARKER_VERSION})`,
      );
    }
    const state = parsed as StoreFile;
    for (const record of state.sessions) checkRecord(record);
    return { kind: 'v1', state };
  };

  const writeMarker = (): void => {
    const marker: StoreMarker = { version: MARKER_VERSION, layout: basename(dir) };
    writeAtomic(file, `${JSON.stringify(marker)}\n`);
  };

  const writeSession = (into: string, record: SessionRecord): void => {
    const { turns, ...rest } = record;
    // A record of version 1 that lost its turns by hand moves over with an empty transcript.
    writeAtomic(join(into, `${fileKey(record.id)}.jsonl`), transcriptText(Array.isArray(turns) ? turns : []));
    writeAtomic(join(into, `${fileKey(record.id)}.json`), `${JSON.stringify(rest, null, 2)}\n`);
  };

  /**
   * The one-time move from the single file (ADR 0042), holding the lock. Everything is written into a
   * temp directory first; the old file stays the truth until the marker replaces it, so a crash at any
   * point before that makes the move again on the next start, from the old file.
   *
   * **A directory already there is put aside, never deleted.** It is what a move cut short left, or the
   * sessions written since a backup was put back by hand; either way it may hold lines the old file
   * does not, and only the person can say which to keep.
   */
  const migrate = (state: StoreFile): void => {
    const parent = dirname(file);
    const staging = `${dir}.tmp`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const record of state.sessions) writeSession(staging, record);
    fsyncDir(staging);
    if (existsSync(dir)) renameSync(dir, `${dir}.before-${Date.now()}`);
    renameSync(staging, dir);
    const stem = basename(file).replace(/\.json$/, '');
    let backup = join(parent, `${stem}.v1-backup.json`);
    if (existsSync(backup)) backup = join(parent, `${stem}.v1-backup-${Date.now()}.json`);
    copyFileSync(file, backup);
    chmodSync(backup, 0o600);
    // The backup is on disk before the marker replaces the only other copy.
    const handle = openSync(backup, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    fsyncDir(parent);
    writeMarker();
    fsyncDir(parent);
  };

  /** Make sure the sessions are in their own files; moves a version 1 store over first. */
  const settle = (): void => {
    if (readTop().kind !== 'v1') return;
    locked(() => {
      const top = readTop();
      if (top.kind === 'v1') migrate(top.state);
    });
  };

  /** Inside the lock: settled, the directory there, and the marker written so older code stops. */
  const prepareWrite = (): void => {
    const top = readTop();
    if (top.kind === 'v1') migrate(top.state);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (top.kind === 'none') writeMarker();
  };

  /** The text of a record file, `undefined` when there is none. */
  const readHeadText = (stem: string): string | undefined => {
    try {
      return readFileSync(join(dir, `${stem}.json`), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };

  const parseHead = (stem: string, raw: string): SessionHead => {
    let head: SessionHead;
    try {
      head = JSON.parse(raw) as SessionHead;
    } catch (error) {
      throw new Error(`${join(dir, `${stem}.json`)} is not valid JSON: ${(error as Error).message}`);
    }
    // The checked copy is what is returned: `checkRecord` drops fields that are not usable, in place.
    const record = { ...head, turns: [] } as SessionRecord;
    checkRecord(record);
    const { turns: _none, ...checked } = record;
    return checked;
  };

  /** The transcript file's text, `''` when there is none. */
  const readTurnsText = (stem: string): string => {
    try {
      return readFileSync(join(dir, `${stem}.jsonl`), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  };

  /**
   * The transcript, one entry per line. A line that does not parse (a torn last append) is dropped.
   *
   * **An open last line is read again under the lock** when the caller does not hold it: it is most
   * likely another process's append in progress, and the lock waits for it. Without that, a record read
   * mid-append and written back later (`update(id, () => earlier)`) would lose the line. A line still
   * open under the lock is what a crash left.
   */
  const readTurns = (stem: string, held: boolean): TranscriptEntry[] => {
    let raw = readTurnsText(stem);
    if (!held && raw !== '' && !raw.endsWith('\n')) raw = locked(() => readTurnsText(stem));
    const turns: TranscriptEntry[] = [];
    for (const line of raw.split('\n')) {
      if (line === '') continue;
      try {
        turns.push(JSON.parse(line) as TranscriptEntry);
      } catch {
        // Degrade, never reject: one torn line costs that line.
      }
    }
    return turns;
  };

  /** The record without its transcript, as the file `<stem>.json` holds it, or `undefined`. */
  const readHeadAt = (stem: string): SessionHead | undefined => {
    const raw = readHeadText(stem);
    return raw === undefined ? undefined : parseHead(stem, raw);
  };

  /** The record of `id` without its transcript; `undefined` also when a long id's file is another's. */
  const readHead = (id: string): SessionHead | undefined => {
    const head = readHeadAt(fileKey(id));
    return head?.id === id ? head : undefined;
  };

  /** A whole record from its files. `held`: the caller holds the lock (see `readTurns`). */
  const readRecordAt = (stem: string, head: SessionHead, held: boolean): SessionRecord | undefined => {
    const turns = readTurns(stem, held);
    // Removed by another process between the two reads: gone, not a session without lines.
    if (!held && !existsSync(join(dir, `${stem}.json`))) return undefined;
    turns.forEach(sanitizeEntry);
    return { ...head, turns } as SessionRecord;
  };

  const readRecord = (id: string, held = false): SessionRecord | undefined => {
    const head = readHead(id);
    return head === undefined ? undefined : readRecordAt(fileKey(id), head, held);
  };

  /** Add lines to a transcript file. Starts a new line first when a torn append left the last one open. */
  const appendLines = (path: string, entries: readonly TranscriptEntry[]): void => {
    if (entries.length === 0) return;
    let prefix = '';
    try {
      const size = statSync(path).size;
      if (size > 0) {
        const handle = openSync(path, 'r');
        try {
          const last = new Uint8Array(1);
          readSync(handle, last, 0, 1, size - 1);
          if (last[0] !== 0x0a) prefix = '\n';
        } finally {
          closeSync(handle);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const handle = openSync(path, 'a', 0o600);
    try {
      writeAll(handle, `${prefix}${transcriptText(entries)}`);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  };

  /** Run `write`; when it fails, take what it added to the transcript back, so a second try adds no line twice. */
  const allOrNothing = (path: string, write: () => void): void => {
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    try {
      write();
    } catch (error) {
      if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > size) truncateSync(path, size);
      throw error;
    }
  };

  const writeHead = (record: SessionRecord): void => {
    const { turns: _turns, ...rest } = record;
    writeAtomic(recordPath(record.id), `${JSON.stringify(rest, null, 2)}\n`);
  };

  /**
   * Declared as named functions rather than an object literal with `append: (id, e) => this.update(…)`:
   * a `this` inside the literal silently becomes `undefined` the moment somebody writes
   * `const { append } = store`, and the failure is a `TypeError` in a code path that only runs when
   * a transcript is written. A closure over the helpers has no such failure mode.
   */
  const all = (): SessionRecord[] => {
    settle();
    // Checked first: GJS's `readdirSync` throws for a missing directory without an `ENOENT` code.
    if (!existsSync(dir)) return [];
    const records: SessionRecord[] = [];
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue;
      const stem = name.slice(0, -'.json'.length);
      const head = readHeadAt(stem);
      const record =
        head && isAgentChild(head) ? { ...head, turns: [] } : head && readRecordAt(stem, head, false);
      // Gone between the listing and the read: another process removed it.
      if (record) records.push(record);
    }
    return records.sort(byRecency);
  };

  /**
   * The heads as last read, by file name. **Compared by their text, not by a `stat`**: these files are half a
   * kilobyte, and on GJS a `stat` opens and reads the file as well and takes five times as long as reading it.
   * `openAt`: how long the transcript was when it had too few lines to settle the label (`labelFromStart`).
   */
  const known = new Map<string, { text: string; head: ListedSession; openAt: number | null }>();
  /** What the last look at the whole directory found. */
  let listed: { stamp: string; settled: boolean; at: number; heads: readonly ListedSession[] } | null = null;
  const now = options.now ?? Date.now;
  const tails = new TranscriptTails(locked, now);

  const listedAt = (stem: string): ListedSession | undefined => {
    const text = readHeadText(stem);
    if (text === undefined) {
      known.delete(stem);
      return undefined;
    }
    const path = join(dir, `${stem}.jsonl`);
    const sizeNow = (): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    const before = known.get(stem);
    if (before?.text === text && (before.openAt === null || before.openAt === sizeNow())) return before.head;
    const head = parseHead(stem, text);
    // The size first: lines added while the start is read make the next look read it again.
    let openAt: number | null = null;
    const { label, settled } = labelFromStart(head, () => {
      openAt = sizeNow();
      return transcriptStart(path);
    });
    const fresh = { ...head, label };
    known.set(stem, { text, head: fresh, openAt: settled ? null : openAt });
    return fresh;
  };

  /**
   * **Asked every few seconds**, by paired devices and by the window's own tools. Every write of a record is a
   * `rename` into the directory, whoever makes it, so while the directory has the time it had, no record
   * changed. Not relied on for a directory touched just before the look (`SETTLED_MS`).
   */
  const heads = (): ListedSession[] => {
    settle();
    const at = now();
    const found = existsSync(dir) ? statSync(dir, { throwIfNoEntry: false }) : undefined;
    if (!found) return [];
    const stamp = `${found.ino}:${found.mtimeMs}`;
    const age = listed === null ? -1 : at - listed.at;
    if (listed === null || !listed.settled || listed.stamp !== stamp || age < 0 || age >= HEADS_LOOK_MS) {
      const stems = new Set(
        readdirSync(dir).flatMap((name) =>
          name.startsWith('.') || !name.endsWith('.json') ? [] : [name.slice(0, -'.json'.length)],
        ),
      );
      for (const stem of known.keys()) if (!stems.has(stem)) known.delete(stem);
      listed = {
        stamp,
        settled: found.mtimeMs < at - SETTLED_MS,
        at,
        heads: [...stems].flatMap((stem) => listedAt(stem) ?? []).sort(byRecency),
      };
    }
    // Copies: what a caller does to its list is not the next one's.
    return listed.heads.map((head) => ({ ...head }));
  };

  const head = (id: string): ListedSession | undefined => {
    settle();
    const found = listedAt(fileKey(id));
    return found?.id === id ? { ...found } : undefined;
  };

  const tail = (id: string, window: TailWindow): TranscriptTail | undefined => {
    settle();
    const found = readHead(id);
    if (!found) return undefined;
    const read = tails.read(turnsPath(id), found.revision ?? 0, window);
    // Removed by another process between the two reads.
    if (!existsSync(recordPath(id))) return undefined;
    read.entries.forEach(sanitizeEntry);
    return { head: found, ...read };
  };

  const get = (id: string): SessionRecord | undefined => {
    settle();
    return readRecord(id);
  };

  const create = (record: SessionRecord): SessionRecord => {
    assertScopeIsNotAuthority(record as unknown as Record<string, unknown>);
    return locked(() => {
      prepareWrite();
      if (existsSync(recordPath(record.id))) throw new Error(`a session with id ${record.id} already exists`);
      writeSession(dir, record);
      return record;
    });
  };

  const update = (id: string, change: (record: SessionRecord) => SessionRecord): SessionRecord =>
    locked(() => {
      prepareWrite();
      const current = readRecord(id, true);
      if (!current) throw new Error(`no session with id ${id}`);
      const next = change(current);
      // The change function is caller code and may well have spread something in. Checked on the way
      // out, not only on the way in.
      assertScopeIsNotAuthority(next as unknown as Record<string, unknown>);
      if (next.turns !== current.turns) {
        if (isAppend(current.turns, next.turns))
          appendLines(turnsPath(id), next.turns.slice(current.turns.length));
        else writeAtomic(turnsPath(id), transcriptText(next.turns));
      }
      writeHead(next);
      return next;
    });

  const updateHead = (id: string, change: (head: SessionHead) => SessionHead): SessionHead =>
    locked(() => {
      prepareWrite();
      const current = readHead(id);
      if (!current) throw new Error(`no session with id ${id}`);
      const next = change(current);
      assertScopeIsNotAuthority(next as unknown as Record<string, unknown>);
      writeHead({ ...next, turns: [] });
      return next;
    });

  /** A message brings a session back out of the archive, and with it what it hangs under (ADR 0055). */
  let returned = 0;
  const bringBack = (record: SessionRecord, entries: readonly TranscriptEntry[]): SessionRecord => {
    if (!holdsPrompt(entries)) return record;
    if (record.archivedAt !== undefined) returned++;
    const seen = new Set([record.id]);
    for (let up = localParentOf(record); up !== null && !seen.has(up);) {
      seen.add(up);
      const head = readHead(up);
      if (!head) break;
      const parent = { ...head, turns: [] } as SessionRecord;
      if (parent.archivedAt !== undefined) {
        writeHead(withoutArchived(parent));
        returned++;
      }
      up = localParentOf(parent);
    }
    return withoutArchived(record);
  };

  const append = (id: string, entries: TranscriptEntry[]): SessionRecord =>
    update(id, (record) => bringBack(appendTurns(record, entries), entries));

  /** The path a streaming turn takes: it adds lines and rewrites the small record, never reading a transcript. */
  const appendMany = (batches: ReadonlyMap<string, readonly TranscriptEntry[]>): AppendResult =>
    locked(() => {
      prepareWrite();
      const missing: string[] = [];
      const failed = new Map<string, Error>();
      for (const [id, entries] of batches) {
        if (entries.length === 0) continue;
        try {
          const head = readHead(id);
          if (!head) {
            missing.push(id);
            continue;
          }
          const next = bringBack(appendTurns({ ...head, turns: [] } as SessionRecord, [...entries]), entries);
          assertScopeIsNotAuthority(next as unknown as Record<string, unknown>);
          allOrNothing(turnsPath(id), () => {
            appendLines(turnsPath(id), entries);
            writeHead(next);
          });
        } catch (error) {
          failed.set(id, error instanceof Error ? error : new Error(String(error)));
        }
      }
      return { missing, failed };
    });

  const truncate = (id: string, cut: TranscriptCut): SessionRecord =>
    locked(() => {
      prepareWrite();
      const current = readRecord(id, true);
      if (!current) throw new Error(`no session with id ${id}`);
      const first = current.turns[cut.keep];
      if (first === undefined || first.text !== cut.first.text || first.at !== cut.first.at)
        throw new Error(`the transcript of session ${id} changed, so it was not cut`);
      // The dropped lines are on disk before the transcript loses them; the rename then swaps the short
      // transcript in whole. A crash leaves the old transcript or the new one, never a part.
      appendLines(rewoundPath(id), current.turns.slice(cut.keep));
      fsyncDir(dir);
      const next: SessionRecord = {
        ...current,
        turns: current.turns.slice(0, cut.keep),
        updatedAt: cut.at,
        revision: (current.revision ?? 0) + 1,
      };
      if (endsUnanswered(next.turns)) next.lastTurnFailed = true;
      else delete next.lastTurnFailed;
      writeAtomic(turnsPath(id), transcriptText(next.turns));
      writeHead(next);
      const kept = new Set(next.turns.map(({ fragment }) => fragment?.page));
      for (const { fragment } of current.turns.slice(cut.keep))
        if (isPageName(fragment?.page) && !kept.has(fragment.page))
          rmSync(pagePath(id, fragment.page), { force: true });
      fsyncDir(dir);
      return next;
    });

  const keepPage = (id: string, name: string, html: string): void =>
    locked(() => {
      prepareWrite();
      if (!isPageName(name)) throw new Error('this is no name of a page');
      if (!readHead(id)) throw new Error(`no session with id ${id}`);
      if (existsSync(pagePath(id, name))) return;
      writeAtomic(pagePath(id, name), html);
      fsyncDir(dir);
    });

  const page = (id: string, name: string): string | null => {
    if (!isPageName(name)) return null;
    try {
      return readFileSync(pagePath(id, name), 'utf8');
    } catch {
      return null;
    }
  };

  /** Delete the files of `where` that hold a page of one of `ids`. */
  const dropPages = (where: string, ids: readonly string[]): void => {
    const starts = ids.map(pageStart);
    for (const name of readdirSync(where))
      if (starts.some((start) => name.startsWith(start))) rmSync(join(where, name), { force: true });
  };

  const remove = (id: string): readonly string[] =>
    locked(() => {
      prepareWrite();
      if (!readHead(id)) return [];
      const gone = [id];
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || !name.endsWith('.json')) continue;
        const head = readHeadAt(name.slice(0, -'.json'.length));
        if (head && isAgentChild(head) && head.parent === id) gone.push(head.id);
      }
      // The parent last: cut off in between, a subagent without its parent would be left for good.
      for (const one of [...gone].reverse()) {
        rmSync(recordPath(one), { force: true });
        rmSync(turnsPath(one), { force: true });
        rmSync(rewoundPath(one), { force: true });
      }
      dropPages(dir, gone);
      return gone;
    });

  const removeFromCopies = (ids: readonly string[]): readonly string[] =>
    locked(() => {
      const parent = dirname(file);
      if (ids.length === 0 || !existsSync(parent)) return [];
      const stem = basename(file).replace(/\.json$/, '');
      const gone = new Set(ids);
      const left: string[] = [];
      for (const name of readdirSync(parent)) {
        const path = join(parent, name);
        try {
          if (name.startsWith(`${stem}.v1-backup`) && name.endsWith('.json')) {
            const raw = readFileSync(path, 'utf8');
            // Most deletes are of sessions younger than the backup: no parse for those.
            if (!ids.some((id) => raw.includes(JSON.stringify(id)))) continue;
            const state = JSON.parse(raw) as StoreFile;
            const sessions = state.sessions.filter(
              (record) => !gone.has(record.id) && !(isAgentChild(record) && gone.has(record.parent ?? '')),
            );
            if (sessions.length !== state.sessions.length)
              writeAtomic(path, `${JSON.stringify({ ...state, sessions })}\n`);
          } else if (name.startsWith(`${basename(dir)}.before-`)) {
            for (const id of ids)
              for (const end of ['json', 'jsonl', 'rewound.jsonl'])
                rmSync(join(path, `${fileKey(id)}.${end}`), { force: true });
            dropPages(path, ids);
          }
        } catch {
          left.push(path);
        }
      }
      return left;
    });

  return {
    all,
    heads,
    head,
    tail,
    broughtBack: () => returned,
    get,
    create,
    update,
    updateHead,
    append,
    appendMany,
    keepPage,
    page,
    truncate,
    remove,
    removeFromCopies,
  };
}

/**
 * The checks every record gets on read. A file that grew an authority field by hand is exactly the case
 * the canary exists for, and it is caught on read rather than on the next write.
 */
function checkRecord(record: SessionRecord): void {
  assertScopeIsNotAuthority(record as unknown as Record<string, unknown>);
  sanitizeTitles(record);
  if (Array.isArray(record?.turns)) record.turns.forEach(sanitizeEntry);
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
  if ('promptRef' in entry && !isPromptRef(entry.promptRef)) delete entry.promptRef;
  if ('failure' in entry && !isTurnFailure(entry.failure)) delete entry.failure;
  if ('picturesLeft' in entry && typeof entry.picturesLeft !== 'number') delete entry.picturesLeft;
  if ('notice' in entry && !isEntryNotice(entry.notice)) delete entry.notice;
  if ('delivery' in entry && !isDelivery(entry.delivery)) delete entry.delivery;
  if ('fragment' in entry && !isEntryFragment(entry.fragment)) delete entry.fragment;
  if ('spoken' in entry && typeof entry.spoken !== 'string') delete entry.spoken;
  if ('answers' in entry && !isFragmentAnswer(entry.answers)) delete entry.answers;
}

function isEntryFragment(value: unknown): boolean {
  if (!isObject(value) || typeof value.id !== 'string' || !isObject(value.data)) return false;
  return value.page === undefined || isPageName(value.page);
}

function isFragmentAnswer(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.fragment === 'string' &&
    Array.isArray(value.values) &&
    value.values.every((one) => typeof one === 'string')
  );
}

function isDelivery(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.state === 'string' &&
    Array.isArray(value.of) &&
    value.of.every((at) => typeof at === 'string') &&
    isOptionalString(value.why)
  );
}

function isPromptRef(value: unknown): boolean {
  return isObject(value) && typeof value.cursor === 'string' && isOptionalString(value.model);
}

function isEntryNotice(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.title === 'string' &&
    isOptionalString(value.detail) &&
    isOptionalString(value.severity) &&
    isOptionalString(value.model) &&
    isOptionalString(value.effort) &&
    isOptionalString(value.before) &&
    isOptionalString(value.account)
  );
}

function isTurnFailure(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.kind === 'string' &&
    isOptionalString(value.reason) &&
    isOptionalString(value.until) &&
    (value.bytes === undefined || typeof value.bytes === 'number')
  );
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
  if ('lastTurnFailed' in record && record.lastTurnFailed !== true) delete record.lastTurnFailed;
  if ('parent' in record && (typeof record.parent !== 'string' || record.parent === '')) delete record.parent;
  if (
    'parentDevice' in record &&
    (typeof record.parentDevice !== 'string' || record.parentDevice === '' || record.parent === undefined)
  )
    delete record.parentDevice;
  if ('agentChild' in record && (record.agentChild !== true || record.parent === undefined))
    delete record.agentChild;
  if ('archivedAt' in record && (typeof record.archivedAt !== 'string' || record.archivedAt.trim() === ''))
    delete record.archivedAt;
  if ('archivedBy' in record && (record.archivedBy !== 'age' || record.archivedAt === undefined))
    delete record.archivedBy;
  for (const key of ['favouriteAt', 'touchedAt'] as const)
    if (key in record && (typeof record[key] !== 'string' || !Number.isFinite(Date.parse(record[key]))))
      delete record[key];
  // Whatever a hand wrote there, it is read as the stricter of the two.
  if ('supervised' in record) record.supervised = true;
  if ('hostOnly' in record && record.hostOnly !== true) delete record.hostOnly;
  for (const key of ['wanted', 'reported'] as const) {
    if (!(key in record)) continue;
    const values = cleanWanted(record[key]);
    if (values === null) delete record[key];
    else record[key] = values;
  }
  if ('mcp' in record) {
    const mcp = cleanMcp(record.mcp);
    if (mcp === null) delete record.mcp;
    else record.mcp = mcp;
  }
  if ('movedTo' in record) {
    const to = record.movedTo as unknown;
    const whole =
      isObject(to) &&
      ['device', 'name', 'at'].every(
        (key) => typeof to[key] === 'string' && (to[key] as string).trim() !== '',
      );
    if (!whole) delete record.movedTo;
  }
  for (const key of ['userTitle', 'agentTitle', 'namedTitle', 'avatarIcon'] as const) {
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
