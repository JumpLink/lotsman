/**
 * The work a restart, a crash or a quit cut off, for every session of the window (ADR 0045).
 *
 * `interrupted.json` in the state directory says which sessions had unfinished work, kept in step while
 * the window runs, so whatever ends the process leaves the truth behind. The next start takes it, goes on
 * with those sessions one after another (`continuation-queue.ts`) or, after a quit, offers to.
 *
 * **A scope, not a grant** (guardrail 1). An entry names what to reopen. `ranAuto` is an observation: it
 * makes the window *ask* whether a session may run in Auto again. Nothing reads it as a yes unless the person
 * said so for every restart (`autoAfterRestart` in `settings.json`, ADR 0045).
 *
 * **A turn that kills Lotsman ends up standing still** (`death-count.ts`). An entry is on trial on disk before its
 * prompt goes out, and every death it was at work in is counted. Such a session, like every other one that is
 * not continued, stays on this record (`still`) until it works again or the person dismissed it.
 *
 * Only node built-ins and pure helpers are imported, so `scripts/continue-after-restart.mjs` runs this very
 * file under plain Node. No `gi://`, no gettext, no `@lotsman/*`.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { blamed, countDeath, deathsAfter, oneByOne, withoutTrial, type Deaths } from './death-count.ts';
import { writePrivateFile } from './private-file.ts';

/** Older than this, nothing is continued: the checkout and the person's plans have moved on (ADR 0014). */
export const INTERRUPTED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** How often the file's time is renewed while work runs, so a long turn is not taken for an old one. */
export const REFRESH_MS = 10 * 60 * 1000;

/**
 * How long work whose agent died stays on record. A logout or a stopped control group ends the agents
 * and the window together, and the agents may be gone first; on a busy machine by many seconds.
 */
export const AGENT_GONE_GRACE_MS = 30_000;

/**
 * Whether an agent died in a way a shutdown may explain. One stopped because memory ran out (ADR 0050) did
 * not: its session is over at once, and going on with it by itself would fill the memory again.
 */
export function agentDied(attachment: { readonly status: string; readonly forMemory?: true }): boolean {
  return attachment.status === 'gone' && attachment.forMemory !== true;
}

/** How the last copy ended. `died` is what the file says while a copy runs. */
export type EndedBy = 'died' | 'restart' | 'quit';

/** What was unfinished: a running turn, background work of the agent, messages of agents in the queue. */
export type Work = 'turn' | 'tasks' | 'messages';

/**
 * Why a session that was cut off is not continued: Lotsman kept dying with it, it was cut off more than a day
 * ago, or it was tried and could not go on.
 */
export type SkipReason = 'crash' | 'old' | 'failed';
const SKIP: readonly SkipReason[] = ['crash', 'old', 'failed'];

export interface InterruptedEntry extends Deaths {
  readonly id: string;
  /** Epoch ms: when it was last known to be working. */
  readonly at: number;
  readonly work: readonly Work[];
  /** Queued messages of other sessions, delivered with the continuation. Never the person's words. */
  readonly messages?: string;
  /** It ran in Auto mode. What follows from it is the person's choice; see the file header. */
  readonly ranAuto?: true;
  /** `lotsman listen` ran it, so its own journal says whether it was cut off (`host-turns.ts`). */
  readonly inListen?: true;
  /** Not continued without a tap: the person quit while it ran. */
  readonly asks?: true;
  /** It waits for its turn or for the person and does not work: a death now says nothing about it. */
  readonly waits?: true;
  /** It is not continued, and the person has not dealt with it yet. */
  readonly still?: SkipReason;
  /**
   * What it had asked the person, in one line, unanswered when the copy ended. It is shown and told, and
   * nothing reads an answer out of it: the question itself went with the agent (guardrail 2).
   */
  readonly asked?: string;
}

/** A question that went with its agent, in a session nothing continues: the person is told until they saw it. */
export interface LostQuestion {
  readonly id: string;
  readonly asked: string;
  /** Why the session does not go on, as a sentence. */
  readonly why: string;
  /** Because its folder is gone, which the person can change. */
  readonly folder?: true;
  /** Epoch ms. */
  readonly at: number;
}

/** More than anybody reads; the newest stay. */
const MAX_LOST = 20;

/** What the desk was still owed or owing, beside the sessions' own work. */
export interface DeskState {
  /** Sub-sessions seen working, whose holder is owed a notice when they end. */
  readonly awaited: readonly string[];
  /** Notices not delivered yet, by the id of the session they are for (`''`: the main session). */
  readonly notices: Readonly<Record<string, readonly string[]>>;
  /** Holders of awaited sub-sessions that ran in Auto and were at rest. Read like `ranAuto`. */
  readonly autoHolders?: readonly string[];
}

export const NO_DESK_STATE: DeskState = { awaited: [], notices: {} };

interface InterruptedFile extends DeskState {
  readonly version: 1;
  /** The version that wrote it. */
  readonly from: string;
  readonly at: number;
  readonly ended: EndedBy;
  /** The session on screen, reopened first. */
  readonly open: string | null;
  /** Written by `scripts/continue-after-restart.mjs`, for a copy too old to write it. */
  readonly seeded?: true;
  readonly sessions: readonly InterruptedEntry[];
  readonly lost?: readonly LostQuestion[];
}

export function interruptedFile(stateDir: string): string {
  return join(stateDir, 'interrupted.json');
}

/** The one-session marker of copies up to 0.8 (`turn-running.json`), still read once after an update. */
export function legacyMarkerFile(stateDir: string): string {
  return join(stateDir, 'turn-running.json');
}

// ─── reading ──────────────────────────────────────────────────────────────────────────────────

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const WORK: readonly Work[] = ['turn', 'tasks', 'messages'];

function parseEntry(value: unknown): InterruptedEntry | null {
  if (!isObject(value) || !isText(value['id']) || typeof value['at'] !== 'number') return null;
  const listed = Array.isArray(value['work']) ? value['work'] : [];
  return {
    id: value['id'],
    at: value['at'],
    work: WORK.filter((kind) => listed.includes(kind)),
    ...(isText(value['messages']) ? { messages: value['messages'] } : {}),
    ...(value['ranAuto'] === true ? { ranAuto: true as const } : {}),
    // An older copy wrote `continued` for a restart somebody asked for as well: no evidence, so not read.
    ...(typeof value['deaths'] === 'number' && value['deaths'] > 0 ? { deaths: value['deaths'] } : {}),
    ...(value['trial'] === true ? { trial: true as const } : {}),
    ...(value['waits'] === true ? { waits: true as const } : {}),
    ...(SKIP.includes(value['still'] as SkipReason) ? { still: value['still'] as SkipReason } : {}),
    ...(value['inListen'] === true ? { inListen: true as const } : {}),
    ...(value['asks'] === true ? { asks: true as const } : {}),
    ...(isText(value['asked']) ? { asked: value['asked'] } : {}),
  };
}

function parseLost(value: unknown): LostQuestion | null {
  if (!isObject(value) || typeof value['at'] !== 'number') return null;
  const { id, asked, why, at, folder } = value;
  if (!isText(id) || !isText(asked) || !isText(why)) return null;
  return { id, asked, why, at, ...(folder === true ? { folder } : {}) };
}

function parseFile(text: string): InterruptedFile | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value) || value['version'] !== 1 || typeof value['at'] !== 'number') return null;
  const ended = value['ended'];
  const notices: Record<string, string[]> = {};
  if (isObject(value['notices']))
    for (const [holder, lines] of Object.entries(value['notices']))
      if (Array.isArray(lines) && lines.some(isText)) notices[holder] = lines.filter(isText);
  return {
    version: 1,
    from: isText(value['from']) ? value['from'] : 'unknown',
    at: value['at'],
    ended: ended === 'restart' || ended === 'quit' ? ended : 'died',
    open: isText(value['open']) ? value['open'] : null,
    ...(value['seeded'] === true ? { seeded: true as const } : {}),
    awaited: Array.isArray(value['awaited']) ? value['awaited'].filter(isText) : [],
    autoHolders: Array.isArray(value['autoHolders']) ? value['autoHolders'].filter(isText) : [],
    notices,
    sessions: (Array.isArray(value['sessions']) ? value['sessions'] : []).flatMap(
      (entry) => parseEntry(entry) ?? [],
    ),
    lost: (Array.isArray(value['lost']) ? value['lost'] : []).flatMap((entry) => parseLost(entry) ?? []),
  };
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The old marker as one entry; the file is gone afterwards, whatever it held. */
function takeLegacyMarker(stateDir: string): InterruptedEntry | null {
  const file = legacyMarkerFile(stateDir);
  const text = readText(file);
  if (text === null) return null;
  rmSync(file, { force: true });
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value) || !isText(value['sessionId']) || typeof value['at'] !== 'number') return null;
    return parseEntry({ ...value, id: value['sessionId'], work: ['turn'] });
  } catch {
    return null;
  }
}

export interface Skipped {
  readonly entry: InterruptedEntry;
  readonly why: SkipReason;
  /** An earlier start found it already: its chat says so, and whoever started it knows. */
  readonly known?: true;
}

/** What the last copy left behind, sorted by what to do with it. */
export interface Interruption extends DeskState {
  readonly autoHolders: readonly string[];
  readonly ended: EndedBy;
  readonly open: string | null;
  /** The last copy kept this record itself: it names every session, and one it does not name had ended. */
  readonly complete: boolean;
  /** Go on by themselves. */
  readonly go: readonly InterruptedEntry[];
  /** Those of `go` that go on one at a time, because one of them may be what Lotsman dies of. */
  readonly oneByOne: ReadonlySet<string>;
  /** Wait for the person's one tap. */
  readonly offer: readonly InterruptedEntry[];
  readonly skipped: readonly Skipped[];
  /** Questions of sessions an earlier start did not go on with, not seen by the person yet. */
  readonly lost: readonly LostQuestion[];
}

const NOTHING: Interruption = {
  ended: 'quit',
  open: null,
  complete: false,
  go: [],
  oneByOne: new Set(),
  offer: [],
  skipped: [],
  lost: [],
  autoHolders: [],
  ...NO_DESK_STATE,
};

export interface TakeOptions {
  readonly now?: number;
  /**
   * The turns `listen` left, now this window's: `listen` offered them, or does not run and they came out of
   * its journal. One that is not here has ended, is still running, or was continued by `listen`.
   */
  readonly turns?: readonly (Omit<InterruptedEntry, 'work'> & {
    readonly tasksOnly?: true;
    readonly died?: true;
    readonly blamed?: true;
  })[];
  /** This very copy reads its own record, because only `listen` ended: nothing it holds itself was cut off. */
  readonly alive?: boolean;
}

/**
 * Read what the last copy left. The file itself is not deleted here: `InterruptedJournal.carry` rewrites it
 * with what still waits, so a copy that dies while it works through the list loses nothing.
 */
export function readInterruption(stateDir: string, options: TakeOptions = {}): Interruption {
  const now = options.now ?? Date.now();
  const legacy = takeLegacyMarker(stateDir);
  const text = readText(interruptedFile(stateDir));
  const file = text === null ? null : parseFile(text);
  const turns = new Map((options.turns ?? []).map((turn) => [turn.id, turn]));
  if (!file && !legacy && turns.size === 0) return NOTHING;

  const ended = file?.ended ?? 'died';
  const died = ended === 'died' && options.alive !== true;
  const sessions = new Map(
    (file?.sessions ?? []).map((entry) => {
      // What runs in `listen` did not end with this copy; its own record says how it did, below.
      if (entry.waits || entry.inListen) return [entry.id, entry] as const;
      return [entry.id, died ? countDeath(entry) : withoutTrial(entry)] as const;
    }),
  );
  if (legacy && !sessions.has(legacy.id)) sessions.set(legacy.id, legacy);

  for (const [id, turn] of turns) {
    // From here on it is this window's, wherever it runs: a next copy must not take it for `listen`'s. Its mode
    // is what `listen` says: it may have changed since the window wrote its record.
    const before = sessions.get(id);
    const {
      inListen: _was,
      ranAuto: _then,
      deaths = 0,
      trial,
      ...known
    } = before ?? {
      id,
      at: turn.at,
      work: [],
    };
    // Both keep count. The window knows what it had continued, `listen` whether it died.
    const own = turn.died && before?.inListen ? deaths + 1 : deaths;
    const counted = Math.max(own, turn.deaths ?? 0);
    const cut: Work = turn.tasksOnly ? 'tasks' : 'turn';
    const work = WORK.filter((kind) => kind === cut || (kind !== 'turn' && known.work.includes(kind)));
    sessions.set(id, {
      ...known,
      work,
      ...(counted > 0 ? { deaths: counted } : {}),
      ...(turn.died && (trial || turn.trial) ? { trial: true as const } : {}),
      ...(turn.ranAuto ? { ranAuto: true as const } : {}),
      ...(turn.asked ? { asked: turn.asked } : {}),
    });
  }
  const all = [...sessions.values()];
  const guilty = new Set([
    ...blamed(all.filter(({ inListen, still }) => !inListen && !still)),
    ...[...turns.values()].flatMap((turn) => (turn.blamed ? turn.id : [])),
  ]);
  const go: InterruptedEntry[] = [];
  const offer: InterruptedEntry[] = [];
  const skipped: Skipped[] = [];
  for (const { trial: _trial, waits: _waits, still, ...left } of all) {
    if (still) {
      skipped.push({ entry: left, why: still, known: true });
      continue;
    }
    // What `listen` ran and did not hand over is still running or has ended. Only messages that waited in
    // this window's queue are left to deliver.
    if (left.inListen && !left.messages) continue;
    const entry: InterruptedEntry = left.inListen ? { ...left, work: ['messages'] } : left;
    if (now - entry.at > INTERRUPTED_MAX_AGE_MS) skipped.push({ entry, why: 'old' });
    else if (entry.asks) offer.push(entry);
    else if (guilty.has(entry.id)) skipped.push({ entry, why: 'crash' });
    else go.push(entry);
  }
  const fresh = file !== null && now - file.at <= INTERRUPTED_MAX_AGE_MS;
  return {
    ended,
    open: file ? file.open : (legacy?.id ?? null),
    complete: file !== null && file.seeded !== true,
    go: openFirst(go, file ? file.open : (legacy?.id ?? null)),
    oneByOne: guilty.size > 0 ? new Set() : oneByOne(go),
    offer: openFirst(offer, file?.open ?? null),
    skipped,
    lost: file?.lost ?? [],
    awaited: fresh ? file.awaited : [],
    notices: fresh ? file.notices : {},
    autoHolders: (fresh && file.autoHolders) || [],
  };
}

/**
 * With the session a restart record names (`restart-resume.json`). A copy that kept no complete record of
 * its own wrote only that one: it goes on as it always did, beside whatever else is known.
 */
export function withRestarted(
  left: Interruption,
  sessionId: string | null,
  now: number = Date.now(),
): Interruption {
  if (sessionId === null) return left;
  const known = [...left.go, ...left.offer].some(({ id }) => id === sessionId);
  const go: readonly InterruptedEntry[] =
    known || left.complete ? left.go : [{ id: sessionId, at: now, work: ['turn'] }, ...left.go];
  return { ...left, ended: 'restart', open: sessionId, go: openFirst(go, sessionId) };
}

function openFirst(entries: readonly InterruptedEntry[], open: string | null): InterruptedEntry[] {
  return [...entries.filter(({ id }) => id === open), ...entries.filter(({ id }) => id !== open)];
}

// ─── writing ──────────────────────────────────────────────────────────────────────────────────

/** One session of the window as the journal sees it, read fresh on every look. */
export interface LiveWork {
  readonly id: string;
  readonly turn: boolean;
  readonly tasks: boolean;
  /** Messages of other sessions waiting in its queue, `''` for none. */
  readonly messages: string;
  readonly auto: boolean;
  /** Its agent process is gone (`agentDied`). */
  readonly gone: boolean;
  /** What it asks the person right now, in one line; absent or `null` for nothing. */
  readonly asked?: string | null;
}

/** Keeps `interrupted.json` in step with the window, writing only when something changed. */
export class InterruptedJournal {
  readonly #stateDir: string;
  readonly #version: string;
  readonly #inListen: boolean;
  /** Sessions seen working now. */
  readonly #working = new Map<string, InterruptedEntry>();
  /** Sessions an earlier copy left, still waiting for their turn or for the person's tap. */
  readonly #carried = new Map<string, InterruptedEntry>();
  /** When this copy continued a session that still works on it, and the deaths it had by then. */
  readonly #begun = new Map<string, { readonly at: number; readonly deaths: number }>();
  /** Continued, and not seen working yet; `true` once the start has been settled either way. */
  readonly #continuing = new Map<string, { readonly entry: InterruptedEntry; settled: boolean }>();
  readonly #goneAt = new Map<string, number>();
  #lost: readonly LostQuestion[] = [];
  #desk: DeskState = NO_DESK_STATE;
  #open: string | null = null;
  #ended: EndedBy = 'died';
  #written: string | null = null;
  #writtenAt = 0;

  constructor(stateDir: string, version: string, inListen = false) {
    this.#stateDir = stateDir;
    this.#version = version;
    this.#inListen = inListen;
  }

  /** What an earlier copy left and this one has not dealt with yet. */
  carry(entries: readonly InterruptedEntry[], now: number = Date.now()): void {
    for (const entry of entries) this.#carried.set(entry.id, entry);
    this.#write(now);
  }

  /** The questions the person has still to see, all of them: over a restart too, until this says otherwise. */
  keepLost(lost: readonly LostQuestion[], now: number = Date.now()): void {
    this.#lost = lost.slice(-MAX_LOST);
    this.#write(now);
  }

  /** `id` is not going to be continued: declined, stopped, or it could not be. */
  drop(id: string, now: number = Date.now()): void {
    this.#continuing.delete(id);
    if (!this.#working.has(id)) this.#begun.delete(id);
    if (this.#carried.delete(id)) this.#write(now);
  }

  /** `entry` is not continued: on record until it works again or is dropped, over restarts too. */
  stand(entry: InterruptedEntry, why: SkipReason, now: number = Date.now()): void {
    const { asks: _asks, ...rest } = entry;
    this.#continuing.delete(entry.id);
    this.#begun.delete(entry.id);
    this.#carried.set(entry.id, { ...rest, still: why });
    this.#write(now);
  }

  /** Deleted sessions (ADR 0055): nothing of them stays on record, a question somebody has still to see included. */
  forget(ids: ReadonlySet<string>, now: number = Date.now()): void {
    for (const id of ids) {
      this.#working.delete(id);
      this.#carried.delete(id);
      this.#continuing.delete(id);
      this.#begun.delete(id);
      this.#goneAt.delete(id);
    }
    this.#lost = this.#lost.filter(({ id }) => !ids.has(id));
    const { awaited, notices, autoHolders } = this.#desk;
    this.#desk = {
      awaited: awaited.filter((id) => !ids.has(id)),
      notices: Object.fromEntries(Object.entries(notices).filter(([id]) => !ids.has(id))),
      ...(autoHolders ? { autoHolders: autoHolders.filter((id) => !ids.has(id)) } : {}),
    };
    if (this.#open !== null && ids.has(this.#open)) this.#open = null;
    this.#write(now);
  }

  /** On disk before the prompt goes out: from here on a death counts against `id`. */
  continuing(id: string, now: number = Date.now()): void {
    const {
      asks: _asked,
      messages: _sent,
      still: _still,
      deaths = 0,
      ...left
    }: InterruptedEntry = this.#carried.get(id) ?? { id, at: now, work: [] };
    this.#carried.delete(id);
    this.#begun.set(id, { at: now, deaths });
    this.#continuing.set(id, { entry: { ...left, id, at: now, work: ['turn'] }, settled: false });
    this.#write(now);
  }

  /** The start of `id` is over, whatever came of it: the next look decides whether it works. */
  settled(id: string): void {
    const started = this.#continuing.get(id);
    if (started) started.settled = true;
  }

  sync(
    sessions: readonly LiveWork[],
    desk: DeskState = NO_DESK_STATE,
    open: string | null = null,
    now: number = Date.now(),
  ): void {
    if (this.#ended !== 'died') return;
    const seen = new Set<string>();
    for (const live of sessions) {
      const work: Work[] = [
        ...(live.turn ? ['turn' as const] : []),
        ...(live.tasks ? ['tasks' as const] : []),
        ...(live.messages !== '' ? ['messages' as const] : []),
      ];
      const before = this.#working.get(live.id);
      if (work.length === 0) {
        if (!before || !live.gone) continue;
        const since = this.#goneAt.get(live.id) ?? now;
        this.#goneAt.set(live.id, since);
        if (now - since < AGENT_GONE_GRACE_MS) seen.add(live.id);
        continue;
      }
      seen.add(live.id);
      this.#goneAt.delete(live.id);
      this.#continuing.delete(live.id);
      // Whoever woke one that Lotsman kept dying with, its count goes on: once more, and it stands still again.
      const { still, deaths = 0 } = this.#carried.get(live.id) ?? {};
      if (still === 'crash') this.#begun.set(live.id, { at: now, deaths });
      // The person went on in a session that still waited: there is nothing left to continue.
      this.#carried.delete(live.id);
      this.#working.set(live.id, {
        id: live.id,
        at: now,
        work,
        ...(live.messages !== '' ? { messages: live.messages } : {}),
        ...(live.auto ? { ranAuto: true as const } : {}),
        ...(live.asked ? { asked: live.asked } : {}),
        ...(this.#inListen ? { inListen: true as const } : {}),
      });
    }
    for (const id of this.#working.keys())
      if (!seen.has(id)) {
        this.#working.delete(id);
        this.#goneAt.delete(id);
      }
    for (const [id, { settled }] of this.#continuing) if (settled) this.#continuing.delete(id);
    // Its turn ended, so the next one starts from zero.
    for (const id of this.#begun.keys())
      if (!this.#working.has(id) && !this.#continuing.has(id)) this.#begun.delete(id);
    this.#desk = desk;
    this.#open = open;
    this.#write(now);
  }

  /**
   * This copy ends on purpose. What is on record now stays, whatever the closing agents still report.
   * After a quit nothing goes on without a tap, a session that still waited for its turn included.
   */
  end(by: 'restart' | 'quit', now: number = Date.now()): void {
    if (this.#ended !== 'died') return;
    this.#ended = by;
    this.#write(now, true);
  }

  /** The restart did not happen: this copy goes on. */
  resume(now: number = Date.now()): void {
    if (this.#ended === 'died') return;
    this.#ended = 'died';
    this.#write(now, true);
  }

  #write(now: number, force = false): void {
    const working = [...this.#working.values()];
    const own = [...working, ...[...this.#continuing.values()].map(({ entry }) => entry)];
    const quit = this.#ended === 'quit';
    const asking = (entry: InterruptedEntry): InterruptedEntry =>
      quit && !entry.inListen && !entry.still ? { ...entry, asks: true } : entry;
    const counted = (entry: InterruptedEntry): InterruptedEntry => {
      const begun = this.#begun.get(entry.id);
      return begun ? { ...entry, ...deathsAfter(begun.deaths, now - begun.at) } : entry;
    };
    const sessions = [
      ...own.map((entry) => asking({ ...counted(entry), at: now })),
      // Their own time stays: a day is counted from the interruption, not from the last restart.
      ...[...this.#carried.values()].map((entry) => asking({ ...entry, waits: true })),
    ];
    const { awaited, notices, autoHolders = [] } = this.#desk;
    const lost = this.#lost;
    const empty =
      sessions.length === 0 && lost.length === 0 && awaited.length === 0 && Object.keys(notices).length === 0;
    const what = empty
      ? ''
      : JSON.stringify([
          this.#ended,
          this.#open,
          sessions.map(({ at: _at, ...rest }) => rest),
          awaited,
          notices,
          autoHolders,
          lost,
        ]);
    const file = interruptedFile(this.#stateDir);
    const stale = !empty && now - this.#writtenAt >= REFRESH_MS;
    // Gone under us (a second copy, a person tidying up): written again, as the old marker was.
    if (!force && !stale && what === this.#written && (empty || existsSync(file))) return;
    if (empty) rmSync(file, { force: true });
    else {
      const next: InterruptedFile = {
        version: 1,
        from: this.#version,
        at: now,
        ended: this.#ended,
        open: this.#open,
        sessions,
        awaited,
        notices,
        ...(autoHolders.length > 0 ? { autoHolders } : {}),
        ...(lost.length > 0 ? { lost } : {}),
      };
      writePrivateFile(file, `${JSON.stringify(next)}\n`, 'interrupted');
    }
    this.#written = what;
    this.#writtenAt = now;
  }
}

// ─── filled from outside, once ────────────────────────────────────────────────────────────────

/** A session as the seed knows it: whether it is here at all, and whether it moved to another device. */
export type KnownSession = 'here' | 'moved' | 'unknown';

export interface SeedOptions {
  readonly version?: string;
  /** Those ids ran in Auto: the window will ask about them. */
  readonly ranAuto?: readonly string[];
  readonly now?: number;
  /** Check everything and write nothing. */
  readonly dryRun?: boolean;
}

/**
 * Write the record for a copy too old to write its own: `ids` in the order they are to be continued, the
 * first one opened. Throws, writing nothing, on an id that is not a session here or when a record exists.
 */
export function seedInterrupted(
  stateDir: string,
  ids: readonly string[],
  known: (id: string) => KnownSession,
  options: SeedOptions = {},
): number {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new Error('name at least one session id');
  for (const id of [...unique, ...(options.ranAuto ?? [])]) {
    const what = known(id);
    if (what === 'unknown') throw new Error(`there is no session ${id} here`);
    if (what === 'moved') throw new Error(`session ${id} continues on another device`);
  }
  if (!existsSync(stateDir)) throw new Error(`there is no state directory ${stateDir}`);
  const file = interruptedFile(stateDir);
  if (existsSync(file)) throw new Error(`${file} exists: this Lotsman writes its own record`);
  if (options.dryRun) return unique.length;
  const now = options.now ?? Date.now();
  const auto = new Set(options.ranAuto ?? []);
  const record: InterruptedFile = {
    version: 1,
    from: options.version ?? 'seed',
    at: now,
    ended: 'restart',
    open: unique[0] ?? null,
    seeded: true,
    sessions: unique.map((id) => ({
      id,
      at: now,
      work: ['turn'],
      ...(auto.has(id) ? { ranAuto: true as const } : {}),
    })),
    ...NO_DESK_STATE,
  };
  writePrivateFile(file, `${JSON.stringify(record)}\n`, 'interrupted');
  return unique.length;
}
