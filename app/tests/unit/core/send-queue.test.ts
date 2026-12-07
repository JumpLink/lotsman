/** The send queue and the Esc arbiter against fakes: no clock, no device, no sound. */

import { describe, expect, it } from '@gjsify/unit';
import { ESCAPE_ARM_MS, escapeArbiter, sendQueue, type TurnState } from '@lotsman/core';

function harness() {
  const sent: string[] = [];
  const queued: boolean[] = [];
  const changes: number[] = [];
  const queue = sendQueue({
    send: (text, wasQueued) => {
      sent.push(text);
      queued.push(wasQueued);
    },
    onChange: (items) => changes.push(items.length),
  });
  return { queue, sent, queued, changes };
}

export default async function run(): Promise<void> {
  await describe('send queue', async () => {
    await it('sends at once when idle', async () => {
      const h = harness();
      expect(h.queue.submit('a', 'idle')).toBe('sent');
      expect(h.sent.join('|')).toBe('a');
    });

    await it('queues while a turn runs and drains first in first out, one turn each', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      expect(h.queue.submit('a', 'thinking')).toBe('queued');
      expect(h.queue.submit('b', 'thinking')).toBe('queued');
      expect(h.sent.length).toBe(0);
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('a');
      expect(h.queue.size).toBe(1);
      h.queue.turnEnded('thinking');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('a|b');
      expect(h.queued.join('|')).toBe('true|true');
      expect(h.queue.size).toBe(0);
    });

    await it('cancel keeps the queue and sends the next message right after the turn ends', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('next', 'thinking');
      h.queue.turnEnded('stopped');
      expect(h.sent.join('|')).toBe('next');
    });

    await it('cancel with an empty queue just goes idle', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.turnEnded('stopped');
      expect(h.sent.length).toBe(0);
    });

    await it('an exited agent keeps the queue', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      h.queue.turnEnded('gone');
      expect(h.sent.length).toBe(0);
      expect(h.queue.size).toBe(1);
      expect(h.queue.submit('b', 'gone')).toBe('ignored');
    });

    await it('a snapshot that stays idle sends nothing twice', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      h.queue.turnEnded('idle');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('a');
    });

    await it('removes one message and clears only on request', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      h.queue.submit('b', 'thinking');
      const first = h.queue.items[0]!;
      expect(h.queue.remove(first.id)).toBe(true);
      expect(h.queue.remove(first.id)).toBe(false);
      h.queue.turnEnded('stopped');
      expect(h.sent.join('|')).toBe('b');
      h.queue.turnEnded('thinking');
      h.queue.submit('c', 'thinking');
      h.queue.submit('d', 'thinking');
      h.queue.clear();
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('b');
    });

    await it('ignores empty text', async () => {
      const h = harness();
      expect(h.queue.submit('  ', 'idle')).toBe('ignored');
    });
  });

  await describe('escape arbiter', async () => {
    const at = (clock: { t: number }) => escapeArbiter(() => clock.t);
    const turn = (state: TurnState, speaking = false, conversation = false) => ({
      speaking,
      turn: state,
      conversation,
    });

    await it('the first Esc only arms, the second inside the window cancels', async () => {
      const clock = { t: 0 };
      const esc = at(clock);
      expect(esc.press(turn('thinking'))).toBe('arm');
      expect(esc.armed).toBe(true);
      clock.t = ESCAPE_ARM_MS - 1;
      expect(esc.press(turn('thinking'))).toBe('cancel-turn');
      expect(esc.armed).toBe(false);
    });

    await it('a second Esc after the window only re-arms', async () => {
      const clock = { t: 0 };
      const esc = at(clock);
      esc.press(turn('thinking'));
      clock.t = ESCAPE_ARM_MS + 1;
      expect(esc.armed).toBe(false);
      expect(esc.press(turn('thinking'))).toBe('arm');
      expect(esc.press(turn('thinking'))).toBe('cancel-turn');
    });

    await it('Esc while speaking stops only the speech', async () => {
      const esc = at({ t: 0 });
      expect(esc.press(turn('thinking', true, true))).toBe('stop-speech');
      expect(esc.press(turn('idle', true, true))).toBe('stop-speech');
      expect(esc.armed).toBe(false);
    });

    await it('Esc with an idle agent ends the conversation, otherwise nothing', async () => {
      const esc = at({ t: 0 });
      expect(esc.press(turn('idle', false, true))).toBe('end-conversation');
      expect(esc.press(turn('idle', false, false))).toBe('none');
      expect(esc.press(turn('waiting-for-you', false, true))).toBe('none');
    });
  });
}
