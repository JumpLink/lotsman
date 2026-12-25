/**
 * A failed turn as the record and the chat show it (`core/turn-failure.ts`): the usage limit, the
 * agent's own reason, the silent turn, and what a hidden chat still owes the person.
 */
import { describe, expect, it } from '@gjsify/unit';
import { RpcError } from '@lotsman/acp';
import {
  agentReason,
  endsInFailure,
  failureText,
  isSilentTurn,
  freeModelNotice,
  limitNotice,
  limitNoticeDue,
  noticeOnRecord,
  picturesToResend,
  sentAfter,
  startsTurn,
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
    await it('reads the answer Claude’s adapter gives when the plan refused the turn', async () => {
      const now = Date.parse('2026-10-01T12:00:00.000Z');
      const data = { errorKind: 'rate_limit', resetsAt: '2026-10-01T14:00:00.000Z', poolId: 'plan' };
      const refused = new RpcError({ code: -32003, message: 'Quota exceeded', data });
      expect(rateLimitOf(refused, now)).toStrictEqual({ retryAfterSeconds: 7200, usage: true });
      const over = new RpcError({
        code: -32003,
        message: 'Quota exceeded',
        data: { errorKind: 'rate_limit' },
      });
      expect(rateLimitOf(over, now)).toStrictEqual({ retryAfterSeconds: null, usage: true });
      const burst = new RpcError({ code: -32603, message: 'busy', data: { errorKind: 'rate_limit' } });
      expect(rateLimitOf(burst, now)).toStrictEqual({ retryAfterSeconds: null, usage: false });
      const other = new RpcError({ code: -32603, message: 'busy', data: { errorKind: 'server_error' } });
      expect(rateLimitOf(other, now)).toBe(null);
    });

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

    await it('knows the limit of the free models, where another free one is no way on', () => {
      const refused = new RpcError({
        code: -32_603,
        message: 'Internal error: Free usage limit reached.',
        data: { service: 'session', errorName: 'provider.free-limit' },
      });
      expect(rateLimitOf(refused)).toStrictEqual({ retryAfterSeconds: null, usage: false, free: true });
      const record = [line('user', 'hi'), line('system', 'x', { failure: { kind: 'free-limit' } })];
      const notice = noticeOnRecord(record, Date.parse(AT));
      expect(notice).toStrictEqual(freeModelNotice('rate-limit', AT));
      expect(notice?.free).toBe(true);
      expect(notice?.body).toContain('Connect a provider');
      expect(failureText({ kind: 'free-model' }).title).toBe(freeModelNotice('model', AT).heading);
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

    await it('"Send again" repeats the message that started the turn, not one added to it', () => {
      const asked = { ...line('user', 'the question'), prompt: true as const };
      const added = { ...line('user', 'and this'), prompt: true as const, steered: true as const };
      expect([asked, added, line('agent', 'x')].filter(startsTurn).map((e) => e.text)).toStrictEqual([
        'the question',
      ]);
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
      const sent = sentAfter({ text: ' look', images: ['a'] }, prompt);
      expect(picturesToResend(prompt, sent)).toStrictEqual(['a']);
      expect(picturesToResend(prompt, { text: 'look', images: ['a'] })).toBe(null);
      expect(sentAfter({ text: 'another', images: ['a'] }, prompt)).toBe(null);
      expect(sentAfter({ text: 'look', images: [] }, prompt)).toBe(null);
      expect(picturesToResend(prompt, null)).toBe(null);
      expect(picturesToResend(line('user', 'look', { prompt: true }), null)).toStrictEqual([]);
      // Its pictures stayed on the origin: never sent without them.
      expect(picturesToResend(line('user', '', { prompt: true, picturesLeft: 1 }), null)).toBe(null);
    });

    await it('never sends our picture for another viewer’s, also when both came without words', async () => {
      const image = { mimeType: 'image/png', data: '', width: 1, height: 1 };
      const bare = line('user', '', { prompt: true, images: [image] });
      const ours = sentAfter({ text: '', images: ['A'] }, bare);
      expect(picturesToResend(bare, ours)).toStrictEqual(['A']);
      const theirs = sentAfter(ours, bare);
      expect(picturesToResend(bare, theirs)).toBe(null);
    });

    await it('holds after a mode line or another note, for the button as for the list’s mark', async () => {
      const turns = [line('user', 'hi'), failed, line('system', 'mode: build')];
      expect(endsInFailure(toTranscriptItems(turns))).toBe(true);
      expect(endsInFailure(turns)).toBe(true);
      expect(endsInFailure(toTranscriptItems([...turns, line('user', 'again')]))).toBe(false);
    });

    await it('rebuilds the banner from the record, with the time that is left', async () => {
      const until = '2026-12-29T10:00:00.000Z';
      const limited = line('system', 'x', { failure: { kind: 'usage-limit', reason: REASON, until } });
      const turns = [line('user', 'hi'), limited, line('system', 'mode: build')];
      const now = Date.parse('2026-12-24T10:00:00.000Z');
      const notice = noticeOnRecord(turns, now);
      expect(notice?.heading).toBe('Usage limit reached');
      expect(notice?.body).toContain('5 days');
      expect(notice?.at).toBe(AT);
      expect(limitNoticeDue(notice, new Set(), now)).toBe(true);
      expect(limitNoticeDue(notice, new Set([AT]), now)).toBe(false);
      const later = Date.parse(until) + 1;
      expect(limitNoticeDue(noticeOnRecord(turns, later), new Set(), later)).toBe(false);
      expect(noticeOnRecord([...turns, line('user', 'again')], now)).toBe(null);
      expect(noticeOnRecord([line('system', 'x', { failure: { kind: 'empty' } })], now)).toBe(null);
      const model = noticeOnRecord([line('system', 'x', { failure: { kind: 'model' } })], now);
      expect(model?.kind).toBe('model');
      expect(model?.until).toBe(null);
    });
  });
};
