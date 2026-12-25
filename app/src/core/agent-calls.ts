/**
 * The limits on agents talking to agents (ADR 0035 §5), kept apart from the desk so they read and
 * test on their own. Keys are the desk's holder keys: a session id, or the main session's key.
 *
 * **The chain belongs to a turn, not to the agent.** A target's chain is the senders that led to the
 * turn it is running; it is forgotten once the target is seen not running, so a turn the person
 * causes later starts at hop 1 again. A turn the person starts while an agent's chain is still
 * recorded counts as part of it: stricter, never looser.
 */

/**
 * `settings.json` `agentCalls`, with the person's defaults (ADR 0035, decided 2026-12-15; open by
 * default since 2026-12-19: every agent may talk to every agent, within the loop limits).
 */
export interface AgentCallLimits {
  /** Sessions outside an agent's own subtree are reachable (one switch for all sessions). */
  readonly open: boolean;
  readonly maxHops: number;
  readonly maxSendsPerMinute: number;
}

export const DEFAULT_AGENT_CALLS: AgentCallLimits = {
  open: true,
  maxHops: 3,
  maxSendsPerMinute: 6,
};

const MINUTE_MS = 60_000;

/** Whether agents reach sessions outside their own subtree: the person's setting, else the default. */
export function agentCallsOpen(setting: Partial<AgentCallLimits> | undefined): boolean {
  return setting?.open ?? DEFAULT_AGENT_CALLS.open;
}

/** The sender line lives in `@lotsman/core`, where a transcript reads it back. */
export { originLine } from '@lotsman/core';

/**
 * This machine's reach rule for an agent on a paired device (ADR 0035 §3), checked after its device's
 * rights: with agent calls open, any session stored here; otherwise only one that remote session started
 * here (its record names it as parent on that device). Both read on every call.
 */
export function remoteAgentReach(
  open: () => boolean,
  head: (id: string) => { readonly parent?: string; readonly parentDevice?: string } | undefined,
  /** Its working folder was put away: only whoever started it brings that back (ADR 0060, point 22). */
  isAway: (id: string) => boolean = () => false,
): (target: string, from: { readonly device: string; readonly session: string }) => boolean {
  return (target, from) => {
    const record = head(target);
    if (!record) return false;
    if (open() && !isAway(target)) return true;
    return record.parent === from.session && record.parentDevice === from.device;
  };
}

export class AgentCallBook {
  readonly #limits: () => AgentCallLimits;
  readonly #now: () => number;
  /** Target key → the senders behind its current turn, oldest first. */
  readonly #chains = new Map<string, readonly string[]>();
  /** Sender key → when it sent, within the last minute. */
  readonly #sends = new Map<string, number[]>();

  constructor(limits: () => AgentCallLimits, now: () => number = Date.now) {
    this.#limits = limits;
    this.#now = now;
  }

  get limits(): AgentCallLimits {
    return this.#limits();
  }

  /** Why `from` may not send to `to` now, as a sentence; `null` when it may. */
  check(from: string, to: string): string | null {
    const limits = this.#limits();
    const chain = this.#chains.get(from) ?? [];
    if (to === from || chain.includes(to))
      return `Refused: session ${to} is already part of this exchange; agents may not prompt each other in a circle.`;
    if (chain.length + 1 > limits.maxHops)
      return `Refused: agent messages may only go ${limits.maxHops} hops from a person's message.`;
    if (this.#recent(from).length >= limits.maxSendsPerMinute)
      return `Refused: a session may send at most ${limits.maxSendsPerMinute} agent messages a minute; wait a moment.`;
    return null;
  }

  /** `from`'s message reached `to`: it went out, waits behind a turn, or cancels one. */
  sent(from: string, to: string, _how: 'sent' | 'queued' | 'steering' | 'interrupting'): void {
    this.#sends.set(from, [...this.#recent(from), this.#now()]);
    this.#chains.set(to, [...(this.#chains.get(from) ?? []), from]);
  }

  /** Whether `from` sent the message behind `to`'s current turn (ADR 0035 decision 5: it may cancel it). */
  caused(from: string, to: string): boolean {
    return this.#chains.get(to)?.at(-1) === from;
  }

  /** `key` was seen not running: its chain is over. */
  idle(key: string): void {
    this.#chains.delete(key);
  }

  /** A session's key changed (start over, ADR 0029): what it carried moves along. */
  moved(from: string, to: string): void {
    for (const map of [this.#chains, this.#sends] as Map<string, unknown>[]) {
      const value = map.get(from);
      if (value === undefined) continue;
      map.delete(from);
      map.set(to, value);
    }
  }

  #recent(key: string): number[] {
    const since = this.#now() - MINUTE_MS;
    return (this.#sends.get(key) ?? []).filter((at) => at > since);
  }
}
