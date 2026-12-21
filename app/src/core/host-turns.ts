/**
 * The turns `lotsman listen` runs, so that a restart of it does not leave them cut off: which sessions
 * are mid-turn is written down, and the next start prompts each to go on. The window's `TurnMarker` for a
 * host with many sessions. **A scope, not a grant**: it names what to reopen, and `resume` checks again.
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentSessionOptions, BoundSession, HostSessionSpec, SessionService } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';
import { INTERRUPTED_MAX_AGE_MS } from './self-control.ts';

interface Entry {
  readonly at: number;
  readonly continued?: boolean;
}

export function journalFile(stateDir: string): string {
  return join(stateDir, 'hosted-turns.json');
}

export class TurnJournal {
  readonly #stateDir: string;
  readonly #running = new Map<string, Entry>();
  readonly #continuations = new Set<string>();
  #written = '';
  #frozen = false;

  constructor(stateDir: string) {
    this.#stateDir = stateDir;
  }

  /** The sessions mid-turn now. Writes only when that set changes. */
  sync(ids: readonly string[], now: number = Date.now()): void {
    if (this.#frozen) return;
    for (const id of this.#running.keys())
      if (!ids.includes(id)) {
        this.#running.delete(id);
        this.#continuations.delete(id);
      }
    for (const id of ids)
      if (!this.#running.has(id))
        this.#running.set(id, { at: now, ...(this.#continuations.has(id) ? { continued: true } : {}) });
    const next = JSON.stringify(Object.fromEntries(this.#running));
    if (next === this.#written) return;
    if (this.#running.size === 0) rmSync(journalFile(this.#stateDir), { force: true });
    else writePrivateFile(journalFile(this.#stateDir), `${next}\n`, 'turns');
    this.#written = next;
  }

  /** The next turn of `id` is a continuation: cut off again, it is not continued a second time. */
  continuing(id: string): void {
    this.#continuations.add(id);
  }

  /** The host is stopping: what is on disk now is what the next start continues. */
  freeze(): void {
    this.#frozen = true;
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

export interface ContinuePorts {
  readonly service: SessionService;
  readonly journal: TurnJournal;
  readonly optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  readonly resume: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  readonly text: string;
  readonly log: (line: string) => void;
}

/**
 * Prompt each session to go on. The host keeps no viewer on it, so a card it raises is published like any
 * unwatched one, and a window that opens the session joins the running turn.
 */
export function continueTurns(ids: readonly string[], ports: ContinuePorts): void {
  for (const id of ids) {
    try {
      const stored = ports.resume(id);
      if (!stored || ports.service.find(id)) continue;
      ports.journal.continuing(id);
      const { view } = ports.service.host({
        ...ports.optionsFor(stored.spec),
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      view.bind(stored.session);
      void view
        .prompt(ports.text)
        .catch((error: unknown) =>
          ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`),
        );
      view.detach();
      ports.log(`${id}: continued`);
    } catch (error) {
      ports.log(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
