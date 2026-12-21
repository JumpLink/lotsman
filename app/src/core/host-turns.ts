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

/**
 * How long a turn whose agent died stays on record. systemd stops the whole control group, so the agents
 * get SIGTERM with the host and may be gone first; an agent that dies while the host lives on is not
 * continued by a restart hours later.
 */
export const AGENT_GONE_GRACE_MS = 5000;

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
      readonly attachment: { readonly status: string };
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
        snapshot.attachment.status === 'gone' ? (snapshot.sessionId ?? []) : [],
      ),
    );
    for (const id of this.#entries.keys()) {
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

  /**
   * The turn about to start in `id` is a continuation: cut off again, it is not continued a second time.
   * On disk before the turn starts, so one that takes the host down with it is not repeated either.
   */
  continuing(id: string, now: number = Date.now()): void {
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
