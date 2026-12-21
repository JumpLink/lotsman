/**
 * A turn that has gone quiet: the agent works, and nothing has come from it for minutes.
 *
 * **Why.** A request to the model's API can hang without an error. The turn then shows "Working" for as
 * long as the person waits, and on the phone it waited an hour. Lotsman cannot tell a slow model from a
 * dead request, so it says what it sees, how long nothing came, and points at Stop.
 *
 * **What counts as silence.** Only a `thinking` turn: one waiting for the person is waiting on purpose.
 * Any line the agent sends starts the count again. A tool call that has started and not ended is not
 * silence either: a build or a test run says nothing for minutes, and the agent is right to wait.
 */

import type { TranscriptEntry } from '@lotsman/session';

import { _n, fmt } from './i18n.ts';
import type { TurnState } from './composer-state.ts';

/** How long a thinking turn may stay silent before the note says so. */
export const SILENCE_MS = 120_000;

/** Tool statuses that mean the call is still running (ACP `ToolCallStatus`). */
const RUNNING = new Set(['pending', 'in_progress']);

export class TurnSilence {
  readonly #now: () => number;
  #last: number;
  /** Tool calls that started and have not ended, by `toolCallId`. */
  readonly #running = new Set<string>();

  constructor(now: () => number = Date.now) {
    this.#now = now;
    this.#last = now();
  }

  /** A turn began, or a chat attached to one that runs: the count starts now. */
  turnStarted(): void {
    this.#last = this.#now();
    this.#running.clear();
  }

  /** Lines arrived from the turn. */
  heard(entries: readonly TranscriptEntry[]): void {
    if (entries.length === 0) return;
    this.#last = this.#now();
    for (const entry of entries) {
      const id = entry.toolCallId;
      const status = entry.tool?.status;
      if (entry.kind !== 'tool' || id === undefined || status === undefined) continue;
      if (RUNNING.has(status)) this.#running.add(id);
      else this.#running.delete(id);
    }
  }

  /** Whole minutes without a sign, once that counts as silence; otherwise `null`. */
  silentMinutes(state: TurnState): number | null {
    if (state !== 'thinking' || this.#running.size > 0) return null;
    const quiet = this.#now() - this.#last;
    return quiet < SILENCE_MS ? null : Math.floor(quiet / 60_000);
  }
}

/** The turn note for a silent turn: how long, and what the person can do. */
export function silenceNote(minutes: number): string {
  return fmt(
    _n(
      'No sign from the agent for {minutes} minute. If it hangs, press Stop.',
      'No sign from the agent for {minutes} minutes. If it hangs, press Stop.',
      minutes,
    ),
    { minutes },
  );
}
