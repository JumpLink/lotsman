/**
 * Which chats lost their agent in the middle of work, for a while after it happened (ADR 0045).
 *
 * A reboot or a logout ends the agents and the window, and the agents may be gone seconds earlier. Taken at
 * face value each of them has stopped working: its chat would be retired, and the session that started it
 * told that it finished and woken to go on. All of it wrong, and gone from the record the next start reads.
 */

import { AGENT_GONE_GRACE_MS } from './interrupted.ts';

export interface WorkFacts {
  /** A turn or background work runs. */
  readonly working: boolean;
  /** The agent process is gone. */
  readonly gone: boolean;
}

export class DiedAtWork<T extends object> {
  readonly #working = new WeakSet<T>();
  readonly #since = new WeakMap<T, number>();

  /** Look at `chat`; `true` when its agent was found dead at work just now, so look again after the grace. */
  observe(chat: T, { working, gone }: WorkFacts, now: number = Date.now()): boolean {
    if (!gone) {
      this.#since.delete(chat);
      if (working) this.#working.add(chat);
      else this.#working.delete(chat);
      return false;
    }
    if (!this.#working.delete(chat)) return false;
    this.#since.set(chat, now);
    return true;
  }

  /** Too early to say that `chat` has ended. */
  has(chat: T, now: number = Date.now()): boolean {
    const since = this.#since.get(chat);
    return since !== undefined && now - since < AGENT_GONE_GRACE_MS;
  }
}
