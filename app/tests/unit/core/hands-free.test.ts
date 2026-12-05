/**
 * Hands-free conversation against a fake microphone and a fake streaming recogniser: the loop, the
 * rule that the microphone is open only while listening, and the late-bound `app.listen` switch.
 * No device opens and no sound is made; the chunks are scripted.
 */

import { describe, expect, it } from '@gjsify/unit';
import {
  handsFree,
  handsFreeView,
  isTap,
  listenSwitch,
  TAP_MAX_MS,
  type ConversationEngine,
  type HandsFreeState,
  type RecognitionAvailability,
  type StreamingRecognizer,
} from '@lotsman/core';

/** One scripted step per chunk of 0.1 s: what the recogniser reports for it. */
type Step = { text: string; endpoint?: boolean };

function fakeEngine(
  scripts: Step[][],
  availability: RecognitionAvailability = { kind: 'ready', local: true },
) {
  const log = { opens: 0, closes: 0, openNow: 0, maxOpen: 0, installs: 0 };
  let listening = 0;
  const engine: ConversationEngine = {
    sampleRate: 16000,
    engine: 'fake-stream',
    availability: async () => availability,
    install: async () => void log.installs++,
    openSource() {
      const script = scripts[listening++] ?? [];
      let index = 0;
      let stopped = false;
      log.opens++;
      log.openNow++;
      log.maxOpen = Math.max(log.maxOpen, log.openNow);
      const chunk = new Float32Array(1600);
      return {
        start() {},
        async read() {
          await Promise.resolve();
          if (stopped || index >= script.length) {
            // A source with nothing more scripted waits like a quiet room: ends only when stopped.
            return stopped ? null : chunk;
          }
          index++;
          return chunk;
        },
        stop() {
          if (!stopped) {
            stopped = true;
            log.closes++;
            log.openNow--;
          }
        },
      };
    },
    openRecognizer(): StreamingRecognizer {
      const script = scripts[listening - 1] ?? [];
      let index = 0;
      return {
        accept: () => {
          const step = script[index++] ?? { text: '' };
          return { text: step.text, endpoint: step.endpoint ?? false };
        },
        finish: () => ({ text: '' }),
        close() {},
      };
    },
  };
  return { engine, log };
}

const tick = async (n = 40) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

export default async function run(): Promise<void> {
  await describe('hands-free conversation', async () => {
    await it('listens, sends the finished turn, closes the microphone, and listens again after the answer', async () => {
      const { engine, log } = fakeEngine([
        [{ text: '' }, { text: 'hallo' }, { text: 'hallo welt', endpoint: true }],
        [{ text: 'noch eins', endpoint: true }],
      ]);
      const sent: string[] = [];
      const kinds: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        onSend: (t) => sent.push(t),
        onState: (s: HandsFreeState) => kinds.push(s.kind),
      });
      await hf.start();
      expect(sent.join('|')).toBe('hallo welt');
      expect(hf.state.kind).toBe('waiting');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
      await hf.answerFinished();
      expect(sent.join('|')).toBe('hallo welt|noch eins');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.maxOpen).toBe(1);
      expect(kinds.includes('listening')).toBe(true);
      expect(kinds.includes('sending')).toBe(true);
    });

    await it('acknowledges each turn, before onSend, and not before a turn has text to send', async () => {
      const { engine } = fakeEngine([
        [{ text: 'hallo welt', endpoint: true }],
        [{ text: 'noch eins', endpoint: true }],
      ]);
      const events: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        onSend: (t) => events.push(`send:${t}`),
        acknowledge: (text) => events.push(`ack:${text}`),
      });
      await hf.start();
      expect(events.join('|')).toBe('ack:Mmh…|send:hallo welt');
      await hf.answerFinished();
      expect(events.join('|')).toBe('ack:Mmh…|send:hallo welt|ack:Mmh…|send:noch eins');
    });

    await it('does not acknowledge a turn that ends in silence with nothing said', async () => {
      const { engine } = fakeEngine([[]]);
      const acks: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        silenceSeconds: 1,
        onSend: () => {},
        acknowledge: (text) => acks.push(text),
      });
      await hf.start();
      expect(hf.state.kind).toBe('ended');
      expect(acks.join('|')).toBe('');
    });

    await it('never keeps a source open while idle, waiting, ended or failed', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a', endpoint: true }]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {} });
      expect(hf.microphoneOpen).toBe(false);
      await hf.start();
      expect(hf.state.kind).toBe('waiting');
      expect(log.openNow).toBe(0);
      hf.stop('tap');
      expect(hf.state.kind).toBe('ended');
      expect(log.openNow).toBe(0);
      expect(log.opens).toBe(log.closes);
    });

    await it('ends after the silence limit with nothing said and closes the microphone', async () => {
      const { engine, log } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 1 });
      await hf.start();
      expect(hf.state.kind).toBe('ended');
      expect(hf.state.kind === 'ended' && hf.state.reason).toBe('silence');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
    });

    await it('ends after the silence limit following an answer', async () => {
      const { engine, log } = fakeEngine([[{ text: 'frage', endpoint: true }], []]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 1 });
      await hf.start();
      await hf.answerFinished();
      expect(sent.length).toBe(1);
      expect(hf.state.kind).toBe('ended');
      expect(log.openNow).toBe(0);
    });

    await it('a tap while listening leaves the mode and closes the microphone at once', async () => {
      const { engine, log } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      void hf.start();
      await tick();
      expect(hf.state.kind).toBe('listening');
      expect(log.openNow).toBe(1);
      hf.toggle();
      expect(hf.state.kind).toBe('ended');
      expect(log.openNow).toBe(0);
      await tick();
      expect(hf.state.kind).toBe('ended');
    });

    await it('the read-aloud seam holds the microphone closed until nothing is spoken', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a', endpoint: true }], [{ text: 'b', endpoint: true }]]);
      let release: () => void = () => {};
      const quiet = new Promise<void>((resolve) => (release = resolve));
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), whenQuiet: () => quiet });
      await hf.start();
      const again = hf.answerFinished();
      await tick();
      expect(log.openNow).toBe(0);
      expect(hf.state.kind).toBe('waiting');
      release();
      await again;
      expect(sent.join('|')).toBe('a|b');
    });

    await it('a stopped answer ends the mode and a stale answerFinished does nothing', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a', endpoint: true }]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {} });
      await hf.start();
      hf.answerStopped();
      expect(hf.state.kind).toBe('ended');
      await hf.answerFinished();
      expect(log.opens).toBe(1);
      expect(log.openNow).toBe(0);
    });

    await it('installs the model first when the engine needs one, then listens', async () => {
      let ready = false;
      const { engine, log } = fakeEngine([[{ text: 'a', endpoint: true }]]);
      const wrapped: ConversationEngine = {
        ...engine,
        availability: async () =>
          ready ? { kind: 'ready', local: true } : { kind: 'needs-model', model: 'm', bytes: 1 },
        install: async () => {
          ready = true;
          log.installs++;
        },
      };
      const sent: string[] = [];
      const hf = handsFree({ engine: wrapped, voice: null, onSend: (t) => sent.push(t) });
      await hf.start();
      expect(log.installs).toBe(1);
      expect(sent.join('|')).toBe('a');
    });

    await it('refuses to listen when unavailable, without opening a source', async () => {
      const { engine, log } = fakeEngine([[]], { kind: 'unavailable', reason: 'no backend' });
      const hf = handsFree({ engine, voice: null, onSend: () => {} });
      await hf.start();
      expect(hf.state.kind).toBe('error');
      expect(log.opens).toBe(0);
    });

    await it('a failing microphone is an error with nothing left open', async () => {
      const { engine, log } = fakeEngine([[]]);
      const broken: ConversationEngine = {
        ...engine,
        openSource: () => {
          throw new Error('no microphone');
        },
      };
      const hf = handsFree({ engine: broken, voice: null, onSend: () => {} });
      await hf.start();
      expect(hf.state.kind === 'error' && hf.state.message).toBe('no microphone');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
    });

    await it('refuses a cloud engine under local-only before opening anything', async () => {
      const { engine, log } = fakeEngine([[]], { kind: 'ready', local: false });
      const hf = handsFree({ engine, voice: 'local-only', onSend: () => {} });
      await hf.start();
      expect(hf.state.kind).toBe('error');
      expect(log.opens).toBe(0);
    });

    await it('tells a tap from a hold', async () => {
      expect(isTap(TAP_MAX_MS - 1)).toBe(true);
      expect(isTap(TAP_MAX_MS)).toBe(false);
    });

    await it('shows the indicator exactly while the microphone is open', async () => {
      expect(handsFreeView({ kind: 'listening', partial: '' })?.listening).toBe(true);
      expect(handsFreeView({ kind: 'listening', partial: 'hallo' })?.status).toBe('hallo');
      expect(handsFreeView({ kind: 'waiting' })?.listening).toBe(false);
      expect(handsFreeView({ kind: 'sending', text: 'x' })?.listening).toBe(false);
      expect(handsFreeView({ kind: 'idle' })).toBe(null);
      expect(handsFreeView({ kind: 'ended', reason: 'tap' })).toBe(null);
      expect(handsFreeView({ kind: 'ended', reason: 'silence' })?.active).toBe(false);
    });

    await it('replays an early app.listen once when the window attaches', async () => {
      const sw = listenSwitch();
      let toggles = 0;
      sw.toggle();
      sw.attach(() => void toggles++);
      expect(toggles).toBe(1);
      sw.toggle();
      expect(toggles).toBe(2);
    });
  });
}
