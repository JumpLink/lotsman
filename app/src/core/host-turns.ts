/**
 * The turns `lotsman listen` runs, so that a restart of it does not leave them cut off: which sessions
 * are mid-turn is written down, and the next start prompts each to go on. The window's
 * counterpart is `InterruptedJournal`. **A scope, not a grant**: it names what to reopen, and `resume` checks again.
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentSessionOptions, BoundSession, HostSessionSpec, SessionService } from '@lotsman/core';

import { ContinuationQueue } from './continuation-queue.ts';
import { writePrivateFile } from './private-file.ts';
import { AGENT_GONE_GRACE_MS, agentDied, INTERRUPTED_MAX_AGE_MS } from './interrupted.ts';

interface Entry {
  readonly at: number;
  readonly continued?: true;
}

/** What the journal reads of a hosted session: `HostedSession` satisfies it. */
export interface TurnSource {
  readonly controller: {
    /** The running turn's session, or `null`. */
    readonly turnSessionId: string | null;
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
  #written = '';
  #frozen = false;

  constructor(stateDir: string) {
    this.#stateDir = stateDir;
  }

  /** Record the turns running now. Writes only when that set changes. */
  sync(sessions: readonly TurnSource[], now: number = Date.now()): void {
    if (this.#frozen) return;
    const running = new Set(sessions.flatMap(({ controller }) => controller.turnSessionId ?? []));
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
    for (const id of running) if (!this.#entries.has(id)) this.#entries.set(id, { at: now });
    this.#write();
  }

  /** These wait to be continued: on record until then, so a host that dies meanwhile loses none. */
  hold(ids: readonly string[], now: number = Date.now()): void {
    for (const id of ids) {
      this.#waiting.add(id);
      this.#entries.set(id, { at: now });
    }
    this.#write();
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
    this.#waiting.delete(id);
    this.#entries.set(id, { at: now, continued: true });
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

/** The sessions to continue, taken: the file is gone afterwards. */
export function takeInterrupted(stateDir: string, now: number = Date.now()): string[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(journalFile(stateDir), 'utf8'));
  } catch {
    return [];
  } finally {
    rmSync(journalFile(stateDir), { force: true });
  }
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value as Record<string, Partial<Entry> | null>)
    .filter(([, entry]) => typeof entry?.at === 'number' && !entry.continued)
    .filter(([, entry]) => now - entry!.at! <= INTERRUPTED_MAX_AGE_MS)
    .map(([id]) => id);
}

/**
 * Take the turns of `ids` out of the journal for a window that hosts now, because no `listen` does. What is
 * not there (any more) is not the window's to continue: it ended, or `listen` went on with it.
 */
export function claimTurns(stateDir: string, ids: readonly string[], now: number = Date.now()): string[] {
  const left = takeInterrupted(stateDir, now);
  return ids.filter((id) => left.includes(id));
}

export interface ContinuePorts {
  readonly service: SessionService;
  readonly journal: TurnJournal;
  readonly optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  readonly resume: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  readonly text: (id: string) => string;
  readonly log: (line: string) => void;
  /** Memory for one more agent. */
  readonly room: () => boolean;
}

/** How long a start may hold its place in the line. */
const START_WAIT_MS = 60_000;
const START_LOOK_MS = 200;

/**
 * Prompt each session to go on, a few at a time (`ContinuationQueue`). The host keeps no viewer on it, so a
 * card it raises is published like any unwatched one, and a window that opens the session joins the
 * running turn. The mode is the default one, Manual: nothing here can ask about Auto.
 */
export function continueTurns(ids: readonly string[], ports: ContinuePorts): ContinuationQueue {
  ports.journal.hold(ids);
  const queue = new ContinuationQueue({
    room: ports.room,
    start: (id) => continueTurn(id, ports),
    onFailed: (id, error) => {
      ports.journal.drop(id);
      ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    },
  });
  queue.add(ids);
  return queue;
}

async function continueTurn(id: string, ports: ContinuePorts): Promise<void> {
  const stored = ports.resume(id);
  // Gone, or a window opened it meanwhile and the person goes on there.
  if (!stored || ports.service.find(id)) {
    ports.journal.drop(id);
    return;
  }
  ports.journal.continuing(id);
  const { hosted, view } = ports.service.host({
    ...ports.optionsFor(stored.spec),
    events: { onSnapshot: () => undefined, onEntries: () => undefined },
  });
  view.bind(stored.session);
  let over = false;
  void view
    .prompt(ports.text(id))
    .catch((error: unknown) => ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`))
    .finally(() => (over = true));
  view.detach();
  ports.log(`${id}: continued`);
  const until = Date.now() + START_WAIT_MS;
  while (!over && Date.now() < until && hosted.controller.snapshot.attachment.status !== 'attached')
    await new Promise<void>((done) => setTimeout(done, START_LOOK_MS));
}
