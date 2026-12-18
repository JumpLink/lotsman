/** The send queue and the Esc arbiter against fakes: no clock, no device, no sound. */

import { describe, expect, it } from '@gjsify/unit';
import { ESCAPE_ARM_MS, escapeArbiter, sendQueue, type PromptImage, type TurnState } from '@lotsman/core';

import { syntheticImage } from './prompt-images.test.ts';

function harness() {
  const sent: string[] = [];
  const queued: boolean[] = [];
  const changes: number[] = [];
  const images: (readonly PromptImage[])[] = [];
  const queue = sendQueue({
    send: (text, wasQueued, withImages) => {
      sent.push(text);
      queued.push(wasQueued);
      images.push(withImages);
    },
    onChange: (items) => changes.push(items.length),
  });
  return { queue, sent, queued, changes, images };
}

export default async function run(): Promise<void> {
  await describe('send queue', async () => {
    await it('sends a picture with no text, and its images with a message', async () => {
      const h = harness();
      const image = syntheticImage();
      expect(h.queue.submit('', 'idle')).toBe('ignored');
      expect(h.queue.submit('', 'idle', [image])).toBe('sent');
      expect(h.queue.submit('look', 'idle', [image])).toBe('sent');
      expect(h.sent).toStrictEqual(['', 'look']);
      expect(h.images).toStrictEqual([[image], [image]]);
    });

    await it('appends to the waiting message with a blank line, images too, and sends it as one turn', async () => {
      const h = harness();
      const image = syntheticImage();
      h.queue.turnEnded('thinking');
      expect(h.queue.submit('first', 'thinking', [image])).toBe('queued');
      expect(h.queue.submit('second', 'thinking')).toBe('queued');
      expect(h.queue.submit('', 'thinking', [image])).toBe('queued');
      expect(h.queue.size).toBe(1);
      expect(h.queue.items[0]?.text).toBe('first\n\nsecond');
      expect(h.queue.items[0]?.images).toStrictEqual([image, image]);
      h.queue.turnEnded('idle');
      expect(h.sent).toStrictEqual(['first\n\nsecond']);
      expect(h.images).toStrictEqual([[image, image]]);
      expect(h.queue.size).toBe(0);
      h.queue.submit('third', 'thinking', [image]);
      const id = h.queue.items[0]!.id;
      expect(h.queue.takeMessage(id)).toStrictEqual({ id, text: 'third', images: [image] });
      expect(h.queue.size).toBe(0);
    });

    await it('has no limit on what waits', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      for (let i = 0; i < 50; i++) expect(h.queue.submit(`m${i}`, 'thinking')).toBe('queued');
      h.queue.turnEnded('idle');
      expect(h.sent.length).toBe(1);
      expect(h.sent[0]!.split('\n\n').length).toBe(50);
    });

    await it('marks the person once a waiting message mixes senders', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('mine', 'thinking');
      h.queue.submit('[From session "A" on this device]\nhello', 'thinking');
      h.queue.submit('mine again', 'thinking');
      expect(h.queue.items[0]?.text).toBe(
        '[From the person]\nmine\n\n[From session "A" on this device]\nhello\n\n[From the person]\nmine again',
      );
      const only = harness();
      only.queue.turnEnded('thinking');
      only.queue.submit('[From session "A" on this device]\none', 'thinking');
      only.queue.submit('[From session "B" on this device]\ntwo', 'thinking');
      expect(only.queue.items[0]?.text).toBe(
        '[From session "A" on this device]\none\n\n[From session "B" on this device]\ntwo',
      );
    });

    await it('sends at once when idle', async () => {
      const h = harness();
      expect(h.queue.submit('a', 'idle')).toBe('sent');
      expect(h.sent.join('|')).toBe('a');
    });

    await it('a reserved dictation is in the line at once, and is sent only once filled and released', async () => {
      const h = harness();
      const id = h.queue.reserve();
      expect(h.queue.items[0]?.pending).toBe(true);
      expect(h.queue.items[0]?.text).toBe('');
      expect(h.queue.fill(id, '  spoken words ', true, 'idle')).toBe(true);
      expect(h.queue.items[0]?.held).toBe(true);
      expect(h.queue.items[0]?.text).toBe('spoken words');
      expect(h.sent.length).toBe(0);
      h.queue.release(id, 'idle');
      expect(h.sent.join('|')).toBe('spoken words');
      expect(h.queue.size).toBe(0);
    });

    await it('without a hold the filled dictation goes out like a typed message', async () => {
      const h = harness();
      h.queue.fill(h.queue.reserve(), 'now', false, 'idle');
      expect(h.sent.join('|')).toBe('now');
      const waiting = h.queue.reserve();
      h.queue.turnEnded('thinking');
      h.queue.fill(waiting, 'later', false, 'thinking');
      expect(h.sent.join('|')).toBe('now');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('now|later');
    });

    await it('nothing overtakes a dictation that is not ready: typed text waits behind it', async () => {
      const h = harness();
      const id = h.queue.reserve();
      expect(h.queue.submit('typed', 'idle')).toBe('queued');
      expect(h.sent.length).toBe(0);
      h.queue.fill(id, 'spoken', true, 'idle');
      expect(h.sent.length).toBe(0);
      h.queue.release(id, 'idle');
      expect(h.sent.join('|')).toBe('spoken');
      h.queue.turnEnded('thinking');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('spoken|typed');
    });

    await it('a released dictation waits for the running turn, and a turn that ends does not send a held one', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      const id = h.queue.reserve();
      h.queue.fill(id, 'spoken', true, 'thinking');
      h.queue.turnEnded('idle');
      expect(h.sent.length).toBe(0);
      h.queue.turnEnded('thinking');
      h.queue.release(id, 'thinking');
      expect(h.sent.length).toBe(0);
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('spoken');
    });

    await it('an empty transcription gives its place up, and what waited behind it goes out', async () => {
      const h = harness();
      const id = h.queue.reserve();
      h.queue.submit('typed', 'idle');
      expect(h.queue.fill(id, '   ', true, 'idle')).toBe(false);
      expect(h.queue.size).toBe(1);
      h.queue.unblocked('idle');
      expect(h.sent.join('|')).toBe('typed');
    });

    await it('a message is taken back for editing, a pending one is not, and a late fill is ignored', async () => {
      const h = harness();
      const id = h.queue.reserve();
      expect(h.queue.take(id)).toBe(null);
      h.queue.fill(id, 'spoken', true, 'idle');
      expect(h.queue.take(id)).toBe('spoken');
      expect(h.queue.size).toBe(0);
      h.queue.release(id, 'idle');
      expect(h.sent.length).toBe(0);
      const gone = h.queue.reserve();
      h.queue.remove(gone);
      expect(h.queue.fill(gone, 'too late', true, 'idle')).toBe(false);
      expect(h.sent.length).toBe(0);
    });

    await it('a gone agent gets nothing, and the dictation stays for the next one', async () => {
      const h = harness();
      const id = h.queue.reserve();
      h.queue.fill(id, 'spoken', true, 'gone');
      h.queue.release(id, 'gone');
      expect(h.sent.length).toBe(0);
      expect(h.queue.items[0]?.text).toBe('spoken');
    });

    await it('queues while a turn runs and sends what waited as one turn', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      expect(h.queue.submit('a', 'thinking')).toBe('queued');
      expect(h.queue.submit('b', 'thinking')).toBe('queued');
      expect(h.sent.length).toBe(0);
      h.queue.turnEnded('idle');
      expect(h.sent).toStrictEqual(['a\n\nb']);
      expect(h.queued.join('|')).toBe('true');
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
    });

    await it('a message sent while gone restarts the agent, oldest first', async () => {
      // The composer says "Your next message restarts it" and the controller does (issue #274); the
      // queue swallowing the message was the window where nobody could write any more.
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      h.queue.turnEnded('gone');
      expect(h.queue.submit('b', 'gone')).toBe('queued');
      expect(h.sent.join('|')).toBe('a\n\nb');
      const fresh = harness();
      expect(fresh.queue.submit('c', 'gone')).toBe('sent');
      expect(fresh.sent.join('|')).toBe('c');
    });

    await it('a snapshot that stays idle sends nothing twice', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      h.queue.turnEnded('idle');
      h.queue.turnEnded('idle');
      expect(h.sent.join('|')).toBe('a');
    });

    await it('removes the waiting message and clears only on request', async () => {
      const h = harness();
      h.queue.turnEnded('thinking');
      h.queue.submit('a', 'thinking');
      const first = h.queue.items[0]!;
      expect(h.queue.remove(first.id)).toBe(true);
      expect(h.queue.remove(first.id)).toBe(false);
      h.queue.submit('b', 'thinking');
      expect(h.queue.items[0]?.text).toBe('b');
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
