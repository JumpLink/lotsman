/** "Send now" against the real queue and the real dictation places, with 20 ms waits (ADR 0010, point 12). */

import { describe, expect, it } from '@gjsify/unit';
import {
  sendNow,
  sendQueue,
  spokenMessages,
  type SendNowMiss,
  type SendNowPhase,
  type SteerAnswer,
  type TurnState,
} from '@lotsman/core';

import { syntheticImage } from './prompt-images.test.ts';

const WAIT_MS = 20;
const GRACE_MS = 200;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const image = syntheticImage();

/**
 * The chat's wiring in small: a turn that starts when the queue sends, and an agent that answers a
 * cancel only when the test says so (`agent.stops()`), ends by itself (`agent.ends()`), or never.
 */
function harness() {
  const sent: { text: string; images: number }[] = [];
  const misses: SendNowMiss[] = [];
  const phases: SendNowPhase[] = [];
  const log = { interrupts: 0, dictationCancels: 0 };
  let turn: TurnState = 'idle';
  const move = (state: TurnState) => {
    turn = state;
    force.turnMoved(state);
    queue.turnEnded(state);
  };
  const queue = sendQueue({
    send: (text, _queued, images) => {
      sent.push({ text, images: images.length });
      move('thinking');
    },
    onChange: () => force.queueChanged(),
  });
  const spoken = spokenMessages({
    queue,
    turn: () => turn,
    insert: () => {},
    cancelDictation: () => void log.dictationCancels++,
    graceMs: GRACE_MS,
    now: () => 0,
  });
  const force = sendNow({
    queue,
    spoken,
    turn: () => turn,
    interrupt: () => void log.interrupts++,
    onMiss: (miss) => void misses.push(miss),
    onPhase: (phase) => void phases.push(phase),
    transcribeMs: WAIT_MS,
    cancelMs: WAIT_MS,
    guardMs: WAIT_MS,
  });
  return {
    queue,
    spoken,
    force,
    sent,
    misses,
    phases,
    log,
    texts: () => sent.map((message) => message.text).join('|'),
    agent: { stops: () => move('stopped'), ends: () => move('idle'), starts: () => move('thinking') },
    turn: () => turn,
  };
}

export default async function run(): Promise<void> {
  await describe('send now', async () => {
    await it('does nothing with an empty queue, and nothing for an agent that is gone', async () => {
      const h = harness();
      h.agent.starts();
      expect(h.force.request()).toBe('ignored');
      expect(h.log.interrupts).toBe(0);
      const gone = harness();
      gone.agent.starts();
      gone.queue.submit('a', 'thinking');
      gone.queue.turnEnded('gone');
      expect(sendNow({ ...optionsOf(gone), turn: () => 'gone' }).request()).toBe('ignored');
      expect(gone.queue.size).toBe(1);
    });

    await it('interrupts the turn and sends what waited as one turn', async () => {
      const h = harness();
      h.agent.starts();
      h.queue.submit('first', h.turn(), [image]);
      h.queue.submit('second', h.turn());
      expect(h.force.request()).toBe('interrupting');
      expect(h.log.interrupts).toBe(1);
      // Nothing is sent until the agent has agreed that the turn is over.
      expect(h.sent.length).toBe(0);
      h.agent.stops();
      expect(h.texts()).toBe('first\n\nsecond');
      expect(h.sent[0]?.images).toBe(1);
      expect(h.force.phase).toBe('idle');
      expect(h.queue.size).toBe(0);
      expect(h.log.interrupts).toBe(1);
      await sleep(WAIT_MS * 3);
      expect(h.misses.length).toBe(0);
    });

    await it('a second press while the cancel is out does not cancel again', async () => {
      const h = harness();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      expect(h.force.request()).toBe('interrupting');
      expect(h.log.interrupts).toBe(1);
      h.agent.stops();
      expect(h.texts()).toBe('a');
    });

    await it('a press just after the forced turn ended does not cancel the turn it started', async () => {
      const h = harness();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      h.agent.stops();
      expect(h.texts()).toBe('a');
      h.queue.submit('b', h.turn());
      // The second tap of a double tap, or a key still held: the turn of "a" runs now.
      expect(h.force.request()).toBe('ignored');
      expect(h.log.interrupts).toBe(1);
      await sleep(WAIT_MS * 2);
      // A press of its own, later, is a new decision: "a" is interrupted for "b".
      expect(h.force.request()).toBe('interrupting');
      expect(h.log.interrupts).toBe(2);
      h.agent.stops();
      expect(h.texts()).toBe('a|b');
    });

    await it('a turn that ends by itself while the cancel is on its way sends once and loses nothing', async () => {
      const h = harness();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.queue.submit('b', h.turn());
      h.force.request();
      h.agent.ends();
      expect(h.texts()).toBe('a\n\nb');
      expect(h.force.phase).toBe('idle');
      await sleep(WAIT_MS * 3);
      // The timeout of the cancel belongs to the turn that ended, not to the one that runs now.
      expect(h.misses.length).toBe(0);
      expect(h.queue.size).toBe(0);
    });

    await it('an agent that does not stop keeps the queue, says so once, and still gets it later', async () => {
      const h = harness();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.queue.submit('b', h.turn());
      h.force.request();
      await sleep(WAIT_MS * 3);
      expect(h.misses.join('|')).toBe('not-stopped');
      expect(h.force.phase).toBe('idle');
      expect(h.sent.length).toBe(0);
      expect(h.queue.items.map((item) => item.text).join('|')).toBe('a\n\nb');
      h.agent.stops();
      expect(h.texts()).toBe('a\n\nb');
      expect(h.misses.length).toBe(1);
    });

    await it('skips the countdown of a dictation', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('spoken');
      expect(h.queue.items[0]?.held).toBe(true);
      expect(h.force.request()).toBe('interrupting');
      expect(h.queue.items[0]?.held).toBeUndefined();
      expect(h.spoken.graceEnds.size).toBe(0);
      h.agent.stops();
      expect(h.texts()).toBe('spoken');
    });

    await it('with no turn running it ends the countdown and the message goes at once', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('spoken');
      expect(h.sent.length).toBe(0);
      expect(h.force.request()).toBe('sent');
      expect(h.texts()).toBe('spoken');
      expect(h.log.interrupts).toBe(0);
    });

    await it('waits for a transcription before it interrupts, and sends it without a countdown', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      h.queue.submit('typed', h.turn());
      expect(h.force.request()).toBe('waiting');
      expect(h.log.interrupts).toBe(0);
      h.spoken.state('done');
      h.spoken.text('spoken');
      expect(h.log.interrupts).toBe(1);
      expect(h.force.phase).toBe('interrupting');
      expect(h.queue.items[0]?.held).toBeUndefined();
      h.agent.stops();
      expect(h.texts()).toBe('spoken');
      h.agent.ends();
      expect(h.texts()).toBe('spoken|typed');
      expect(h.phases.join('|')).toBe('waiting|interrupting|idle');
    });

    await it('a dictation with no words does not cost the running turn', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      expect(h.force.request()).toBe('waiting');
      h.spoken.state('idle');
      expect(h.queue.size).toBe(0);
      expect(h.force.phase).toBe('idle');
      expect(h.log.interrupts).toBe(0);
      await sleep(WAIT_MS * 3);
      expect(h.misses.length).toBe(0);
    });

    await it('an empty dictation in front of a typed message still forces the typed one', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      h.queue.submit('typed', h.turn());
      h.force.request();
      h.spoken.state('idle');
      expect(h.log.interrupts).toBe(1);
      h.agent.stops();
      expect(h.texts()).toBe('typed');
    });

    await it('gives up on a transcription that takes too long, interrupts nothing and keeps the queue', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      h.queue.submit('typed', h.turn());
      h.force.request();
      await sleep(WAIT_MS * 3);
      expect(h.misses.join('|')).toBe('still-transcribing');
      expect(h.log.interrupts).toBe(0);
      expect(h.queue.size).toBe(2);
      // Late words are still not held: the person asked for speed once already.
      h.spoken.state('done');
      h.spoken.text('late');
      expect(h.queue.items[0]?.held).toBeUndefined();
      expect(h.log.interrupts).toBe(0);
      h.agent.ends();
      expect(h.texts()).toBe('late');
    });

    await it('a turn that ends while a transcription is waited for needs no interrupt', async () => {
      const h = harness();
      h.agent.starts();
      h.spoken.state('transcribing');
      h.force.request();
      h.agent.ends();
      expect(h.force.phase).toBe('idle');
      h.spoken.state('done');
      h.spoken.text('spoken');
      expect(h.texts()).toBe('spoken');
      expect(h.log.interrupts).toBe(0);
      await sleep(WAIT_MS * 3);
      expect(h.misses.length).toBe(0);
    });

    await it('a dictation after the forced one gets its countdown again', async () => {
      const h = harness();
      h.spoken.state('transcribing');
      h.force.request();
      h.spoken.state('done');
      h.spoken.text('one');
      expect(h.texts()).toBe('one');
      h.agent.ends();
      h.spoken.state('transcribing');
      h.spoken.state('done');
      h.spoken.text('two');
      expect(h.queue.items[0]?.held).toBe(true);
      h.spoken.dispose();
    });

    await it('does not send or interrupt for messages a rewind held back', async () => {
      const h = harness();
      h.queue.rewinding();
      h.queue.submit('old', 'idle');
      expect(h.force.request()).toBe('ignored');
      h.queue.rewindEnded(true, 'idle');
      h.agent.starts();
      expect(h.force.request()).toBe('ignored');
      expect(h.log.interrupts).toBe(0);
      expect(h.sent.length).toBe(0);
      h.queue.submit('new', 'thinking');
      expect(h.force.request()).toBe('interrupting');
      h.agent.stops();
      expect(h.texts()).toBe('new');
    });
  });

  await describe('send now — into the running turn (ADR 0037)', async () => {
    /** The harness with an agent that steers; `answer` settles the request that is out. */
    function steering(can: (text: string) => boolean = () => true) {
      const h = harness();
      const given: string[] = [];
      const taken: string[] = [];
      let settle: { ok: (a: SteerAnswer) => void; no: (e: Error) => void } | null = null;
      const force = sendNow({
        ...optionsOf(h),
        turn: h.turn,
        guardMs: WAIT_MS,
        steer: {
          can: (message) => can(message.text),
          send: (message) => {
            given.push(message.text);
            return new Promise<SteerAnswer>((ok, no) => (settle = { ok, no }));
          },
          taken: (message) => void taken.push(message.text),
        },
      });
      const answer = async (value: SteerAnswer | Error) => {
        if (value instanceof Error) settle?.no(value);
        else settle?.ok(value);
        await sleep(1);
      };
      // The harness moves its own force; this one is told the same.
      const agent = {
        ...h.agent,
        stops: () => {
          h.agent.stops();
          force.turnMoved('stopped');
        },
      };
      return { ...h, agent, force, given, taken, answer };
    }

    await it('hands the message over, cancels nothing, and it leaves the queue when it was taken', async () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      expect(h.force.request()).toBe('steering');
      expect(h.force.request()).toBe('steering');
      expect(h.given.join('|')).toBe('a');
      expect(h.queue.size).toBe(1);
      await h.answer('injected');
      expect(h.queue.size).toBe(0);
      expect(h.taken.join('|')).toBe('a');
      expect(h.log.interrupts).toBe(0);
      expect(h.sent.length).toBe(0);
      expect(h.force.phase).toBe('idle');
      // The button is Stop now: the second tap of a double tap must not end the turn.
      expect(h.force.guarding).toBe(true);
      await sleep(WAIT_MS * 2);
      expect(h.force.guarding).toBe(false);
      expect(h.misses.length).toBe(0);
    });

    await it('a turn that ended meanwhile: the message goes out once, as a prompt', async () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      h.agent.ends();
      // Not while the agent may still take it.
      expect(h.sent.length).toBe(0);
      await h.answer('promptRequired');
      expect(h.texts()).toBe('a');
      expect(h.queue.size).toBe(0);
      expect(h.misses.length).toBe(0);
    });

    await it('no turn there while ours still runs: it is interrupted, and the message goes out once', async () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      await h.answer('promptRequired');
      expect(h.log.interrupts).toBe(1);
      expect(h.force.phase).toBe('interrupting');
      expect(h.sent.length).toBe(0);
      h.agent.stops();
      expect(h.texts()).toBe('a');
      expect(h.misses.length).toBe(0);
    });

    await it('a refusal and an error keep the message and say so', async () => {
      for (const value of ['failed' as const, new Error('no')]) {
        const h = steering();
        h.agent.starts();
        h.queue.submit('a', h.turn());
        h.force.request();
        await h.answer(value);
        expect(h.misses.join()).toBe('not-taken');
        expect(h.queue.items[0]?.text).toBe('a');
        expect(h.queue.items[0]?.steering).toBe(undefined);
        h.agent.ends();
        expect(h.texts()).toBe('a');
      }
    });

    await it('an answer that takes long: the message stays blocked, so it cannot reach the agent twice', async () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      await sleep(WAIT_MS * 3);
      expect(h.force.request()).toBe('steering');
      expect(h.given.join('|')).toBe('a');
      expect(h.misses.length).toBe(0);
      // Nor does the end of the turn free it: a slow upload may still arrive.
      h.agent.ends();
      expect(h.sent.length).toBe(0);
      await h.answer('injected');
      expect(h.queue.size).toBe(0);
      expect(h.sent.length).toBe(0);
    });

    await it('a refusal after the end of the turn: it goes out as a prompt, and nothing is said to wait', async () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      h.agent.ends();
      await h.answer('failed');
      expect(h.texts()).toBe('a');
      expect(h.misses.length).toBe(0);
    });

    await it('what cannot be steered interrupts as before, but never right behind a steered message', async () => {
      const h = steering((text) => !text.startsWith('/'));
      h.agent.starts();
      h.queue.submit('/compact', h.turn());
      expect(h.force.request()).toBe('interrupting');
      expect(h.log.interrupts).toBe(1);
      const two = steering((text) => text !== 'spoken');
      two.agent.starts();
      two.queue.submit('typed', two.turn());
      two.queue.submit('spoken', two.turn(), [], true);
      two.force.request();
      await two.answer('injected');
      expect(two.log.interrupts).toBe(0);
      expect(two.queue.items.map((item) => item.text).join()).toBe('spoken');
    });

    await it('a message on its way is not edited, removed or added to', () => {
      const h = steering();
      h.agent.starts();
      h.queue.submit('a', h.turn());
      h.force.request();
      const id = h.queue.items[0]!.id;
      expect(h.queue.remove(id)).toBe(false);
      expect(h.queue.take(id)).toBe(null);
      h.queue.submit('b', h.turn());
      expect(h.queue.items.map((item) => item.text).join('|')).toBe('a|b');
      h.queue.clear();
      expect(h.queue.items.map((item) => item.text).join('|')).toBe('a');
    });

    await it('a rewind meanwhile: the running turn is not interrupted for the message, and nothing is said', async () => {
      for (const value of ['promptRequired', 'failed'] as const) {
        const refused = steering();
        refused.agent.starts();
        refused.queue.submit('a', refused.turn());
        refused.force.request();
        refused.queue.rewinding();
        await refused.answer(value);
        expect(refused.force.phase).toBe('idle');
        refused.queue.rewindEnded(false, refused.turn());
        expect(refused.log.interrupts).toBe(0);
        expect(refused.misses.length).toBe(0);
        refused.agent.ends();
        expect(refused.texts()).toBe('a');

        // Answered only after the rewind, with the next turn already running.
        const late = steering();
        late.agent.starts();
        late.queue.submit('a', late.turn());
        late.force.request();
        late.queue.rewinding();
        late.agent.stops();
        late.queue.rewindEnded(true, late.turn());
        late.queue.submit('next', late.turn());
        late.queue.submit('later', late.turn());
        await late.answer(value);
        expect(late.log.interrupts).toBe(0);
        expect(late.misses.length).toBe(0);
        expect(late.texts()).toBe('next');
        expect(late.queue.items.map((item) => [item.text, item.unsent])).toStrictEqual([
          ['a', true],
          ['later', undefined],
        ]);
      }
    });

    await it('stop and send: what was not read goes first, as one message, and names what it repeats', () => {
      const again: string[] = [];
      const texts: string[] = [];
      const queue = sendQueue({
        send: (text, _queued, _images, _dictated, ids) => {
          texts.push(text);
          again.push(ids.join('+'));
        },
      });
      queue.turnEnded('thinking');
      queue.submit('later', 'thinking');
      queue.putBack([
        { id: 'x', message: { id: 1, text: 'unread' } },
        { id: 'y', message: { id: 2, text: 'too' } },
        { id: 'z', message: { id: 3, text: 'spoken', dictated: true } },
      ]);
      queue.submit('more', 'thinking');
      expect(queue.items.map((item) => item.text).join('|')).toBe('unread\n\ntoo|spoken|later\n\nmore');
      queue.turnEnded('stopped');
      queue.sendNext('thinking');
      expect(texts.join()).toBe('unread\n\ntoo');
      expect(again.join()).toBe('x+y');
      // An agent that is gone is started again by the person's own press only.
      queue.turnEnded('gone');
      expect(texts.length).toBe(1);
      queue.sendNext('gone');
      expect(again.join()).toBe('x+y,z');
    });
  });
}

function optionsOf(h: ReturnType<typeof harness>) {
  return {
    queue: h.queue,
    spoken: h.spoken,
    interrupt: () => void h.log.interrupts++,
    onMiss: (miss: SendNowMiss) => void h.misses.push(miss),
  };
}
