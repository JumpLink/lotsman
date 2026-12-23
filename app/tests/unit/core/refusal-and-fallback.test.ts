/**
 * A turn the model declined, and a model the agent moved to by itself (ADR 0043): on record, and as the
 * compact rows the chat draws.
 */
import { describe, expect, it } from '@gjsify/unit';
import { narrowNoticeNotification } from '@lotsman/acp';
import {
  DECLINED_TURN_TEXT,
  endsInFailure,
  failureText,
  foldLastMessage,
  limitNotice,
  linksIn,
  cameBackEntry,
  modelSwapEntry,
  noticeEntry,
  noticeOnRecord,
  parseWireTranscript,
  toTranscriptItems,
  toWireEntry,
  transcriptEntryOf,
  TranscriptProjection,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

const AT = '2026-12-22T10:00:00.000Z';
export const EXPLANATION =
  'This model stopped before answering. See https://support.example.org/safeguards. Request ID: req_synthetic_1';
const line = (kind: TranscriptEntry['kind'], text: string, more: Partial<TranscriptEntry> = {}) =>
  ({ kind, text, at: AT, ...more }) as TranscriptEntry;
const declined = line('system', DECLINED_TURN_TEXT, { failure: { kind: 'refusal', reason: EXPLANATION } });
const notice = noticeEntry(AT, 's', { severity: 'warning', title: 'Switched', description: 'Why it did.' });
const swap = modelSwapEntry(AT, 's', 'Small');

export default async () => {
  await describe('a turn the model declined', async () => {
    await it('takes the explanation in, so its ids are not a bubble', async () => {
      const rows = toTranscriptItems([line('user', 'hi'), line('agent', EXPLANATION), declined]);
      expect(rows.map((row) => row.kind)).toStrictEqual(['user', 'system']);
      const row = rows[1];
      expect(row?.kind === 'system' && row.failure?.reason).toBe(EXPLANATION);
    });

    await it('keeps the text the agent had written before it', async () => {
      const rows = toTranscriptItems([line('agent', 'Half an '), line('agent', EXPLANATION), declined]);
      expect(rows.map((row) => row.kind)).toStrictEqual(['agent', 'system']);
      expect(rows[0]?.kind === 'agent' && rows[0].text).toBe('Half an');
    });

    await it('takes it in once, also with a notice in between', async () => {
      const entries = [line('user', 'hi'), line('agent', EXPLANATION), notice, declined];
      const rows = toTranscriptItems(entries);
      expect(rows.map((row) => row.kind)).toStrictEqual(['user', 'system', 'system']);
      expect(rows[1]?.kind === 'system' && rows[1].failure?.kind).toBe('refusal');
      expect(endsInFailure(rows)).toBe(true);
      const live = new TranscriptProjection();
      for (const entry of entries) live.push([entry]);
      expect([...live.items]).toStrictEqual(rows);
      const half = toTranscriptItems([line('agent', 'Half. '), ...entries.slice(1)]);
      expect(half.map((item) => item.kind)).toStrictEqual(['agent', 'system', 'system']);
    });

    await it('keeps Send again when a notice follows, and has its banner on record', async () => {
      const turns = [line('user', 'hi'), line('agent', EXPLANATION), declined, notice];
      expect(endsInFailure(toTranscriptItems(turns))).toBe(true);
      const banner = noticeOnRecord(turns, Date.parse(AT));
      expect(banner?.kind).toBe('refusal');
      expect(banner?.at).toBe(AT);
    });

    await it('crosses to a paired device with its notice', async () => {
      const wire = JSON.parse(JSON.stringify([declined, notice, swap].map(toWireEntry)));
      const parsed = parseWireTranscript({ id: 's', total: 3, from: 0, entries: wire });
      const back = parsed?.entries.map(transcriptEntryOf);
      expect(back?.[0]?.failure).toStrictEqual(declined.failure);
      expect(back?.[1]?.notice).toStrictEqual(notice.notice);
      expect(back?.[2]?.notice?.model).toBe('Small');
    });

    await it('leaves other text alone, and draws the same row by row as at once', async () => {
      const entries = [line('user', 'hi'), line('agent', 'Half. '), line('agent', EXPLANATION), declined];
      const live = new TranscriptProjection();
      for (const entry of entries) live.push([entry]);
      expect([...live.items]).toStrictEqual(toTranscriptItems(entries));
      expect(toTranscriptItems([line('agent', 'Other'), declined]).length).toBe(2);
    });

    await it('says it in the person’s words, the explanation apart', async () => {
      const { title, detail } = failureText({ kind: 'refusal', reason: EXPLANATION });
      expect(title).toBe('The model declined this message');
      expect(detail).not.toContain('req_synthetic_1');
      expect(limitNotice('refusal', '', AT, null).body).toContain('another model');
    });

    await it('knows the explanation by its message, not by its words', async () => {
      const chunk = (text: string, messageId?: string) =>
        ({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
          ...(messageId ? { messageId } : {}),
        }) as const;
      const whole = foldLastMessage(foldLastMessage(null, chunk('a', 'm1')), chunk('b', 'm2'));
      expect(whole).toStrictEqual({ id: 'm2', text: 'b', whole: true });
      expect(foldLastMessage(whole, chunk('c', 'm2'))?.whole).toBe(false);
      expect(foldLastMessage(whole, chunk('c'))).toBe(null);
    });

    await it('links the pages it names, by the site they really go to', async () => {
      expect(linksIn(`${EXPLANATION} (https://support.example.org/safeguards)`)).toStrictEqual([
        { url: 'https://support.example.org/safeguards', site: 'support.example.org' },
      ]);
      expect(linksIn('https://good.example@bad.example/x')[0]?.site).toBe('bad.example');
      expect(linksIn('http://plain.example none')).toStrictEqual([]);
    });
  });

  await describe('a model the agent moved to', async () => {
    await it('is one row, with the notice before it as the reason', async () => {
      const rows = toTranscriptItems([line('user', 'hi'), notice, swap, line('agent', 'Hello')]);
      expect(rows.map((row) => row.kind)).toStrictEqual(['user', 'system', 'agent']);
      const row = rows[1];
      expect(row?.kind === 'system' && row.notice).toStrictEqual({
        title: 'now running on Small',
        model: 'Small',
        detail: 'Switched\n\nWhy it did.',
      });
    });

    await it('found after a new start, it takes in no notice', async () => {
      const back = cameBackEntry(AT, 's', 'model', 'Large', 'Small');
      const rows = toTranscriptItems([notice, back]);
      expect(rows.length).toBe(2);
      expect(rows[1]?.kind === 'system' && rows[1].notice?.before).toBe('Large');
    });

    await it('is a row of its own without one, and a notice stays one without a swap', async () => {
      expect(toTranscriptItems([line('system', 'mode: build'), swap]).length).toBe(2);
      expect(toTranscriptItems([notice, notice]).length).toBe(2);
      expect(toTranscriptItems([swap, swap]).length).toBe(2);
    });
  });

  await describe('a session notice on the wire', async () => {
    const of = (update: unknown) => narrowNoticeNotification({ sessionId: 's', update });
    await it('is narrowed by its own fields; anything else is not one', async () => {
      expect(of({ sessionUpdate: 'notice', severity: 'warning', title: ' T ' })?.notice).toStrictEqual({
        severity: 'warning',
        title: 'T',
        description: null,
      });
      expect(of({ sessionUpdate: 'notice', title: '' })).toBe(null);
      expect(of({ sessionUpdate: 'plan', title: 'T' })).toBe(null);
      expect(narrowNoticeNotification(null)).toBe(null);
    });
  });
};
