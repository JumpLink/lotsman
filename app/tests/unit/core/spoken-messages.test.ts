/** A dictation's way through the send queue, against a fake clock-free queue: a 20 ms grace period. */

import { describe, expect, it } from '@gjsify/unit';
import { sendQueue, spokenMessages, type TurnState } from '@lotsman/core';

const GRACE_MS = 20;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function harness(autoSend = true, composing = false) {
  const sent: string[] = [];
  const entry: string[] = [];
  const log = { cancels: 0, nothing: 0 };
  let turn: TurnState = 'idle';
  let clock = 1000;
  const queue = sendQueue({ send: (text) => void sent.push(text), onChange: () => {} });
  const spoken = spokenMessages({
    queue,
    turn: () => turn,
    insert: (text) => void entry.push(text),
    composing: () => composing,
    cancelDictation: () => void log.cancels++,
    onNothingHeard: () => void log.nothing++,
    autoSend,
    graceMs: GRACE_MS,
    now: () => clock,
  });
  return {
    queue,
    spoken,
    sent,
    entry,
    log,
    setTurn: (state: TurnState) => void (turn = state),
    setClock: (ms: number) => void (clock = ms),
  };
}

export default async function run(): Promise<void> {
  await describe('spoken messages', async () => {
    await it('has its place the moment the decode starts, waits out the grace period, then is sent', async () => {
      const h = harness();
      h.spoken.state('recording');
      expect(h.queue.size).toBe(0);
      h.spoken.state('transcribing');
      expect(h.queue.items[0]?.pending).toBe(true);
      h.spoken.state('done');
      h.spoken.text('spoken words');
      const id = h.queue.items[0]!.id;
      expect(h.queue.items[0]?.held).toBe(true);
      expect(h.spoken.graceEnds.get(id)).toBe(1000 + GRACE_MS);
      expect(h.sent.length).toBe(0);
      await sleep(GRACE_MS * 4);
      expect(h.sent.join('|')).toBe('spoken words');
      expect(h.queue.size).toBe(0);
      expect(h.spoken.graceEnds.size).toBe(0);
      expect(h.entry.length).toBe(0);
    });

    await it('stays queued after the grace period while a turn runs, and goes when the turn ends', async () => {
      const h = harness();
      h.setTurn('thinking');
      h.queue.turnEnded('thinking');
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('later');
      await sleep(GRACE_MS * 4);
      expect(h.sent.length).toBe(0);
      expect(h.queue.items[0]?.held).toBeUndefined();
      expect(h.queue.items[0]?.text).toBe('later');
      h.setTurn('idle');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('later');
    });

    await it('a tap takes it into the entry and it is not sent', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('wrong nmae');
      h.spoken.edit(h.queue.items[0]!.id);
      expect(h.entry.join('|')).toBe('wrong nmae');
      expect(h.queue.size).toBe(0);
      await sleep(GRACE_MS * 4);
      expect(h.sent.length).toBe(0);
    });

    await it('a tap while it still decodes does nothing', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.edit(h.queue.items[0]!.id);
      expect(h.queue.size).toBe(1);
      expect(h.entry.length).toBe(0);
    });

    await it('discarding it during the grace period sends nothing', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('never mind');
      h.spoken.remove(h.queue.items[0]!.id);
      await sleep(GRACE_MS * 4);
      expect(h.sent.length).toBe(0);
      expect(h.log.cancels).toBe(0);
    });

    await it('discarding it while it decodes stops the decode, and late words go nowhere', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.remove(h.queue.items[0]!.id);
      expect(h.log.cancels).toBe(1);
      expect(h.queue.size).toBe(0);
      h.spoken.state('cancelled');
      expect(h.log.nothing).toBe(0);
      await sleep(GRACE_MS * 2);
      expect(h.sent.length).toBe(0);
      expect(h.entry.length).toBe(0);
    });

    await it('silence gives the place up, says so, and lets the message behind it go', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      expect(h.queue.submit('typed', 'idle')).toBe('queued');
      h.spoken.state('idle');
      expect(h.log.nothing).toBe(1);
      expect(h.sent.join('|')).toBe('typed');
      expect(h.queue.size).toBe(0);
    });

    await it('an error gives the place up without the notice', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.state('error');
      expect(h.queue.size).toBe(0);
      expect(h.log.nothing).toBe(0);
    });

    await it('nothing typed overtakes a dictation that is still on its way', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.queue.submit('second', 'idle');
      h.spoken.state('done');
      h.spoken.text('first');
      expect(h.sent.length).toBe(0);
      await sleep(GRACE_MS * 4);
      expect(h.sent[0]).toBe('first');
      h.queue.turnEnded('thinking');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('first|second');
    });

    await it('clearing the queue stops the decode and every grace period', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('one');
      h.spoken.state('transcribing');
      h.spoken.clear();
      expect(h.queue.size).toBe(0);
      expect(h.log.cancels).toBe(1);
      await sleep(GRACE_MS * 4);
      expect(h.sent.length).toBe(0);
    });

    await it('with auto-send off the words go into the entry and the queue is never touched', async () => {
      const h = harness(false);
      h.spoken.state('transcribing');
      expect(h.queue.size).toBe(0);
      h.spoken.state('done');
      h.spoken.text('review me');
      expect(h.entry.join('|')).toBe('review me');
      await sleep(GRACE_MS * 2);
      expect(h.sent.length).toBe(0);
    });

    await it('spoken into a text that is being written: inserted there, nothing queued', async () => {
      const h = harness(true, true);
      h.spoken.state('transcribing');
      expect(h.queue.size).toBe(0);
      h.spoken.state('done');
      h.spoken.text('and one more thing');
      expect(h.entry.join('|')).toBe('and one more thing');
      expect(h.queue.size).toBe(0);
    });

    await it('switched off while one decodes: its place goes and its words are reviewed', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.autoSend = false;
      h.spoken.state('done');
      h.spoken.text('mid-flight');
      expect(h.queue.size).toBe(0);
      expect(h.entry.join('|')).toBe('mid-flight');
    });
  });
}
