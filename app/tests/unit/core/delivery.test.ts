/** Which messages never reached the agent, and which go out with the next one. */
import { describe, expect, it } from '@gjsify/unit';

import {
  deliveryEntry,
  goesAlong,
  originLine,
  sendable,
  sentTogether,
  toTranscriptItems,
  toWireEntry,
  transcriptEntryOf,
  undelivered,
  waitingToGoOn,
} from '@lotsman/core';
import { appendTurns, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

const at = (n: number): string => `2026-10-01T12:00:${String(n).padStart(2, '0')}.000Z`;
const said = (n: number, text: string, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  kind: 'user',
  text,
  at: at(n),
  prompt: true,
  ...more,
});
const answer = (n: number): TranscriptEntry => ({ kind: 'agent', text: 'yes', at: at(n) });
const texts = (turns: readonly TranscriptEntry[]): string[] => undelivered(turns).map((one) => one.text);

export default async () => {
  await describe('delivery — what never reached the agent', async () => {
    await it('a mark counts wherever the message is, and a later one replaces it', async () => {
      const turns = [said(1, 'one'), deliveryEntry('missed', [at(1)], at(2)), said(3, 'two'), answer(4)];
      expect(undelivered(turns)).toStrictEqual([
        { index: 0, at: at(1), text: 'one', pictures: 0, state: 'missed', group: at(1) },
      ]);
      expect(texts([...turns, deliveryEntry('sent', [at(1)], at(5)), answer(6)])).toStrictEqual([]);
    });

    await it('an unknown state changes nothing', async () => {
      const odd: TranscriptEntry = { ...deliveryEntry('missed', [at(1)], at(3)) };
      odd.delivery = { of: [at(1)], state: 'delayed' };
      expect(texts([said(1, 'one'), answer(2), odd])).toStrictEqual([]);
    });

    await it('last messages with nothing after them have no answer, as an old transcript has them', async () => {
      const turns = [said(1, 'go'), answer(2), said(3, 'one'), said(4, 'two')];
      expect(undelivered(turns).map(({ text, state }) => [text, state])).toStrictEqual([
        ['one', 'unanswered'],
        ['two', 'unanswered'],
      ]);
      expect(texts([...turns, answer(5)])).toStrictEqual([]);
    });

    await it('a failed turn has its own button, and a command may have nothing to say', async () => {
      const failed: TranscriptEntry = { kind: 'system', text: 'no', at: at(2), failure: { kind: 'empty' } };
      expect(texts([said(1, 'one'), failed])).toStrictEqual([]);
      expect(texts([said(1, '/compact')])).toStrictEqual([]);
    });
  });

  await describe('delivery — what waits when the person has the chat go on', async () => {
    await it('what never went out and theirs at the end, not what is old, stopped, a command or an agent’s', async () => {
      const turns = [
        said(1, 'old'),
        deliveryEntry('unanswered', [at(1)], at(2)),
        said(3, 'missed'),
        deliveryEntry('missed', [at(3)], at(4)),
        said(5, 'stopped'),
        deliveryEntry('stopped', [at(5)], at(6)),
        answer(7),
        said(8, `${originLine('x')}\nhello`),
        said(9, '/compact'),
        said(10, 'last'),
      ];
      expect(waitingToGoOn(undelivered(turns)).map((one) => one.text)).toStrictEqual(['missed', 'last']);
    });
  });

  await describe('delivery — what goes out together', async () => {
    const turns = [
      said(1, 'one'),
      deliveryEntry('missed', [at(1)], at(2)),
      said(3, 'stopped'),
      deliveryEntry('stopped', [at(3)], at(4)),
      said(5, '/compact'),
      deliveryEntry('missed', [at(5)], at(6)),
      said(7, `${originLine('x')}\nhello`),
      deliveryEntry('missed', [at(7)], at(8)),
      said(9, 'two'),
      deliveryEntry('missed', [at(9)], at(10)),
    ];
    const all = undelivered(turns);

    await it('with the next message: what was missed, not what was stopped, is a command or is another session’s', async () => {
      expect(all.filter(goesAlong).map((one) => one.text)).toStrictEqual(['one', 'two']);
    });

    await it('a tap takes the tapped one in its place between them, a command goes alone', async () => {
      const stopped = sentTogether(all, at(3)).map((one) => one.text);
      expect(stopped.slice(0, 2)).toStrictEqual(['one', 'stopped']);
      expect(sentTogether(all, at(5)).map((one) => one.text)).toStrictEqual(['/compact']);
      expect(sentTogether(all, 'nothing')).toStrictEqual([]);
    });

    await it('a tap on one of the last ones takes them all', async () => {
      const old = undelivered([said(1, 'one'), said(2, 'two')]);
      expect(sentTogether(old, at(2)).map((one) => one.text)).toStrictEqual(['one', 'two']);
    });

    await it('a session sends only what its own record has as undelivered', async () => {
      expect(sendable([said(1, 'one'), answer(2)], [at(1)], '')).toStrictEqual([]);
      expect(sendable(turns, [at(5)], '').map((one) => one.text)).toStrictEqual(['/compact']);
      expect(sendable(turns, [at(1), at(5)], 'three').map((one) => one.text)).toStrictEqual(['one']);
      expect(sendable(turns, [at(1)], '/compact')).toStrictEqual([]);
    });
  });

  await describe('delivery — on record', async () => {
    const record: SessionRecord = {
      id: 'ses_fixture_0001',
      agent: 'opencode',
      cwd: '/fixture',
      principal: 'local',
      boundTo: null,
      createdAt: at(0),
      updatedAt: at(0),
      turns: [],
    } as unknown as SessionRecord;

    await it('the list says the last message has no answer, until it went out', async () => {
      const missed = appendTurns(record, [said(1, 'one'), deliveryEntry('missed', [at(1)], at(2))]);
      expect(missed.lastTurnFailed).toBe(true);
      expect(appendTurns(missed, [deliveryEntry('sent', [at(1)], at(3))]).lastTurnFailed).toBeUndefined();
    });

    await it('the mark is no row of its own, and what went out is a note', async () => {
      const missed = [said(1, 'one'), deliveryEntry('missed', [at(1)], at(2))];
      expect(toTranscriptItems(missed).map((item) => item.kind)).toStrictEqual(['user']);
      const later = toTranscriptItems([...missed, deliveryEntry('sent', [at(1)], at(3)), answer(4)]);
      expect(later.map((item) => item.kind)).toStrictEqual(['user', 'system', 'agent']);
    });

    await it('a paired device is told too', async () => {
      const line = deliveryEntry('missed', [at(1)], at(2));
      expect(transcriptEntryOf(toWireEntry(line)).delivery).toStrictEqual({ of: [at(1)], state: 'missed' });
    });
  });
};
