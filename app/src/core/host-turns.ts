/**
 * The turns `lotsman listen` runs, so that a restart of it does not leave them cut off: which sessions
 * are mid-turn, or wait for background work of their agent, is written down, and the next start sees that each goes on. **A window that starts as well
 * takes them over** (`LeftTurns`): it can ask about Auto, show them and stop them, and `listen` cannot. Only
 * without one does `listen` prompt them itself. The window's counterpart is `InterruptedJournal`.
 *
 * **A scope, not a grant**: an entry names what to reopen, and `resume` checks again. `ranAuto` is an
 * observation, as in `interrupted.json`: it makes a window ask, unless the person chose Auto after every
 * restart (`autoAfterRestart` in `settings.json`).
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  parseLeftTurns,
  type AgentSessionOptions,
  type BoundSession,
  type HostSessionSpec,
  type LeftTurn,
  type SessionService,
  type TurnOffer,
} from '@lotsman/core';

import { ContinuationQueue } from './continuation-queue.ts';
import { writePrivateFile } from './private-file.ts';
import { AGENT_GONE_GRACE_MS, agentDied, INTERRUPTED_MAX_AGE_MS } from './interrupted.ts';

type Entry = Omit<LeftTurn, 'id'>;

/** What the journal reads of a hosted session: `HostedSession` satisfies it. */
export interface TurnSource {
  readonly controller: {
    /** The running turn's session, or `null`. */
    readonly turnSessionId: string | null;
    /** Its agent's background work, which wakes it when it ends. Dead with the host, it never would. */
    readonly tasksRunning?: boolean;
    readonly permissionMode?: string;
    readonly waitingQuestion?: string | null;
    readonly snapshot: {
      readonly sessionId: string | null;
      readonly attachment: { readonly status: string; readonly forMemory?: true };
    };
  };
}

export function journalFile(stateDir: string): string {
  return join(stateDir, 'hosted-turns.json');
}

export class TurnJournal {
  readonly #stateDir: string;
  readonly #entries = new Map<string, Entry>();
  /** When the agent of a recorded turn was first seen gone. */
  readonly #goneAt = new Map<string, number>();
  /** Turns an earlier host left that still wait for their place: kept until they are continued or given up. */
  readonly #waiting = new Set<string>();
  /** Taken over by a window: their next turn is a continuation. */
  readonly #handedOver = new Set<string>();
  #written = '';
  #frozen = false;

  constructor(stateDir: string) {
    this.#stateDir = stateDir;
  }

  /** Record what runs now. Writes only when that changes. */
  sync(sessions: readonly TurnSource[], now: number = Date.now()): void {
    if (this.#frozen) return;
    const running = new Map(
      sessions.flatMap(({ controller }) => {
        const { turnSessionId, tasksRunning, permissionMode, waitingQuestion } = controller;
        const id = turnSessionId ?? (tasksRunning ? controller.snapshot.sessionId : null);
        if (id === null) return [];
        const tasksOnly = turnSessionId === null;
        return [[id, { auto: permissionMode === 'auto', asked: waitingQuestion, tasksOnly }] as const];
      }),
    );
    const gone = new Set(
      sessions.flatMap(({ controller: { snapshot } }) =>
        agentDied(snapshot.attachment) ? (snapshot.sessionId ?? []) : [],
      ),
    );
    for (const id of this.#entries.keys()) {
      if (this.#waiting.has(id)) continue;
      if (running.has(id)) this.#goneAt.delete(id);
      else if (gone.has(id) && now - (this.#goneAt.get(id) ?? now) < AGENT_GONE_GRACE_MS)
        this.#goneAt.set(id, this.#goneAt.get(id) ?? now);
      else {
        this.#entries.delete(id);
        this.#goneAt.delete(id);
      }
    }
    for (const [id, { auto, asked, tasksOnly }] of running) {
      // Someone was faster than the line: that is a turn like any other.
      const before = this.#waiting.delete(id) ? undefined : this.#entries.get(id);
      this.#entries.set(id, {
        at: before?.at ?? now,
        ...(before?.continued || this.#handedOver.delete(id) ? { continued: true as const } : {}),
        ...(auto ? { ranAuto: true as const } : {}),
        ...(tasksOnly ? { tasksOnly: true as const } : {}),
        ...(asked ? { asked } : {}),
      });
    }
    this.#write();
  }

  /** These wait to be continued: on record until then, so a host that dies meanwhile loses none. */
  hold(turns: readonly LeftTurn[]): void {
    for (const { id, ...entry } of turns) {
      this.#waiting.add(id);
      this.#entries.set(id, entry);
    }
    this.#write();
  }

  /** A window goes on with `id`, and has it on its own record by now. */
  handOver(id: string): void {
    this.#handedOver.add(id);
    this.drop(id);
  }

  /** `id` is not continued after all. */
  drop(id: string): void {
    this.#waiting.delete(id);
    this.#entries.delete(id);
    this.#write();
  }

  /**
   * The turn about to start in `id` is a continuation: cut off again, it is not continued a second time.
   * On disk before the turn starts, so one that takes the host down with it is not repeated either.
   */
  continuing(id: string, now: number = Date.now()): void {
    const ranAuto = this.#entries.get(id)?.ranAuto;
    this.#waiting.delete(id);
    this.#entries.set(id, { at: now, ...(ranAuto ? { ranAuto } : {}), continued: true });
    this.#write();
  }

  /** The host is stopping: what is on disk now is what the next start continues. */
  freeze(): void {
    this.#frozen = true;
  }

  #write(): void {
    const next = JSON.stringify(Object.fromEntries(this.#entries));
    if (next === this.#written) return;
    if (this.#entries.size === 0) rmSync(journalFile(this.#stateDir), { force: true });
    else writePrivateFile(journalFile(this.#stateDir), `${next}\n`, 'turns');
    this.#written = next;
  }
}

/**
 * What the last host left, taken: the file is gone afterwards. With those that were a continuation already
 * (`continued`), which nobody may continue unasked once more.
 */
export function takeTurns(stateDir: string, now: number = Date.now()): LeftTurn[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(journalFile(stateDir), 'utf8'));
  } catch {
    return [];
  } finally {
    rmSync(journalFile(stateDir), { force: true });
  }
  if (typeof value !== 'object' || value === null) return [];
  return parseLeftTurns(
    Object.entries(value).map(([id, entry]) => ({ ...(entry as object | null), id })),
  ).filter(({ at }) => now - at <= INTERRUPTED_MAX_AGE_MS);
}

export interface ContinuePorts {
  readonly service: SessionService;
  readonly journal: TurnJournal;
  readonly optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  readonly resume: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  readonly text: (id: string) => string;
  readonly log: (line: string) => void;
  /** The session's folder is not there: no agent starts, and the turn waits for a window, which can say so. */
  readonly folderGone?: (id: string) => boolean;
  /** Memory for one more agent. */
  readonly room: () => boolean;
  /** Whether `listen` may go on with them when no window comes. */
  readonly alone: boolean;
  /** The person's choice that what ran in Auto goes on in it. Absent: everything goes on in Manual. */
  readonly autoAfterRestart?: () => boolean;
}

/** How long a start may hold its place in the line. */
const START_WAIT_MS = 60_000;
const START_LOOK_MS = 200;

/** How long a window that starts together with `listen` may take to ask for the turns. */
export const WINDOW_WAIT_MS = 30_000;

/**
 * The turns the last `listen` left. A window that asks gets them (`offer`) and says when they are on its
 * own record (`taken`); one that goes away before that gives them back. After `WINDOW_WAIT_MS` without a
 * window, `listen` prompts them itself, a few at a time (`ContinuationQueue`): with no viewer, so a card is
 * published like any unwatched one, and a window that opens such a session joins the running turn. The mode
 * is Manual, because nothing here can ask about Auto, or Auto for those that ran in it when the person chose
 * that for every restart. What still waits then is a window's to take.
 *
 * With `alone: false` (the default profile, ADR 0014) `listen` never goes on by itself; they wait for a window.
 */
export class LeftTurns implements TurnOffer {
  readonly #ports: ContinuePorts;
  readonly #turns: Map<string, LeftTurn>;
  readonly #queue: ContinuationQueue;
  /** With a window that has not said yet that it has them. */
  #offered: string[] = [];
  #waited = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(turns: readonly LeftTurn[], ports: ContinuePorts) {
    this.#ports = ports;
    this.#turns = new Map(turns.map((turn) => [turn.id, turn]));
    this.#queue = new ContinuationQueue({
      room: ports.room,
      start: async (id) => {
        if (ports.folderGone?.(id)) {
          ports.log(`${id}: its folder is gone; it waits for a window`);
          return;
        }
        const ranAuto = this.#turns.get(id)?.ranAuto === true;
        this.#turns.delete(id);
        await continueTurn(id, ranAuto, ports);
      },
      onFailed: (id, error) => {
        ports.journal.drop(id);
        ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      },
    });
  }

  /** This process hosts: keep them on record and give a window its time. */
  begin(waitMs: number = WINDOW_WAIT_MS): void {
    this.#ports.journal.hold([...this.#turns.values()]);
    if (this.#turns.size === 0 || !this.#ports.alone) return;
    this.#timer = setTimeout(() => {
      this.#waited = true;
      this.#go();
    }, waitMs);
  }

  /** Starts not begun yet, those a window was offered included. */
  get left(): number {
    return this.#turns.size;
  }

  offer(): readonly LeftTurn[] {
    if (this.#offered.length > 0) return [];
    this.#queue.stop();
    for (const id of this.#turns.keys())
      if (this.#ports.service.find(id)?.controller.turnRunning) this.#turns.delete(id);
    this.#offered = [...this.#turns.keys()];
    return [...this.#turns.values()];
  }

  taken(): void {
    for (const id of this.#offered) {
      this.#turns.delete(id);
      this.#ports.journal.handOver(id);
    }
    if (this.#offered.length > 0) this.#ports.log(`${this.#offered.length} left to the window`);
    this.#offered = [];
  }

  /** Deleted sessions (ADR 0055): nobody goes on with them. */
  forget(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.#turns.delete(id);
      this.#queue.release(id);
    }
    this.#offered = this.#offered.filter((id) => !ids.has(id));
  }

  back(): void {
    this.#offered = [];
    this.#go();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#queue.stop();
    this.#waited = false;
  }

  #go(): void {
    if (!this.#waited || this.#offered.length > 0) return;
    this.#queue.add([...this.#turns.values()].flatMap(({ id, continued }) => (continued ? [] : [id])));
  }
}

async function continueTurn(id: string, ranAuto: boolean, ports: ContinuePorts): Promise<void> {
  const stored = ports.resume(id);
  const open = ports.service.find(id);
  // Gone, or somebody went on there meanwhile.
  if (!stored || open?.controller.turnRunning) {
    ports.journal.drop(id);
    return;
  }
  ports.journal.continuing(id);
  const events = { onSnapshot: () => undefined, onEntries: () => undefined };
  // Opened in a chat and not spoken to: it goes on right there, and not in the mode that chat came with.
  const { hosted, view } = open
    ? { hosted: open, view: open.attach(events) }
    : ports.service.host({ ...ports.optionsFor(stored.spec), events });
  if (!open) view.bind(stored.session);
  const auto = ranAuto && !stored.session.supervised && ports.autoAfterRestart?.() === true;
  view.setSessionMode(auto ? 'auto' : 'manual');
  let over = false;
  void view
    .prompt(ports.text(id))
    .catch((error: unknown) => ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`))
    .finally(() => (over = true));
  view.detach();
  ports.log(`${id}: continued in ${auto ? 'Auto' : 'Manual'}`);
  const until = Date.now() + START_WAIT_MS;
  while (!over && Date.now() < until && hosted.controller.snapshot.attachment.status !== 'attached')
    await new Promise<void>((done) => setTimeout(done, START_LOOK_MS));
}
