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
        reset() {},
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
    await it('sends each finished utterance and keeps the microphone open', async () => {
      const { engine, log } = fakeEngine([
        [{ text: 'hallo' }, { text: 'hallo welt', endpoint: true }, { text: 'noch eins', endpoint: true }],
      ]);
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        onSend: (t) => sent.push(t),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(200);
      expect(sent.join('|')).toBe('hallo welt|noch eins');
      expect(hf.state.kind).toBe('listening');
      expect(hf.microphoneOpen).toBe(true);
      expect(log.maxOpen).toBe(1);
      hf.stop('tap');
      expect(log.openNow).toBe(0);
    });

    await it('closes the microphone only while speaking and reopens it when quiet', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a', endpoint: true }], [{ text: 'b', endpoint: true }]]);
      let release: () => void = () => {};
      const quiet = new Promise<void>((resolve) => (release = resolve));
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        whenQuiet: () => quiet,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(100);
      expect(hf.microphoneOpen).toBe(true);
      hf.speechStarted();
      expect(hf.state.kind).toBe('speaking');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
      await tick();
      expect(hf.microphoneOpen).toBe(false);
      release();
      await tick(100);
      expect(hf.state.kind).toBe('listening');
      expect(hf.microphoneOpen).toBe(true);
      expect(sent.join('|')).toBe('a|b');
      hf.stop('tap');
      expect(log.openNow).toBe(0);
    });

    await it('a tap while speaking listens at once, without waiting for the voice', async () => {
      const { engine, log } = fakeEngine([[], [{ text: 'dazwischen', endpoint: true }]]);
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        whenQuiet: () => new Promise<void>(() => {}),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(50);
      hf.speechStarted();
      expect(log.openNow).toBe(0);
      hf.interruptSpeech();
      await tick(100);
      expect(hf.state.kind).toBe('listening');
      expect(sent.join('|')).toBe('dazwischen');
      hf.stop('tap');
    });

    await it('speech that starts while not listening changes nothing', async () => {
      const { engine, log } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {} });
      hf.speechStarted();
      expect(hf.state.kind).toBe('idle');
      expect(log.opens).toBe(0);
    });

    await it('the silence timeout is paused while the agent is busy', async () => {
      const { engine, log } = fakeEngine([[]]);
      let busy = true;
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 1, busy: () => busy });
      void hf.start();
      await tick(400);
      expect(hf.state.kind).toBe('listening');
      expect(log.openNow).toBe(1);
      busy = false;
      await tick(400);
      expect(hf.state.kind).toBe('ended');
      expect(hf.state.kind === 'ended' && hf.state.reason).toBe('silence');
      expect(log.openNow).toBe(0);
    });

    await it('ends after the silence limit with nothing said and closes the microphone', async () => {
      const { engine, log } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 1 });
      void hf.start();
      await tick(400);
      expect(hf.state.kind).toBe('ended');
      expect(hf.microphoneOpen).toBe(false);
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

    await it('an exited agent ends the mode', async () => {
      const { engine, log } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      void hf.start();
      await tick();
      hf.agentGone();
      expect(hf.state.kind).toBe('ended');
      expect(log.openNow).toBe(0);
    });

    await it('reports the level of what it hears', async () => {
      const { engine } = fakeEngine([[]]);
      const levels: number[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        silenceSeconds: 600,
        onLevel: (l) => levels.push(l),
      });
      void hf.start();
      await tick(50);
      hf.stop('tap');
      expect(levels.length > 0).toBe(true);
      expect(levels[0]).toBe(0);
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
      expect(handsFreeView({ kind: 'speaking' })?.listening).toBe(false);
      expect(handsFreeView({ kind: 'speaking' })?.active).toBe(true);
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
