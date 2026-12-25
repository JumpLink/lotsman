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
  type PublishedQuestion,
  type SessionService,
  type TurnOffer,
} from '@lotsman/core';

import { ContinuationQueue } from './continuation-queue.ts';
import { blamed, countDeath, deathsAfter, oneByOne, withoutTrial } from './death-count.ts';
import { writePrivateFile } from './private-file.ts';
import { AGENT_GONE_GRACE_MS, agentDied, INTERRUPTED_MAX_AGE_MS } from './interrupted.ts';

/** `at` is when its turn began or was continued. */
type Entry = Omit<LeftTurn, 'id'> & {
  /** It waits for its place and does not work: a death now says nothing about it. */
  readonly waits?: true;
  /** The host was stopped while it worked, which says nothing about it either. */
  readonly stopped?: true;
};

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
  /** Of those, the ones somebody else went on with meanwhile. */
  readonly #overtaken = new Set<string>();
  /** Taken over by a window, with their deaths so far: their next turn is a continuation. */
  readonly #handedOver = new Map<string, number>();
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
      const overtaken = this.#waiting.delete(id);
      if (overtaken) this.#overtaken.add(id);
      const held = this.#entries.get(id);
      const before = overtaken ? undefined : held;
      // The count of one the host kept dying with goes on, whoever woke it.
      const handed = this.#handedOver.get(id) ?? (overtaken && held?.blamed ? held.deaths : undefined);
      this.#handedOver.delete(id);
      const at = before?.at ?? now;
      const evidence =
        handed !== undefined
          ? deathsAfter(handed, 0)
          : before?.trial || before?.deaths
            ? deathsAfter(before.deaths ?? 0, now - at)
            : {};
      this.#entries.set(id, {
        at,
        ...evidence,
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
      this.#entries.set(id, { ...entry, waits: true });
    }
    this.#write();
  }

  /** Whether `id` waited here and has worked since, for a message of the person: nothing is left to go on with. */
  overtaken(id: string): boolean {
    return this.#overtaken.has(id);
  }

  /** A window goes on with `id`, and has it on its own record by now. */
  handOver(id: string): void {
    this.#handedOver.set(id, this.#entries.get(id)?.deaths ?? 0);
    this.drop(id);
  }

  /** `id` is not continued after all. */
  drop(id: string): void {
    this.#waiting.delete(id);
    this.#entries.delete(id);
    this.#write();
  }

  /**
   * The turn about to start in `id` is a continuation, so it is on trial (`death-count.ts`). On disk before the
   * turn starts, so one that takes the host down with it at once is counted too.
   */
  continuing(id: string, now: number = Date.now()): void {
    const { ranAuto, deaths = 0 } = this.#entries.get(id) ?? {};
    this.#waiting.delete(id);
    this.#entries.set(id, { at: now, ...(ranAuto ? { ranAuto } : {}), ...deathsAfter(deaths, 0) });
    this.#write();
  }

  /**
   * The host is stopping: what is on disk now is what the next start continues. It is stopped by somebody, not
   * by a turn, and says so: without that it is a death.
   */
  freeze(): void {
    if (this.#frozen) return;
    this.#frozen = true;
    for (const [id, entry] of this.#entries)
      if (!this.#waiting.has(id)) this.#entries.set(id, { ...entry, stopped: true });
    this.#write();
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
 * What the last host left, taken: the file is gone afterwards. If the host died, that is counted here, once, and
 * whoever is to blame is marked for good. With those nobody goes on with unasked, so that a window can say so.
 */
export function takeTurns(stateDir: string): LeftTurn[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(journalFile(stateDir), 'utf8'));
  } catch {
    return [];
  } finally {
    rmSync(journalFile(stateDir), { force: true });
  }
  if (typeof value !== 'object' || value === null) return [];
  const turns = Object.entries(value).flatMap(([id, entry]) => {
    const { waits, stopped } = (entry ?? {}) as Partial<Entry>;
    return parseLeftTurns([{ ...(entry as object | null), id }]).map((turn): LeftTurn => {
      if (waits !== true && stopped !== true) return countDeath({ ...turn, died: true });
      // It was not at work, or nobody died: no part of what is judged now.
      const { died: _died, ...rest } = withoutTrial(turn);
      return rest;
    });
  });
  const guilty = blamed(turns);
  return turns.map((turn) => (guilty.has(turn.id) ? { ...turn, blamed: true } : turn));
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
  /**
   * Not alone: ask the person's devices about these once no window came (ADR 0058). `null` while there is
   * nobody to ask; it is tried again. The question names exactly these.
   */
  readonly ask?: (turns: readonly LeftTurn[]) => PublishedQuestion | null;
  /**
   * No window came: this many go on with nobody's help neither here nor by a question on a device. Said once, or
   * nobody would hear of them until a window opens.
   */
  readonly tell?: (count: number) => void;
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
 * With `alone: false` (the default profile, ADR 0014) `listen` never goes on by itself. They wait for a window,
 * and without one the person's devices are asked **once for all of them** (ADR 0058): a yes goes on with
 * those it named that still wait, a no leaves them for good, and no answer is a no that a window may still
 * take. Nothing of the answer is stored.
 */
export class LeftTurns implements TurnOffer {
  readonly #ports: ContinuePorts;
  readonly #turns: Map<string, LeftTurn>;
  readonly #queue: ContinuationQueue;
  #told = false;
  /** With a window that has not said yet that it has them. */
  #offered: string[] = [];
  #waited = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** The open question, with the sessions it names. */
  #question: { readonly ids: readonly string[]; readonly close: () => void } | null = null;
  #asked = false;

  constructor(turns: readonly LeftTurn[], ports: ContinuePorts) {
    this.#ports = ports;
    this.#turns = new Map(turns.map((turn) => [turn.id, turn]));
    const suspects = oneByOne(turns);
    this.#queue = new ContinuationQueue({
      room: ports.room,
      alone: (id) => suspects.has(id),
      running: (id) => ports.service.find(id)?.controller.turnRunning === true,
      start: async (id) => {
        if (this.#overtaken(id)) return;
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
    if (this.#turns.size === 0) return;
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
    // The window asks, or goes on: no second answer to the same thing.
    this.#closeQuestion();
    this.#asked = false;
    for (const id of this.#turns.keys())
      if (!this.#overtaken(id) && this.#ports.service.find(id)?.controller.turnRunning)
        this.#turns.delete(id);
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
    this.#closeQuestion();
    this.#queue.stop();
    this.#waited = false;
  }

  #go(): void {
    if (!this.#waited || this.#offered.length > 0) return;
    if (this.#ports.alone) this.#queue.add(this.#open().map(({ id }) => id));
    else this.look();
    this.#tell();
  }

  /** A window that opens shows them. Until then a line on the desktop has to do. */
  #tell(): void {
    if (this.#told) return;
    const helped = this.#ports.alone || this.#question ? new Set(this.#open().map(({ id }) => id)) : null;
    const count = [...this.#turns.keys()].filter((id) => !helped?.has(id)).length;
    if (count === 0) return;
    this.#told = true;
    this.#ports.tell?.(count);
  }

  /** Called every second: ask when somebody can be asked, and close a question nothing is left of. */
  look(): void {
    if (this.#ports.alone || !this.#waited || this.#offered.length > 0) return;
    if (this.#question) {
      if (!this.#question.ids.some((id) => this.#turns.has(id) && !this.#overtaken(id)))
        this.#closeQuestion();
      return;
    }
    if (this.#asked) return;
    const turns = this.#open();
    if (turns.length === 0) return;
    const published = this.#ports.ask?.(turns) ?? null;
    if (!published) return;
    this.#asked = true;
    const ids = turns.map(({ id }) => id);
    const unwatch = published.watch((answer) => {
      this.#question = null;
      this.#answered(ids, answer);
    });
    this.#question = {
      ids,
      close: () => {
        unwatch();
        published.settle('cancelled');
      },
    };
    this.#ports.log(`${ids.length} cut off; the paired devices are asked (${published.id})`);
  }

  #answered(ids: readonly string[], answer: 'yes' | 'no'): void {
    this.#ports.log(`${ids.length} cut off; the answer is ${answer}`);
    const still = new Set(this.#open().map(({ id }) => id));
    const named = ids.filter((id) => still.has(id));
    if (answer === 'yes') return this.#queue.add(named);
    for (const id of named) {
      this.#turns.delete(id);
      this.#ports.journal.drop(id);
    }
  }

  #closeQuestion(): void {
    this.#question?.close();
    this.#question = null;
  }

  /** Those that may go on: not one that is to blame, not after a day, and not once somebody else did. */
  #open(now: number = Date.now()): LeftTurn[] {
    return [...this.#turns.values()].filter(
      ({ id, at, blamed: guilty }) => !guilty && now - at <= INTERRUPTED_MAX_AGE_MS && !this.#overtaken(id),
    );
  }

  #overtaken(id: string): boolean {
    if (!this.#ports.journal.overtaken(id)) return false;
    this.#turns.delete(id);
    return true;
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
