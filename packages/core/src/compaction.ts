/**
 * A conversation's history being compacted, as the chat shows it (issue: a silent compaction read as
 * a hang, and the person cancelled it).
 *
 * opencode announces it in `_meta["opencode/compaction"]` on `session_info_update`: `started`, then
 * `completed` or `failed` with an `error`. **Display only**, like `_claude/rateLimit` in
 * `usage-state.ts` (guardrail 4's second amendment, `docs/guardrails.md`): nothing waits on it, nothing is decided by it, and
 * an unknown status changes nothing. pi-acp sends no typed signal, only prose, so for pi the one
 * typed fact is lotsman's own: the person sent `/compact`.
 */

import { _, fmt } from './i18n.ts';

export const OPENCODE_COMPACTION_KEY = 'opencode/compaction';

export type Compaction =
  | { readonly state: 'running' }
  | { readonly state: 'failed'; readonly reason: string | null };

export const COMPACTION_RUNNING: Compaction = Object.freeze({ state: 'running' });

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The compaction after `update`; `current` unchanged for every update that says nothing about it. */
export function foldCompaction(current: Compaction | null, update: unknown): Compaction | null {
  const u = record(update);
  if (u?.['sessionUpdate'] !== 'session_info_update') return current;
  const c = record(record(u['_meta'])?.[OPENCODE_COMPACTION_KEY]);
  if (c === null) return current;
  switch (c['status']) {
    case 'started':
      return COMPACTION_RUNNING;
    case 'completed':
      return null;
    case 'failed': {
      const message = record(c['error'])?.['message'];
      return { state: 'failed', reason: typeof message === 'string' && message !== '' ? message : null };
    }
    default:
      return current;
  }
}

/** The `/compact` command itself (pi's and opencode's), never a sentence that mentions it. */
export function isCompactCommand(text: string): boolean {
  return /^\/compact(\s|$)/.test(text.trim());
}

/** The sentence under the transcript, or `null` when there is nothing to say. */
export function compactionLine(compaction: Compaction | null | undefined): string | null {
  if (compaction == null) return null;
  if (compaction.state === 'running')
    return _('Compacting the conversation history… This can take a few minutes; stopping now abandons it.');
  return compaction.reason === null
    ? _('Compacting the conversation history failed.')
    : fmt(_('Compacting the conversation history failed: {reason}'), { reason: compaction.reason });
}
