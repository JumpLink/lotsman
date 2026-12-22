/**
 * A turn that brought no answer, as the record keeps it and the chat shows it.
 *
 * **On record, because a banner is not.** The limit banner lives in the chat's memory. A chat that is
 * hidden and idle is retired (ADR 0015), and the banner went with it: the person came back to their own
 * message and nothing else. The line below is stored with the conversation, so it outlives a dismissed
 * banner, a retired chat and a restart.
 */
import { RpcError } from '@lotsman/acp';
import type { SessionId } from '@lotsman/acp/types';
import { endsInFailure, type TranscriptEntry, type TurnFailure } from '@lotsman/session';

import { dayAndMonth } from './day.ts';
import { causeChain, failureNotice, rateLimitSentence } from './failure.ts';
import { _, fmt } from './i18n.ts';
import { limitNotice, type LimitNotice } from './limit-notice.ts';
import { AGENT_REFUSED_PREFIX } from './turn.ts';

/** The record line of a turn that ended with nothing in it. */
export const EMPTY_TURN_TEXT = 'the agent ended this turn without an answer';
const REASON_MAX = 1000;

/**
 * The agent's own sentence, or `''` when the error is not an answer of the agent. "Internal error: " is
 * JSON-RPC's name for the code, which the agent put in front of the provider's words.
 */
export function agentReason(error: unknown): string {
  const answer = causeChain(error).find((link): link is RpcError => link instanceof RpcError);
  const text = (answer?.message ?? '').replace(/^Internal error: /, '').trim();
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}…` : text;
}

/** The `system` line of a failed turn. Without `sessionId` for a chat that has no record yet. */
export function turnFailureEntry(at: string, failure: TurnFailure, sessionId?: SessionId): TranscriptEntry {
  const why = failure.reason ? ` (${failure.reason})` : '';
  const text = failure.kind === 'empty' ? EMPTY_TURN_TEXT : `${AGENT_REFUSED_PREFIX}${why}`;
  return { kind: 'system', at, text, failure, ...(sessionId ? { sessionId } : {}) };
}

/** What the chat says about it: a heading, and the reason with the end of the limit under it. */
export function failureText(failure: TurnFailure): { readonly title: string; readonly detail: string } {
  const until = failure.until === undefined ? null : new Date(failure.until);
  const ends =
    until === null || Number.isNaN(until.getTime())
      ? ''
      : fmt(_('The limit ends on {date} at {time}.'), {
          date: dayAndMonth(until),
          time: `${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}`,
        });
  return {
    title: failureTitle(failure.kind),
    detail: [failure.reason ?? '', ends].filter(Boolean).join(' '),
  };
}

function failureTitle(kind: string): string {
  switch (kind) {
    case 'usage-limit':
      return _('Usage limit reached');
    case 'rate-limit':
    case 'model':
    case 'quota':
    case 'key':
      return failureNotice(kind)?.heading ?? '';
    case 'empty':
      return _('The agent ended without an answer');
    default:
      return _('The agent answered with an error');
  }
}

/** What a chat last sent itself, for "Send again"; `recorded` once its line is in the conversation. */
export interface SentMessage<T> {
  readonly text: string;
  readonly images: readonly T[];
  readonly recorded?: true;
}

/** How many pictures a recorded message had, whether its previews are here or not. */
export function pictureCount(prompt: TranscriptEntry): number {
  return prompt.images?.length ?? prompt.picturesLeft ?? 0;
}

/**
 * What is left of `sent` when `prompt` is recorded: marked as recorded if it is that message, `null` if
 * another viewer of the session wrote it. Two messages can look the same (a picture without words), so
 * once ours is recorded the next one is never taken for it.
 */
export function sentAfter<T>(sent: SentMessage<T> | null, prompt: TranscriptEntry): SentMessage<T> | null {
  if (sent === null || sent.recorded) return null;
  const ours = sent.text.trim() === prompt.text && sent.images.length === pictureCount(prompt);
  return ours ? { ...sent, recorded: true } : null;
}

/**
 * The pictures to send again with `prompt`, or `null` when they are not at hand and the person has to
 * attach them again.
 */
export function picturesToResend<T>(
  prompt: TranscriptEntry,
  sent: SentMessage<T> | null,
): readonly T[] | null {
  const count = pictureCount(prompt);
  if (count === 0) return [];
  return sent?.recorded && sent.images.length === count ? sent.images : null;
}

/**
 * Whether a finished turn has to be called out as empty.
 *
 * Not after a Stop, not while its background work still runs (that reports later, ADR 0016), and not for
 * a slash command: `/compact` or a mode switch does its work and may have nothing to say. A path at the
 * start of a sentence (`/home/…`) is not a command.
 */
export function isSilentTurn(turn: {
  readonly body: string;
  readonly stopReason: string;
  readonly said: boolean;
  readonly tasksRunning: boolean;
}): boolean {
  if (turn.said || turn.tasksRunning || turn.stopReason === 'cancelled') return false;
  return !/^\/[\w:.-]+(\s|$)/.test(turn.body.trim());
}

/** Updates that are bookkeeping around a turn: none of them is an answer. */
const NOT_SAID: ReadonlySet<string> = new Set([
  'user_message_chunk',
  'available_commands_update',
  'config_option_update',
  'session_info_update',
  'usage_update',
]);

/** Whether an update brought something: text, a thought, a tool call, a plan, or a kind lotsman does not know. */
export function saysSomething(update: { readonly sessionUpdate: string }): boolean {
  return !NOT_SAID.has(update.sessionUpdate);
}

/**
 * The banner of a conversation that ends in a failed turn, from its record: a chat that was retired while
 * hidden, or a restarted window, shows it again. `null` when the last turn did not fail or its failure has
 * no banner. A limit that is over by now is `limitNoticeDue`'s to leave out.
 */
export function noticeOnRecord(turns: readonly TranscriptEntry[], nowMs: number): LimitNotice | null {
  if (!endsInFailure(turns)) return null;
  const entry = [...turns].reverse().find((line) => line.failure !== undefined);
  const failure = entry?.failure;
  if (!entry || !failure) return null;
  const usage = failure.kind === 'usage-limit';
  const kind = usage || failure.kind === 'rate-limit' ? 'rate-limit' : 'model';
  if (kind === 'model' && failure.kind !== 'model') return null;
  const until = failure.until === undefined ? NaN : Date.parse(failure.until);
  const left = Number.isNaN(until) ? null : Math.max(0, Math.round((until - nowMs) / 1000));
  const message = kind === 'model' ? '' : rateLimitSentence(left, nowMs);
  const notice = limitNotice(kind, message, entry.at, null, usage);
  return { ...notice, until: left === null ? null : new Date(until).toISOString() };
}
