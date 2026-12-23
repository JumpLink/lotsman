/**
 * What held the memory when it ran low, kept for later (ADR 0053): the last few times, each with one snapshot.
 *
 * The file has program names, numbers and session ids. No title, no path and no command line: a title is looked
 * up where it is shown.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  lookAtMemory,
  mainCause,
  memoryMarks,
  parseMemorySnapshot,
  STAGE,
  stageOf,
  type MemoryCause,
  type MemoryLookOptions,
  type MemoryReading,
  type MemorySnapshot,
  type MemoryWatchState,
  type Stage,
} from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

export interface MemoryIncident {
  readonly at: string;
  /** `null` while it lasts, and for one that Lotsman's end cut off. */
  readonly until: string | null;
  /** The worst stage it reached. */
  readonly stage: Stage;
  readonly idleEnded: number;
  /** `null` until there was room to look. */
  readonly snapshot: MemorySnapshot | null;
}

export const INCIDENTS_KEPT = 10;

export interface IncidentStore {
  /** Newest first. */
  read(): readonly MemoryIncident[];
  write(incidents: readonly MemoryIncident[]): void;
}

export function parseIncidents(value: unknown): readonly MemoryIncident[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, INCIDENTS_KEPT).flatMap((one: unknown) => {
    const { at, until, stage, idleEnded, snapshot } = (one ?? {}) as Record<string, unknown>;
    const known = Object.values(STAGE).find((each) => each === stage);
    if (typeof at !== 'string' || known === undefined) return [];
    return [
      {
        at,
        until: typeof until === 'string' ? until : null,
        stage: known,
        idleEnded: typeof idleEnded === 'number' ? idleEnded : 0,
        snapshot: parseMemorySnapshot(snapshot),
      },
    ];
  });
}

export function incidentStore(stateDir: string): IncidentStore {
  const file = join(stateDir, 'memory-incidents.json');
  return {
    read: () => {
      try {
        return parseIncidents(JSON.parse(readFileSync(file, 'utf8')));
      } catch {
        return [];
      }
    },
    write: (incidents) =>
      writePrivateFile(file, `${JSON.stringify(incidents.slice(0, INCIDENTS_KEPT))}\n`, 'memory'),
  };
}

export type MemoryLook = (options: MemoryLookOptions) => Promise<MemorySnapshot | null>;

/**
 * One look, as thorough as there is room for: everything while memory is at most tight, without the slow pass
 * when it is very tight, and none in an emergency, where every moment belongs to the stop.
 */
export function lookWithRoom(
  read: () => MemoryReading | null,
  sessions?: MemoryLookOptions['sessions'],
  look: MemoryLook = lookAtMemory,
): Promise<MemorySnapshot | null> {
  const stage = (): Stage => {
    const reading = read();
    return reading ? stageOf(reading, memoryMarks(reading.total)) : STAGE.emergency;
  };
  if (stage() === STAGE.emergency) return Promise.resolve(null);
  return look({ ...(sessions ? { sessions } : {}), shares: () => stage() < STAGE.veryTight });
}

export interface IncidentKeeperPorts {
  readonly store: IncidentStore;
  readonly look: () => Promise<MemorySnapshot | null>;
  readonly log: (line: string) => void;
  /** The cause is known now, which may change what a surface says. */
  readonly onCause?: () => void;
  readonly now?: () => number;
}

/** Follows the watchdog: a time of low memory begins, gets its one snapshot, and ends. */
export class IncidentKeeper {
  readonly #ports: IncidentKeeperPorts;
  #open: MemoryIncident | null = null;
  #looking = false;

  constructor(ports: IncidentKeeperPorts) {
    this.#ports = ports;
  }

  /** The main cause of the time that lasts now, or `null`. */
  get cause(): MemoryCause | null {
    const snapshot = this.#open?.snapshot;
    return snapshot ? mainCause(snapshot) : null;
  }

  follow(state: MemoryWatchState): void {
    const before = this.#open;
    if (state.stage === STAGE.fine && !before) return;
    const base = before ?? {
      at: this.#now(),
      until: null,
      stage: state.stage,
      idleEnded: 0,
      snapshot: null,
    };
    const next: MemoryIncident = {
      ...base,
      until: state.stage === STAGE.fine ? this.#now() : null,
      stage: Math.max(base.stage, state.stage) as Stage,
      idleEnded: Math.max(base.idleEnded, state.idleEnded),
    };
    this.#open = state.stage === STAGE.fine ? null : next;
    this.#keep(next);
    if (next.snapshot === null) void this.#look(next.at);
  }

  async #look(at: string): Promise<void> {
    if (this.#looking) return;
    this.#looking = true;
    try {
      const snapshot = await this.#ports.look();
      if (!snapshot) return;
      // It may have ended meanwhile: then it is only in the file.
      const found = this.#ports.store.read().find((one) => one.at === at);
      const current = this.#open?.at === at ? this.#open : found;
      if (!current) return;
      const next = { ...current, snapshot };
      if (this.#open?.at === at) this.#open = next;
      this.#keep(next);
      this.#ports.onCause?.();
    } catch (error) {
      this.#ports.log(`memory: the cause could not be read: ${String(error)}`);
    } finally {
      this.#looking = false;
    }
  }

  /** A full disk loses the note, never the watchdog. */
  #keep(incident: MemoryIncident): void {
    try {
      const others = this.#ports.store.read().filter((one) => one.at !== incident.at);
      this.#ports.store.write([incident, ...others]);
    } catch (error) {
      this.#ports.log(`memory: not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  #now(): string {
    return new Date(this.#ports.now?.() ?? Date.now()).toISOString();
  }
}

/** What the page and the agents' tool show. */
export interface MemoryReport {
  /** `null` in an emergency, or where `/proc` does not say. */
  readonly now: MemorySnapshot | null;
  /** Newest first. */
  readonly incidents: readonly MemoryIncident[];
}

/**
 * The report for an agent: which session is which, and whether it works, is left out. What an agent may know of
 * other sessions is decided by its token (ADR 0023), and this answer is the same for every chat.
 */
export function reportForAgents({ now, incidents }: MemoryReport): MemoryReport {
  const anonymous = (snapshot: MemorySnapshot | null): MemorySnapshot | null =>
    snapshot && {
      ...snapshot,
      sessions: snapshot.sessions.map((one) => ({ ...one, session: null, idle: false })),
    };
  return {
    now: anonymous(now),
    incidents: incidents.map((one) => ({ ...one, snapshot: anonymous(one.snapshot) })),
  };
}

export function parseMemoryReport(value: unknown): MemoryReport {
  const { now, incidents } = (value ?? {}) as Record<string, unknown>;
  return { now: parseMemorySnapshot(now), incidents: parseIncidents(incidents) };
}
