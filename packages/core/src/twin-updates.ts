/**
 * One stream out of two that carry the same updates (ADR 0051).
 *
 * While a prompt of this client is open in a subagent, its agent may send each of its updates on both of its
 * channels, on either of them, or on only one, and which it is depends on what else runs (measured, OpenCode
 * 2.6.1). So neither channel can be left out. A twin is recognised by its content: everything but `_meta`, with
 * the call id in one form. The same update twice on **one** channel is two updates: a model repeats itself.
 */

import { callIdOfChild } from '@lotsman/acp';
import type { SessionId, SessionUpdate } from '@lotsman/acp/types';

/** Twins arrive next to each other, so only the latest updates without one are remembered. */
const REMEMBERED = 200;

export type UpdateChannel = 'wrapped' | 'own';

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, inner]) => [key, sorted(inner)]),
        )
      : value;

/** `update` of the subagent `child` with its call id in the form the wrapped channel has. */
export function childUpdate(child: SessionId, update: SessionUpdate): SessionUpdate {
  return update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
    ? { ...update, toolCallId: callIdOfChild(child, update.toolCallId) }
    : update;
}

export class TwinUpdates {
  /** What came on one channel and not yet on the other, oldest first. */
  #alone: { readonly channel: UpdateChannel; readonly key: string }[] = [];

  /** Whether `update` is news. `false`: the other channel brought it already. */
  isNew(channel: UpdateChannel, update: SessionUpdate): boolean {
    const { _meta, ...said } = update as SessionUpdate & { _meta?: unknown };
    const key = JSON.stringify(sorted(said));
    const twin = this.#alone.findIndex((one) => one.channel !== channel && one.key === key);
    if (twin >= 0) {
      this.#alone.splice(twin, 1);
      return false;
    }
    this.#alone.push({ channel, key });
    if (this.#alone.length > REMEMBERED) this.#alone.shift();
    return true;
  }
}
