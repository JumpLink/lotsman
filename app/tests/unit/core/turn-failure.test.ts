/**
 * A failed turn as the record and the chat show it (`core/turn-failure.ts`): the usage limit, the
 * agent's own reason, the silent turn, and what a hidden chat still owes the person.
 */
import { describe, expect, it } from '@gjsify/unit';
import { RpcError } from '@lotsman/acp';
import {
  agentReason,
  endsInFailure,
  failureOwed,
  failureText,
  isSilentTurn,
  limitNotice,
  picturesToResend,
  rateLimitOf,
  rateLimitSentence,
  toTranscriptItems,
} from '@lotsman/core';
import { appendTurns, newSession, type TranscriptEntry } from '@lotsman/session';

const AT = '2026-12-19T10:00:00.000Z';
const REASON = 'OpenCode Go monthly usage limit reached. Switch to a free model.';
export const goLimit = {
  code: -32_603,
  message: `Internal error: ${REASON}`,
  data: { service: 'session', errorName: 'provider.go-limit', status: 429, retryAfterMs: 1_291_403_000 },
};
const line = (kind: TranscriptEntry['kind'], text: string, more: Partial<TranscriptEntry> = {}) =>
  ({ kind, text, at: AT, ...more }) as TranscriptEntry;
const failed = line('system', 'x', { failure: { kind: 'usage-limit', reason: REASON } });

export default async () => {
  await describe('turn failure', async () => {
    await it('reads retryAfterMs and tells a used-up limit from a short rate limit', async () => {
      expect(rateLimitOf(new RpcError(goLimit))).toStrictEqual({ retryAfterSeconds: 1_291_403, usage: true });
      const short = new RpcError({
        code: -32_603,
        message: 'x',
        data: { status: 429, retryAfterMs: 30_000 },
      });
      expect(rateLimitOf(short)).toStrictEqual({ retryAfterSeconds: 30, usage: false });
      const long = new RpcError({ code: -32_603, message: 'x', data: { status: 429, retry_after: 13_320 } });
      expect(rateLimitOf(long)?.usage).toBe(true);
    });

    await it('says a long wait in days with a date, a short one with a time', async () => {
      const now = Date.parse(AT);
      expect(rateLimitSentence(1_291_403, now)).toContain('15 days');
      expect(rateLimitSentence(1_291_403, now)).not.toContain(' h');
      expect(rateLimitSentence(13_320, now)).toContain('3 h 42 min');
    });

    await it('takes the agent’s sentence without the JSON-RPC boilerplate', async () => {
      expect(agentReason(new RpcError(goLimit))).toBe(REASON);
      expect(agentReason(new Error('not an answer'))).toBe('');
    });

    await it('names a used-up limit in the banner, with the way on and the reset', async () => {
      const notice = limitNotice('rate-limit', 'The limit ends in about 15 days.', AT, 1_291_403, true);
      expect(notice.heading).toBe('Usage limit reached');
      expect(notice.body).toBe('Choose another model to go on now. The limit ends in about 15 days.');
    });

    await it('is a row of its own that later notes do not join', async () => {
      const items = toTranscriptItems([line('system', 'mode: build'), failed, line('system', 'mode: plan')]);
      expect(items.length).toBe(3);
      const row = items[1];
      expect(row?.kind === 'system' && row.tone).toBe('error');
      expect(row?.kind === 'system' && row.failure?.reason).toBe(REASON);
      expect(failureText({ kind: 'usage-limit', reason: REASON }).detail).toBe(REASON);
      expect(failureText({ kind: 'something newer' }).title.length > 0).toBe(true);
    });

    await it('ends in a failure until somebody speaks again; bookkeeping does not count', async () => {
      expect(endsInFailure([line('user', 'hi'), failed])).toBe(true);
      expect(endsInFailure([failed, line('system', 'usage: context 1 of 2')])).toBe(true);
      expect(endsInFailure([failed, line('user', 'again')])).toBe(false);
      expect(endsInFailure([])).toBe(false);
    });

    await it('marks the record, and the next message clears the mark', async () => {
      const record = newSession({ id: 's', agent: 'stand-in', cwd: '/x', at: AT });
      const marked = appendTurns(record, [line('user', 'hi'), failed]);
      expect(marked.lastTurnFailed).toBe(true);
      expect(appendTurns(marked, [line('system', 'mode: build')]).lastTurnFailed).toBe(true);
      expect('lastTurnFailed' in appendTurns(marked, [line('user', 'again')])).toBe(false);
    });

    await it('is silent only without output, without work and for something that was not a command', async () => {
      const quiet = { body: 'hello', stopReason: 'end_turn', said: false, tasksRunning: false } as const;
      expect(isSilentTurn(quiet)).toBe(true);
      expect(isSilentTurn({ ...quiet, said: true })).toBe(false);
      expect(isSilentTurn({ ...quiet, tasksRunning: true })).toBe(false);
      expect(isSilentTurn({ ...quiet, stopReason: 'cancelled' })).toBe(false);
      expect(isSilentTurn({ ...quiet, body: '/compact' })).toBe(false);
      expect(isSilentTurn({ ...quiet, body: '/model fast' })).toBe(false);
      // A path is not a command.
      expect(isSilentTurn({ ...quiet, body: '/home/me/x is broken' })).toBe(true);
    });

    await it('sends pictures again only with the message this chat sent them with', async () => {
      const image = { mimeType: 'image/png', data: '', width: 1, height: 1 };
      const prompt = line('user', 'look', { prompt: true, images: [image] });
      expect(picturesToResend(prompt, { text: 'look', images: ['a'] })).toStrictEqual(['a']);
      expect(picturesToResend(prompt, { text: 'another', images: ['a'] })).toBe(null);
      expect(picturesToResend(prompt, { text: 'look', images: [] })).toBe(null);
      expect(picturesToResend(prompt, null)).toBe(null);
      expect(picturesToResend(line('user', 'look', { prompt: true }), null)).toStrictEqual([]);
    });

    await it('owes a hidden chat its limit banner until it was on screen once', async () => {
      const attachment = { status: 'failed', kind: 'rate-limit', message: 'x' } as const;
      const notice = limitNotice('rate-limit', '', AT, 1_291_403);
      const now = Date.parse(AT) + 1000;
      expect(failureOwed({ attachment, shown: null, notice, seen: new Set(), nowMs: now })).toBe(true);
      expect(failureOwed({ attachment, shown: null, notice, seen: new Set([AT]), nowMs: now })).toBe(false);
      expect(failureOwed({ attachment, shown: null, notice: null, seen: new Set(), nowMs: now })).toBe(false);
      const auth = { status: 'failed', kind: 'auth', message: 'x' } as const;
      expect(failureOwed({ attachment: auth, shown: null, notice: null, seen: new Set(), nowMs: now })).toBe(
        true,
      );
      expect(failureOwed({ attachment: auth, shown: auth, notice: null, seen: new Set(), nowMs: now })).toBe(
        false,
      );
    });
  });
};
