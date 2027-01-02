/**
 * Hands-free conversation against a fake microphone and a fake streaming recogniser: the loop, the
 * rule that the microphone is open only while listening, and the late-bound `app.listen` switch.
 * No device opens and no sound is made; the chunks are scripted.
 */

import { describe, expect, it } from '@gjsify/unit';
import {
  ECHO_TAIL_MS,
  ENDING_WARNING_SECONDS,
  hearingProtocol,
  type HearingVendor,
  handsFree,
  handsFreeView,
  hostedConversationEngine,
  isTap,
  listenSwitch,
  TAP_MAX_MS,
  BARGE_IN_SPEECH_MS,
  bargeInDetector,
  COMMAND_QUIET_MS,
  WAIT_SECONDS,
  type HandsFree,
  type HandsFreeOptions,
  type ConversationEngine,
  type HandsFreeState,
  type EchoCancel,
  type RecognitionAvailability,
  type StreamingRecognizer,
  type UtteranceRefiner,
  type VoicePolicy,
} from '@lotsman/core';

/**
 * One scripted step per chunk of 0.1 s: what the recogniser reports for it, and the chunk's level
 * (RMS; default silence) for the barge-in rule.
 */
type Step = {
  text: string;
  endpoint?: boolean;
  endpointSource?: 'vad' | 'model' | 'turn';
  speechStart?: boolean;
  level?: number;
};

/**
 * An utterance that is said and then left alone for 1.8 s, then the endpoint: 19 chunks. (Longer
 * than the 1.5 s the default patience asks for; an endpoint is taken once that much calm has passed.)
 */
const ended = (text: string): Step[] => [
  ...Array.from({ length: 18 }, () => ({ text })),
  { text, endpoint: true },
];

/** A quiet room for `chunks` × 0.1 s. */
const silent = (chunks: number): Step[] => Array.from({ length: chunks }, () => ({ text: '' }));

/** Longer than any wait of the default patience (5 s after an unfinished fragment): the turn is over. */
const gap = (): Step[] => silent(40);

function fakeEngine(
  scripts: Step[][],
  availability: RecognitionAvailability = { kind: 'ready', local: true },
  echo?: { readonly opens: boolean | Promise<boolean> },
  /** `finish()` gives back the text of the utterance under way, as a real recogniser does. */
  finishes = false,
) {
  const log = {
    /** Scripted chunks read from a source so far: the test's audio clock. */
    reads: 0,
    echoOpens: 0,
    echoCloses: 0,
    opens: 0,
    closes: 0,
    openNow: 0,
    maxOpen: 0,
    installs: 0,
    endOfTurn: [] as number[],
    recognizerClosed: 0,
    /** Chunks handed to a recogniser: what was actually listened to. */
    accepts: 0,
  };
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
      let padding = 0;
      log.opens++;
      log.openNow++;
      log.maxOpen = Math.max(log.maxOpen, log.openNow);
      const chunk = new Float32Array(1600);
      return {
        start() {},
        async read() {
          await Promise.resolve();
          if (stopped || index >= script.length) {
            // A quiet room, but bounded: a test that forgets stop() ends as a stream end, not a hang
            // (an endless microtask loop would starve the main loop and the test timeout with it).
            return stopped || ++padding > 3000 ? null : chunk;
          }
          const level = script[index++]?.level ?? 0;
          log.reads++;
          return level === 0 ? chunk : new Float32Array(1600).fill(level);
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
    async openRecognizer(options): Promise<StreamingRecognizer> {
      log.endOfTurn.push(options.endOfTurnMs);
      // The prewarm call lands *before* its matching `openSource()` (that is the whole point of a
      // prewarm), so `listening - 1` is still the previous session at that moment. No source open
      // right now means this call is for the session about to start, i.e. `listening` itself; once a
      // session's source is open, a later call (a reopen) is for that same session, `listening - 1`.
      let session = log.openNow > 0 ? listening - 1 : listening;
      let index = 0;
      let last = '';
      return {
        accept: (samples) => {
          // Silence the loop adds to hurry the model is no chunk of the script.
          if (samples.length !== 1600) return { text: last, endpoint: false };
          log.accepts++;
          // One recogniser serves the whole conversation: a new microphone session is a new script.
          if (listening - 1 > session) {
            session = listening - 1;
            index = 0;
          }
          const step = scripts[session]?.[index++] ?? { text: '' };
          last = step.endpoint ? '' : step.text;
          return {
            text: step.text,
            endpoint: step.endpoint ?? false,
            ...(step.endpointSource ? { endpointSource: step.endpointSource } : {}),
            ...(step.speechStart ? { speechStart: true } : {}),
          };
        },
        finish: () => ({ text: finishes ? last : '' }),
        reset() {
          last = '';
        },
        close() {
          log.recognizerClosed++;
        },
      };
    },
  };
  if (echo) {
    let running = false;
    (engine as { echoCancel?: EchoCancel }).echoCancel = {
      async open() {
        log.echoOpens++;
        running = await echo.opens;
        return running;
      },
      get running() {
        return running;
      },
      close() {
        running = false;
        log.echoCloses++;
      },
    };
  }
  return { engine, log };
}

const tick = async (n = 40) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** Until a fragment is held, and no further: the wait itself is what the caller wants to act in. */
const waiting = async (hf: { readonly state: HandsFreeState }) => {
  for (let i = 0; i < 2000 && !(hf.state.kind === 'listening' && hf.state.waiting); i++)
    await Promise.resolve();
};

export default async function run(): Promise<void> {
  await describe('hands-free and a slow model', async () => {
    await it('hears what was said while the model was still loading, in order', async () => {
      // Each chunk carries its own number, so the test sees which ones reached the recogniser.
      const heard: number[] = [];
      let produced = 0;
      let stopped = false;
      let started = 0;
      let loaded!: (recognizer: StreamingRecognizer) => void;
      const engine: ConversationEngine = {
        sampleRate: 16000,
        engine: 'fake-stream',
        availability: async () => ({ kind: 'ready', local: true }),
        openSource: () => ({
          start: () => void started++,
          async read() {
            await Promise.resolve();
            return stopped || produced >= 12 ? null : new Float32Array(1600).fill(++produced);
          },
          stop: () => void (stopped = true),
        }),
        openRecognizer: () => new Promise<StreamingRecognizer>((resolve) => (loaded = resolve)),
      };
      const states: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onState: (s) => states.push(s.kind),
        onSend: () => {},
      });
      void hf.start();
      await tick(200);
      // The model is not there, and the microphone has run dry meanwhile: all twelve chunks are held.
      expect(started).toBe(1);
      expect(produced).toBe(12);
      expect(heard.length).toBe(0);
      expect(states.includes('listening')).toBe(false);
      loaded({
        accept: (chunk) => (heard.push(chunk[0] ?? 0), { text: '', endpoint: false }),
        finish: () => ({ text: '' }),
        reset() {},
        close() {},
      });
      await tick(200);
      expect(heard.join()).toBe('1,2,3,4,5,6,7,8,9,10,11,12');
      hf.stop('cancelled');
    });

    await it('a stop during the load closes the microphone that was already running', async () => {
      let stops = 0;
      let closed = 0;
      let loaded!: (recognizer: StreamingRecognizer) => void;
      const engine: ConversationEngine = {
        sampleRate: 16000,
        engine: 'fake-stream',
        availability: async () => ({ kind: 'ready', local: true }),
        openSource: () => ({
          start() {},
          read: () => new Promise<Float32Array | null>(() => {}),
          stop: () => void stops++,
        }),
        openRecognizer: () => new Promise<StreamingRecognizer>((resolve) => (loaded = resolve)),
      };
      const hf = handsFree({ engine, voice: null, silenceSeconds: 600, onSend: () => {} });
      void hf.start();
      await tick();
      hf.stop('cancelled');
      expect(stops > 0).toBe(true);
      loaded({
        accept: () => ({ text: '', endpoint: false }),
        finish: () => ({ text: '' }),
        reset() {},
        close: () => void closed++,
      });
      await tick();
      expect(closed).toBe(1);
    });
  });

  await describe('hands-free and a microphone that delivers nothing', async () => {
    const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    /** Far above a timer's jitter on a loaded phone; the capture is deaf this plus the grace later. */
    const DEAF_TEST_MS = 60;
    /** Sources in order: a deaf one never answers a read until it is stopped, a live one hums. */
    function engineOf(kinds: ('deaf' | 'live' | 'late')[], loadMs = 0) {
      const log = { opens: 0, stops: 0, accepted: 0 };
      const engine: ConversationEngine = {
        sampleRate: 16000,
        engine: 'fake-stream',
        availability: async () => ({ kind: 'ready', local: true }),
        openSource: () => {
          const kind = kinds[log.opens++] ?? 'deaf';
          let stopped = false;
          let release: (() => void) | null = null;
          let reads = 0;
          return {
            start() {},
            async read() {
              reads++;
              if (kind === 'deaf') await new Promise<void>((resolve) => (release = resolve));
              // Later than a capture may be silent, and inside the grace a stalled loop gets. Only the first:
              // every late one more is one more chance for a busy computer to miss the grace.
              else if (kind === 'late' && reads === 1) await pause(DEAF_TEST_MS + 15);
              else await pause(2);
              return stopped ? null : new Float32Array(1600);
            },
            stop() {
              if (stopped) return;
              stopped = true;
              log.stops++;
              release?.();
            },
          };
        },
        openRecognizer: async () => {
          if (loadMs > 0) await pause(loadMs);
          return {
            accept: () => (log.accepted++, { text: '', endpoint: false }),
            finish: () => ({ text: '' }),
            reset() {},
            close() {},
          };
        },
      };
      return { engine, log };
    }

    await it('stops saying it listens and opens the microphone again', async () => {
      const { engine, log } = engineOf(['deaf', 'live']);
      const shown: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onState: (state) => shown.push(`${state.kind}:${handsFreeView(state)?.listening === true}`),
        onSend: () => {},
      });
      void hf.start();
      await pause(20);
      // The model is loaded and the capture is open: nothing tells it from a quiet room yet.
      expect(hf.state.kind).toBe('listening');
      expect(log.accepted).toBe(0);
      await pause(400);
      expect(log.opens).toBe(2);
      expect(log.stops).toBe(1);
      expect(hf.state.kind).toBe('listening');
      expect(log.accepted > 0).toBe(true);
      // In between, the button and the line under the entry did not claim an open microphone.
      expect(shown.join(' ')).toBe('starting:false listening:true starting:false listening:true');
      expect(handsFreeView({ kind: 'starting', reopening: true })?.status).toBe('No sound. Opening again…');
      hf.stop('tap');
      expect(log.stops).toBe(2);
    });

    await it('fails with the reason when the reopened microphone is deaf too', async () => {
      const { engine, log } = engineOf(['deaf', 'deaf']);
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(600);
      expect(log.opens).toBe(2);
      expect(log.stops).toBe(2);
      expect(hf.active).toBe(false);
      expect(handsFreeView(hf.state)?.status).toBe('Conversation failed: The microphone delivers no sound.');
    });

    await it('gives a microphone that went deaf again after a moment no endless reopening', async () => {
      // What the deaf capture on the phone did: one chunk, then nothing.
      const { engine, log } = engineOf(['deaf', 'deaf', 'live']);
      let first = true;
      const open = engine.openSource.bind(engine);
      engine.openSource = () => {
        const source = open();
        if (log.opens !== 2) return source;
        return {
          ...source,
          read: () => (first ? ((first = false), Promise.resolve(new Float32Array(160))) : source.read()),
        };
      };
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(600);
      expect(log.opens).toBe(2);
      expect(hf.state.kind).toBe('error');
    });

    await it('never says it listens over a capture that fell silent while the model loaded', async () => {
      const { engine, log } = engineOf(['deaf', 'live'], 300);
      const shown: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onState: (state) => shown.push(`${state.kind}:${handsFreeView(state)?.listening === true}`),
        onSend: () => {},
      });
      void hf.start();
      await pause(500);
      expect(log.opens).toBe(2);
      expect(log.stops).toBe(1);
      expect(log.accepted > 0).toBe(true);
      expect(shown.join(' ')).toBe('starting:false starting:false listening:true');
      hf.stop('tap');
    });

    await it('does not take a read that is only late for a deaf microphone', async () => {
      // A main loop that stood still hands the chunk over a moment after the limit.
      const { engine, log } = engineOf(['late']);
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(400);
      expect(log.opens).toBe(1);
      expect(hf.state.kind).toBe('listening');
      expect(log.accepted > 0).toBe(true);
      hf.stop('tap');
    });

    await it('nor one that was due while the computer stood still for the load', async () => {
      const { engine, log } = engineOf(['late']);
      const hf = handsFree({
        engine: {
          ...engine,
          openRecognizer: async (options) => {
            // The microphone is open by then, and waits for its first chunk.
            await pause(20);
            const until = Date.now() + 3 * DEAF_TEST_MS;
            while (Date.now() < until);
            return engine.openRecognizer(options);
          },
        },
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(500);
      expect(log.opens).toBe(1);
      expect(log.accepted > 0).toBe(true);
      hf.stop('tap');
    });

    await it('nor one that was heard, and then the computer stood still again', async () => {
      const { engine, log } = engineOf(['late']);
      const open = engine.openSource.bind(engine);
      engine.openSource = () => {
        const source = open();
        let reads = 0;
        return {
          ...source,
          read: async () => {
            const first = reads++ === 0;
            const chunk = await source.read();
            // Longer than a capture may be silent, right after its first chunk and within the grace.
            if (first)
              setTimeout(() => {
                const until = Date.now() + 3 * DEAF_TEST_MS;
                while (Date.now() < until);
              }, 5);
            return chunk;
          },
        };
      };
      const hf = handsFree({
        engine: {
          ...engine,
          openRecognizer: async (options) => {
            await pause(20);
            const until = Date.now() + 3 * DEAF_TEST_MS;
            while (Date.now() < until);
            return engine.openRecognizer(options);
          },
        },
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(700);
      expect(log.opens).toBe(1);
      expect(log.accepted > 0).toBe(true);
      hf.stop('tap');
    });

    await it('nor one that came due with the end of the grace period', async () => {
      const { engine, log } = engineOf(['late']);
      const open = engine.openSource.bind(engine);
      engine.openSource = () => {
        const source = open();
        return {
          ...source,
          read: () => {
            // Stands still from the watchdog's first look until its second is overdue; the chunk is due in between.
            setTimeout(() => {
              const until = Date.now() + 2 * DEAF_TEST_MS;
              while (Date.now() < until);
            }, DEAF_TEST_MS + 5);
            return source.read();
          },
        };
      };
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 0,
        deafMs: DEAF_TEST_MS,
        onSend: () => {},
      });
      void hf.start();
      await pause(700);
      expect(log.opens).toBe(1);
      expect(log.accepted > 0).toBe(true);
      hf.stop('tap');
    });
  });

  await describe('hands-free and the second hearing', async () => {
    /** A refiner that answers `heard` for every utterance and records what it was given. */
    function fakeRefiner(heard: (samples: Float32Array) => Promise<string> | string) {
      const log = { prepares: 0, releases: 0, samples: [] as number[] };
      const refiner: UtteranceRefiner = {
        prepare: () => void log.prepares++,
        refine: async (samples) => {
          log.samples.push(samples.length);
          return heard(samples);
        },
        release: () => void log.releases++,
      };
      return { refiner, log };
    }
    const quiet = (chunks: number): Step[] => Array.from({ length: chunks }, () => ({ text: '' }));

    await it('sends the better text of the utterance audio, not the streaming one', async () => {
      const { engine } = fakeEngine([
        [...quiet(30), ...ended('hallo the welt'), ...gap(), ...ended('noch one')],
      ]);
      const texts = ['Hallo, die Welt.', 'Noch eins.'];
      const { refiner, log } = fakeRefiner(() => texts.shift() ?? '');
      const sent: string[] = [];
      const partials: string[] = [];
      const hf = handsFree({
        engine: { ...engine, refiner },
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: (t) => sent.push(t),
        onState: (state) => {
          if (state.kind !== 'listening' || state.partial === '') return;
          if (partials[partials.length - 1] !== state.partial) partials.push(state.partial);
        },
      });
      void hf.start();
      await tick(400);
      expect(sent.join('|')).toBe('Hallo, die Welt.|Noch eins.');
      // The streaming words are still what the person sees while talking.
      expect(partials.join('|')).toBe('hallo the welt|noch one');
      // Each utterance: 2 s kept from before its first word, its 19 chunks less the one that
      // carried the word, and the 1.0 s it then waited for a continuation.
      expect(log.samples.join(',')).toBe(`${(20 + 18 + 10) * 1600},${(20 + 18 + 10) * 1600}`);
      hf.stop('tap');
    });

    await it('falls back to the streaming text when the second hearing fails or has nothing', async () => {
      const { engine } = fakeEngine([[...ended('erstens'), ...gap(), ...ended('zweitens')]]);
      let calls = 0;
      const { refiner } = fakeRefiner(() => {
        if (++calls === 1) throw new Error('model still loading');
        return '  ';
      });
      const sent: string[] = [];
      const hf = handsFree({
        engine: { ...engine, refiner },
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: (t) => sent.push(t),
      });
      void hf.start();
      await tick(400);
      expect(sent.join('|')).toBe('erstens|zweitens');
      expect(calls).toBe(2);
      hf.stop('tap');
    });

    await it('holds the better model for exactly the length of the conversation', async () => {
      const { engine } = fakeEngine([[...ended('hallo')], []]);
      const { refiner, log } = fakeRefiner(() => 'Hallo.');
      const hf = handsFree({
        engine: { ...engine, refiner },
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: () => {},
      });
      void hf.start();
      // Asked for at the tap, before anything else is awaited: its load is the longest.
      expect(log.prepares).toBe(1);
      await tick(200);
      expect(log.releases).toBe(0);
      hf.stop('tap');
      hf.stop('tap');
      expect(`${log.prepares}/${log.releases}`).toBe('1/1');
      void hf.start();
      await tick(20);
      hf.stop('cancelled');
      expect(`${log.prepares}/${log.releases}`).toBe('2/2');
    });

    await it('lets go of the better model when the mode cannot start', async () => {
      const { engine } = fakeEngine([[]], { kind: 'unavailable', reason: 'no backend' });
      const { refiner, log } = fakeRefiner(() => '');
      const hf = handsFree({ engine: { ...engine, refiner }, voice: 'local-only', onSend: () => {} });
      await hf.start();
      expect(hf.state.kind).toBe('error');
      expect(`${log.prepares}/${log.releases}`).toBe('1/1');
    });

    await it('acknowledges before the second hearing and sends a turn a stop overtook', async () => {
      const { engine } = fakeEngine([[...ended('hallo'), ...ended('nicht mehr')]]);
      const events: string[] = [];
      let answer: (text: string) => void = () => {};
      const { refiner } = fakeRefiner(() => {
        events.push('refine');
        return new Promise<string>((resolve) => (answer = resolve));
      });
      const hf = handsFree({
        engine: { ...engine, refiner },
        voice: 'local-only',
        silenceSeconds: 600,
        acknowledge: () => events.push('ack'),
        onSend: (t) => events.push(`send:${t}`),
      });
      void hf.start();
      await tick(200);
      expect(events.join('|')).toBe('ack|refine');
      hf.stop('tap');
      answer('Hallo.');
      await tick(200);
      // The turn was finished before the tap, so it is sent; nothing after it is.
      expect(events.join('|')).toBe('ack|refine|send:Hallo.');
      expect(hf.microphoneOpen).toBe(false);
    });
  });

  await describe('hands-free conversation', async () => {
    await it('sends each finished utterance and keeps the microphone open', async () => {
      const { engine, log } = fakeEngine([
        [{ text: 'hallo' }, ...ended('hallo welt'), ...gap(), ...ended('noch eins')],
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

    await it('acknowledges each finished turn, before onSend, and not an empty or cancelled one', async () => {
      const { engine } = fakeEngine([[...ended('hallo welt'), ...gap(), ...ended('noch eins')], []]);
      const events: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: (t) => events.push(`send:${t}`),
        acknowledge: (text) => events.push(`ack:${text}`),
      });
      void hf.start();
      await tick(200);
      expect(events.join('|')).toBe('ack:Mmh…|send:hallo welt|ack:Mmh…|send:noch eins');
      hf.stop('tap');
      const quiet: string[] = [];
      const idle = handsFree({
        engine: fakeEngine([[{ text: '' }, { text: '', endpoint: true }]]).engine,
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: () => {},
        acknowledge: (text) => quiet.push(text),
      });
      void idle.start();
      await tick(100);
      idle.stop('tap');
      expect(quiet.length).toBe(0);
    });

    await it('a throwing acknowledge does not cost the turn', async () => {
      const { engine } = fakeEngine([ended('hallo')]);
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: 'local-only',
        silenceSeconds: 600,
        onSend: (t) => sent.push(t),
        acknowledge: () => {
          throw new Error('no voice');
        },
      });
      void hf.start();
      await tick(100);
      hf.stop('tap');
      expect(sent.join('|')).toBe('hallo');
    });

    await it('hands the end-of-turn silence to the recogniser, never below 1200 ms', async () => {
      for (const [asked, given] of [
        [undefined, 1500],
        [2000, 2000],
        [300, 1200],
      ] as const) {
        const { engine, log } = fakeEngine([[{ text: 'a' }]]);
        const hf = handsFree({
          engine,
          voice: null,
          onSend: () => {},
          silenceSeconds: 600,
          ...(asked !== undefined ? { endOfTurnMs: asked } : {}),
        });
        void hf.start();
        await tick(50);
        expect(log.endOfTurn.join(',')).toBe(String(given));
        hf.stop('tap');
      }
    });

    await it('a detector endpoint ends the turn at once, with the final text', async () => {
      // The detector already waited the end-of-turn silence: no steady-text wait on top of it.
      const { engine } = fakeEngine([
        [{ text: 'hallo' }, { text: 'hallo welt', endpoint: true, endpointSource: 'vad' }],
      ]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await tick(100);
      expect(sent.join('|')).toBe('hallo welt');
      hf.stop('tap');
    });

    await it('a stop during the model load closes the microphone and the recogniser', async () => {
      const { engine, log } = fakeEngine([[{ text: 'x' }]]);
      let load: () => void = () => {};
      const loading = new Promise<void>((resolve) => (load = resolve));
      const open = engine.openRecognizer.bind(engine);
      engine.openRecognizer = async (options) => {
        await loading;
        return open(options);
      };
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      void hf.start();
      await tick(20);
      // `#listen` opens the source before it awaits the recogniser (prewarmed or not), so the
      // microphone is open while this load is still pending.
      expect(log.openNow).toBe(1);
      hf.stop('tap');
      load();
      await tick(40);
      // `stop()` closes the source at once; the recogniser this delayed load eventually hands back
      // is for a generation that no longer matches, so `#listen`'s own cleanup closes it once it
      // resolves — the same path a plain slow load always took, prewarmed or not.
      expect(log.openNow).toBe(0);
      expect(log.recognizerClosed).toBe(1);
      expect(hf.microphoneOpen).toBe(false);
    });

    await it('prewarms the recogniser alongside echo cancellation, before the microphone opens', async () => {
      let openEcho: (open: boolean) => void = () => {};
      const echoOpening = new Promise<boolean>((resolve) => (openEcho = resolve));
      const { engine, log } = fakeEngine([[{ text: 'x' }]], undefined, { opens: echoOpening });
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      void hf.start();
      await tick(5);
      // The recogniser load has already begun — racing the still-unresolved echo cancellation, not
      // waiting behind it — while the microphone itself stays shut: both are seconds-long on a phone
      // and neither depends on the other, which is the whole saving of starting them together.
      expect(log.endOfTurn.length).toBe(1);
      expect(log.opens).toBe(0);
      openEcho(true);
      await tick(40);
      expect(hf.state.kind).toBe('listening');
      expect(log.opens).toBe(1);
      // Exactly one recogniser for the one listening session: `#listen` consumed the prewarmed one
      // instead of opening a second, fresh one once the microphone was ready to start.
      expect(log.endOfTurn.length).toBe(1);
      hf.stop('tap');
    });

    await it('keeps one recogniser over all answers, and frees it when the conversation ends', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a' }], [{ text: 'b' }], [{ text: 'c' }]]);
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        whenQuiet: () => Promise.resolve(),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(40);
      for (let answer = 0; answer < 2; answer++) {
        hf.speechStarted();
        // The microphone is shut for the voice; the model stays loaded (2 s to load, 6 on a phone).
        expect(hf.microphoneOpen).toBe(false);
        expect(log.recognizerClosed).toBe(0);
        await tick(40);
        expect(hf.state.kind).toBe('listening');
      }
      expect(log.opens).toBe(3);
      expect(log.endOfTurn.length).toBe(1);
      hf.stop('tap');
      expect(log.recognizerClosed).toBe(1);
    });

    for (const [how, end] of [
      ['a tap', (hf: HandsFree) => hf.stop('tap')],
      ['an agent that exits', (hf: HandsFree) => hf.agentGone()],
    ] as const) {
      await it(`frees the recogniser that waits for the voice to end: ${how}`, async () => {
        const { engine, log } = fakeEngine([[{ text: 'a' }]]);
        const hf = handsFree({
          engine,
          voice: null,
          onSend: () => {},
          whenQuiet: () => new Promise<void>(() => {}),
          silenceSeconds: 600,
        });
        void hf.start();
        await tick(40);
        hf.speechStarted();
        expect(log.recognizerClosed).toBe(0);
        end(hf);
        expect(log.recognizerClosed).toBe(1);
        expect(log.openNow).toBe(0);
      });
    }

    await it('opens a new recogniser when the patience changed during the answer', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a' }], [{ text: 'b' }]]);
      let patience: 'short' | 'long' = 'short';
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        whenQuiet: () => Promise.resolve(),
        silenceSeconds: 600,
        patience: () => patience,
      });
      void hf.start();
      await tick(40);
      patience = 'long';
      hf.speechStarted();
      await tick(40);
      expect(log.endOfTurn.join()).toBe('1200,1800');
      expect(log.recognizerClosed).toBe(1);
      hf.stop('tap');
      expect(log.recognizerClosed).toBe(2);
    });

    await it('keeps no recogniser that cannot be emptied', async () => {
      const { engine, log } = fakeEngine([[{ text: 'a' }], [{ text: 'b' }]]);
      const open = engine.openRecognizer;
      (engine as { openRecognizer: typeof open }).openRecognizer = async (options) => {
        const { reset: _reset, ...without } = await open(options);
        return without;
      };
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        whenQuiet: () => Promise.resolve(),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(40);
      hf.speechStarted();
      expect(log.recognizerClosed).toBe(1);
      await tick(40);
      expect(log.endOfTurn.length).toBe(2);
      hf.stop('tap');
      expect(log.recognizerClosed).toBe(2);
    });

    await it('closes the microphone only while speaking and reopens it when quiet', async () => {
      const { engine, log } = fakeEngine([[...ended('a')], [...ended('b')]]);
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
      const { engine, log } = fakeEngine([[], [...ended('dazwischen')]]);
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

    await it('its own voice, heard without speechStarted, is dropped and never sent', async () => {
      // The 6T echo: the answer plays while the microphone is open, and the recogniser hears it.
      const { engine, log } = fakeEngine([
        [{ text: 'lotsman' }, { text: 'lotsman sagt' }, { text: 'lotsman sagt etwas' }, ...ended('x')],
        [...ended('ich')],
      ]);
      let voice = false;
      let release: () => void = () => {};
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        speaking: () => voice,
        whenQuiet: () => new Promise<void>((resolve) => (release = resolve)),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(10);
      voice = true;
      await tick(40);
      expect(hf.state.kind).toBe('speaking');
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
      voice = false;
      release();
      await tick(200);
      expect(hf.state.kind).toBe('listening');
      expect(sent.join('|')).toBe('ich');
      hf.stop('tap');
    });

    await it('a voice during the reload of the recogniser keeps the microphone shut', async () => {
      const { engine, log } = fakeEngine([[], [], [...ended('danach')]]);
      let load: () => void = () => {};
      const open = engine.openRecognizer.bind(engine);
      let loads = 0;
      engine.openRecognizer = async (options) => {
        // The second load (the reopen after the first voice) is slow, like the 6T's ten seconds.
        if (++loads === 2) await new Promise<void>((resolve) => (load = resolve));
        return open(options);
      };
      const quiet: (() => void)[] = [];
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        whenQuiet: () => new Promise<void>((resolve) => quiet.push(resolve)),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(20);
      hf.speechStarted();
      quiet.shift()!();
      await tick(20);
      // Reopening: the source is registered, the recogniser still loads, and the answer starts.
      hf.speechStarted();
      expect(hf.state.kind).toBe('speaking');
      expect(hf.microphoneOpen).toBe(false);
      load();
      await tick(40);
      expect(hf.microphoneOpen).toBe(false);
      expect(log.openNow).toBe(0);
      quiet.shift()!();
      await tick(200);
      expect(hf.state.kind).toBe('listening');
      expect(sent.join('|')).toBe('danach');
      hf.stop('tap');
    });

    await it('drops exactly the echo tail, in audio time', async () => {
      const { engine, log } = fakeEngine([[], []]);
      let chunksAfter = 0;
      const source = engine.openSource.bind(engine);
      let opened = 0;
      engine.openSource = () => {
        const s = source();
        if (++opened < 2) return s;
        return {
          ...s,
          read: async () => {
            const chunk = await s.read();
            if (chunk && chunksAfter < 10) chunksAfter++;
            if (chunksAfter >= 10) s.stop();
            return chunk;
          },
        };
      };
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        whenQuiet: () => Promise.resolve(),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(20);
      hf.speechStarted();
      const before = log.accepts;
      await tick(200);
      // Ten chunks of 0.1 s read after the voice: the first three (300 ms) are its echo.
      expect(chunksAfter).toBe(10);
      expect(log.accepts - before).toBe(10 - ECHO_TAIL_MS / 100);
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

    await it('speech, even below a full utterance, restarts the idle timer', async () => {
      const quiet = (n: number): Step[] => Array.from({ length: n }, () => ({ text: '' }));
      const { engine } = fakeEngine([[...quiet(7), ...ended('hm'), ...quiet(5)]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 1 });
      void hf.start();
      await tick(30);
      expect(hf.state.kind).toBe('listening');
      await tick(600);
      expect(hf.state.kind === 'ended' && hf.state.reason).toBe('silence');
      hf.stop('tap');
    });

    await it('warns only in the final window and speech cancels the warning', async () => {
      const quiet = (n: number): Step[] => Array.from({ length: n }, () => ({ text: '' }));
      const { engine } = fakeEngine([[...quiet(60), { text: 'ich' }]]);
      const seen: Array<number | undefined> = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        silenceSeconds: 8,
        onState: (state) => {
          if (state.kind === 'listening') seen.push(state.endsIn);
        },
      });
      void hf.start();
      await tick(30);
      expect(seen.some((v) => v !== undefined)).toBe(false);
      await tick(40);
      expect(seen.some((v) => v !== undefined && v <= ENDING_WARNING_SECONDS)).toBe(true);
      expect(hf.state.kind === 'listening' && hf.state.endsIn !== undefined).toBe(true);
      await tick(150);
      expect(hf.state.kind).toBe('listening');
      expect(hf.state.kind === 'listening' && hf.state.endsIn === undefined).toBe(true);
      hf.stop('tap');
    });

    await it('a tap on the view keeps it alive', async () => {
      const { engine } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 3 });
      void hf.start();
      await tick(30);
      hf.keepAlive();
      await tick(30);
      expect(hf.state.kind).toBe('listening');
      hf.stop('tap');
    });

    await it('a timeout of 0 never ends by silence', async () => {
      const { engine } = fakeEngine([[]]);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 0 });
      void hf.start();
      await tick(2000);
      expect(hf.state.kind).toBe('listening');
      hf.stop('tap');
    });

    await it('a pause shorter than the end-of-turn silence stays one utterance', async () => {
      // 0.8 s: the model reports an endpoint early; it is ignored until 1.8 s of calm have passed.
      const pause = (text: string, n: number): Step[] =>
        Array.from({ length: n }, () => ({ text, endpoint: true }));
      const { engine } = fakeEngine([
        [{ text: 'ich möchte' }, ...pause('ich möchte', 8), ...ended('ich möchte ein fenster')],
      ]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await tick(300);
      expect(sent.join('|')).toBe('ich möchte ein fenster');
      hf.stop('tap');
    });

    await it('a pause for thought inside a sentence does not split the message', async () => {
      // The owner's report of 2026-12-12: "Der Freihandmodus ist … an" arrived as two messages.
      const { engine } = fakeEngine([
        [...ended('Der Freihandmodus ist.'), ...silent(20), { text: '', speechStart: true }, ...ended('an.')],
      ]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await tick(400);
      expect(sent.join('|')).toBe('Der Freihandmodus ist an.');
      hf.stop('tap');
    });

    await it('a pause past the wait is a new turn', async () => {
      const { engine } = fakeEngine([[...ended('ich möchte'), ...gap(), ...ended('ein fenster')]]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await tick(400);
      expect(sent.join('|')).toBe('ich möchte|ein fenster');
      hf.stop('tap');
    });

    await it('sends a closed answer at its endpoint, a sentence after the wait its ending earns', async () => {
      // In chunks of 0.1 s after the 19 of the utterance: "ja" none, a whole sentence 1.0 s, one
      // that ends on "ist" 3.5 s.
      for (const [text, waited] of [
        ['ja', 0],
        ['stopp', 0],
        ['mach das licht an', 10],
        ['das fenster ist', 35],
      ] as const) {
        const { engine, log } = fakeEngine([[...ended(text)]]);
        const at: number[] = [];
        const hf = handsFree({
          engine,
          voice: null,
          onSend: () => at.push(log.accepts),
          silenceSeconds: 600,
        });
        void hf.start();
        await tick(400);
        hf.stop('cancelled');
        expect(at.join(',')).toBe(String(19 + waited));
      }
    });

    await it('what is said during the wait is appended, and the wait starts over', async () => {
      const { engine, log } = fakeEngine([
        [
          ...ended('ich möchte'),
          ...silent(30),
          ...ended('ein fenster und'),
          ...silent(30),
          ...ended('eine tür'),
          ...silent(60),
        ],
      ]);
      const sent: string[] = [];
      const at: number[] = [];
      const seen: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onSend: (t) => {
          sent.push(t);
          at.push(log.accepts);
        },
        onState: (state) => {
          if (state.kind !== 'listening') return;
          const line = `${state.waiting ? 'wait' : 'hear'}:${state.partial}`;
          if (seen[seen.length - 1] !== line) seen.push(line);
        },
      });
      void hf.start();
      await tick(600);
      hf.stop('cancelled');
      expect(sent.join('|')).toBe('ich möchte ein fenster und eine tür');
      // Each fragment waited from its own end: 3 s of the 3.5 s twice, then the full 1.0 s.
      expect(at.join(',')).toBe(String(19 + 30 + 19 + 30 + 19 + 10));
      expect(seen.join('|')).toBe(
        [
          'hear:',
          'hear:ich möchte',
          'wait:ich möchte',
          'hear:ich möchte',
          'hear:ich möchte ein fenster und',
          'wait:ich möchte ein fenster und',
          'hear:ich möchte ein fenster und',
          'hear:ich möchte ein fenster und eine tür',
          'wait:ich möchte ein fenster und eine tür',
          'hear:',
        ].join('|'),
      );
    });

    await it('a noise during the wait neither splits the message nor holds it for good', async () => {
      const noise: Step[] = [{ text: '', speechStart: true }, ...silent(9), { text: '', endpoint: true }];
      const { engine, log } = fakeEngine([
        [...ended('mach das licht an'), ...silent(5), ...noise, ...silent(60)],
      ]);
      const sent: string[] = [];
      const at: number[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onSend: (t) => {
          sent.push(t);
          at.push(log.accepts);
        },
      });
      void hf.start();
      await tick(400);
      hf.stop('cancelled');
      expect(sent.join('|')).toBe('mach das licht an');
      // The 1.0 s wait stood still for the 1.1 s of the noise and went on where it was.
      expect(at.join(',')).toBe(String(19 + 5 + 11 + 5));
    });

    await it('a voice with no words gives the wait back after three seconds', async () => {
      const { engine, log } = fakeEngine([
        [...ended('mach das licht an'), { text: '', speechStart: true }, ...silent(80)],
      ]);
      const at: number[] = [];
      const hf = handsFree({ engine, voice: null, onSend: () => at.push(log.accepts), silenceSeconds: 600 });
      void hf.start();
      await tick(400);
      hf.stop('cancelled');
      expect(at.join(',')).toBe(String(19 + 30 + 10));
    });

    await it('a tap sends what was waiting, a cancel drops it', async () => {
      for (const [reason, expected] of [
        ['tap', 'das fenster ist'],
        ['cancelled', ''],
        ['answer-stopped', ''],
      ] as const) {
        const { engine } = fakeEngine([[...ended('das fenster ist')]]);
        const sent: string[] = [];
        const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
        void hf.start();
        await waiting(hf);
        expect(hf.state.kind === 'listening' && hf.state.waiting).toBe(true);
        hf.stop(reason);
        await tick(50);
        expect(sent.join('|')).toBe(expected);
      }
    });

    await it('what was waiting goes out as it is when Lotsman starts to speak', async () => {
      const { engine } = fakeEngine([[...ended('das fenster ist')], [...ended('offen')]]);
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await waiting(hf);
      expect(sent.length).toBe(0);
      hf.speechStarted();
      expect(sent.join('|')).toBe('das fenster ist');
      await tick(400);
      // Said after the answer: its own message, not an appendix to the one already sent.
      expect(sent.join('|')).toBe('das fenster ist|offen');
      hf.stop('cancelled');
    });

    await it('asks the patience each time the microphone opens', async () => {
      let patience: 'short' | 'normal' | 'long' = 'short';
      const { engine, log } = fakeEngine([[...ended('das fenster ist'), ...silent(60)], []]);
      const at: number[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        patience: () => patience,
        onSend: () => at.push(log.accepts),
      });
      void hf.start();
      await tick(400);
      // Short: 1.8 s after an unfinished fragment.
      expect(at.join(',')).toBe(String(19 + 18));
      patience = 'long';
      hf.speechStarted();
      await tick(50);
      expect(log.endOfTurn.join(',')).toBe('1200,1800');
      hf.stop('cancelled');
    });

    await it('says in the bar that it waits, with what was said', async () => {
      expect(handsFreeView({ kind: 'listening', partial: 'das fenster ist', waiting: true })?.status).toBe(
        'Waiting… das fenster ist',
      );
      expect(handsFreeView({ kind: 'listening', partial: 'das fenster ist' })?.status).toBe(
        'das fenster ist',
      );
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
      const { engine, log } = fakeEngine([[...ended('a')]]);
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

    await it('asks before a download on a metered connection, and a no ends the start', async () => {
      let ready = false;
      const { engine, log } = fakeEngine([[...ended('a')]]);
      const wrapped: ConversationEngine = {
        ...engine,
        availability: async () =>
          ready ? { kind: 'ready', local: true } : { kind: 'needs-model', model: 'm', bytes: 300e6 },
        install: async () => {
          ready = true;
          log.installs++;
        },
      };
      const answers = [false, true];
      let asked = 0;
      const sent: string[] = [];
      const hf = handsFree({
        engine: wrapped,
        voice: null,
        onSend: (t) => sent.push(t),
        downloadConsent: {
          metered: () => true,
          confirm: async () => {
            asked++;
            return answers.shift() ?? false;
          },
        },
      });
      await hf.start();
      expect(asked).toBe(1);
      expect(log.installs).toBe(0);
      expect(log.opens).toBe(0);
      expect(hf.active).toBe(false);
      expect(hf.state.kind === 'ended' && hf.state.reason).toBe('cancelled');

      await hf.start();
      expect(asked).toBe(2);
      expect(log.installs).toBe(1);
      expect(sent.join('|')).toBe('a');
    });

    await it('takes the download question away when the start ends under it', async () => {
      const { engine, log } = fakeEngine([[]], { kind: 'needs-model', model: 'm', bytes: 300e6 });
      let answer!: (yes: boolean) => void;
      let dismissed = 0;
      const hf = handsFree({
        engine: { ...engine, install: async () => void log.installs++ },
        voice: null,
        onSend: () => {},
        downloadConsent: {
          metered: () => true,
          confirm: () =>
            new Promise<boolean>((resolve) => {
              answer = resolve;
            }),
          dismiss: () => {
            dismissed++;
            answer(false);
          },
        },
      });
      const start = hf.start();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(hf.state.kind).toBe('starting');
      hf.stop();
      expect(dismissed).toBe(1);
      await start;
      expect(log.installs).toBe(0);
      expect(hf.active).toBe(false);
      // With no question open, a stop dismisses nothing.
      hf.stop();
      expect(dismissed).toBe(1);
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

    await it('a stop during the reload of a recogniser without reset() leaks nothing', async () => {
      const { engine, log } = fakeEngine([[...ended('hallo welt')]]);
      const first = engine.openRecognizer.bind(engine);
      let opened = 0;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      engine.openRecognizer = async (options) => {
        const recognizer = await first(options);
        if (++opened > 1) await gate;
        const { reset: _reset, ...withoutReset } = recognizer;
        return withoutReset;
      };
      const hf = handsFree({ engine, voice: 'local-only', silenceSeconds: 600, onSend: () => {} });
      void hf.start();
      await tick(200);
      expect(opened).toBe(2);
      hf.stop('tap');
      release();
      await tick(50);
      expect(log.recognizerClosed).toBe(opened);
      expect(log.openNow).toBe(0);
    });

    await it('barge-in: talking over the echo-cancelled voice stops it and becomes the turn', async () => {
      // One listening throughout: chunks 3.. are Lotsman's voice, and from chunk 4 the person talks.
      const talk = { text: 'stopp', level: 0.1 };
      const { engine, log } = fakeEngine(
        [[{ text: '' }, { text: '' }, { text: '' }, talk, talk, talk, ...ended('stopp bitte')]],
        undefined,
        { opens: true },
      );
      let voice = true;
      let interrupts = 0;
      const states: string[] = [];
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        speaking: () => voice && log.reads >= 3,
        interruptVoice: () => {
          interrupts++;
          voice = false;
        },
        onState: (state) => states.push(state.kind),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(300);
      expect(hf.fullDuplex).toBe(true);
      expect(interrupts).toBe(1);
      expect(sent.join('|')).toBe('stopp bitte');
      expect(states.includes('speaking')).toBe(true);
      expect(hf.state.kind).toBe('listening');
      // The microphone never closed for the voice.
      expect(log.opens).toBe(1);
      expect(hf.microphoneOpen).toBe(true);
      hf.stop('tap');
      expect(log.echoCloses).toBe(1);
      expect(log.openNow).toBe(0);
    });

    await it('barge-in: a voice nobody talked over keeps the microphone open and drops its residue', async () => {
      // The canceller leaves a quiet residue the recogniser turns into words; it must not be sent.
      const residue = { text: 'lotsman sagt', level: 0.001 };
      const { engine, log } = fakeEngine(
        [[{ text: '' }, ...Array.from({ length: 6 }, () => residue), ...ended('ich')]],
        undefined,
        { opens: true },
      );
      let interrupts = 0;
      let duringVoice: { kind: string; mic: boolean; listening: boolean } | null = null;
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        speaking: () => {
          const on = log.reads >= 2 && log.reads <= 7;
          if (on && log.reads === 5) {
            const state = hf.state;
            duringVoice = {
              kind: state.kind,
              mic: hf.microphoneOpen,
              listening: state.kind === 'speaking' && state.listening === true,
            };
          }
          return on;
        },
        interruptVoice: () => void interrupts++,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(300);
      expect(JSON.stringify(duringVoice)).toBe(
        JSON.stringify({ kind: 'speaking', mic: true, listening: true }),
      );
      expect(interrupts).toBe(0);
      expect(sent.join('|')).toBe('ich');
      expect(log.opens).toBe(1);
      hf.stop('tap');
    });

    await it('barge-in: without echo cancellation the microphone shuts while speaking', async () => {
      const { engine, log } = fakeEngine([[{ text: '' }, { text: 'x', level: 0.2 }]], undefined, {
        opens: false,
      });
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        speaking: () => true,
        whenQuiet: () => new Promise<void>(() => {}),
        interruptVoice: () => {},
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(60);
      expect(log.echoOpens).toBe(1);
      expect(hf.fullDuplex).toBe(false);
      expect(hf.state.kind).toBe('speaking');
      expect(hf.microphoneOpen).toBe(false);
      hf.stop('tap');
      // Nothing was opened, so nothing is closed.
      expect(log.echoCloses).toBe(0);
    });

    await it('barge-in: a host that cannot silence the voice stays half duplex', async () => {
      const { engine } = fakeEngine([[{ text: '' }]], undefined, { opens: true });
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        speaking: () => false,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(40);
      expect(hf.fullDuplex).toBe(false);
      hf.speechStarted();
      expect(hf.microphoneOpen).toBe(false);
      hf.stop('tap');
    });

    await it('barge-in: a stop while the canceller loads closes it once it is up', async () => {
      let up: (ok: boolean) => void = () => {};
      const opens = new Promise<boolean>((resolve) => (up = resolve));
      const { engine, log } = fakeEngine([[]], undefined, { opens });
      const hf = handsFree({ engine, voice: null, onSend: () => {}, speaking: () => false });
      void hf.start();
      await tick(10);
      hf.stop('tap');
      up(true);
      await tick(20);
      expect(log.echoCloses).toBe(1);
      expect(log.opens).toBe(0);
      expect(hf.microphoneOpen).toBe(false);
    });

    await it('barge-in: a tap while the cancelled microphone hears the voice drops what it heard', async () => {
      const residue = { text: 'antwort', level: 0.001 };
      const { engine, log } = fakeEngine(
        [[{ text: '' }, residue, residue, residue, ...ended('frage')]],
        undefined,
        { opens: true },
      );
      let voice = true;
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        speaking: () => voice && log.reads >= 2,
        interruptVoice: () => {},
        silenceSeconds: 600,
      });
      void hf.start();
      // Run until the voice is being heard, then tap: the host silences it and calls interruptSpeech.
      for (let i = 0; i < 50 && log.reads < 3; i++) await tick(1);
      expect(hf.state.kind).toBe('speaking');
      voice = false;
      hf.interruptSpeech();
      expect(hf.state.kind).toBe('listening');
      await tick(300);
      expect(sent.join('|')).toBe('frage');
      expect(log.opens).toBe(1);
      hf.stop('tap');
    });

    await it('the barge-in rule needs level, length and words together', async () => {
      const chunk = (level: number, text = 'ja') => ({ level, ms: 100, text });
      const rule = bargeInDetector();
      const loudChunks = BARGE_IN_SPEECH_MS / 100;
      // Loud enough and long enough, but no words: a noise, not a turn.
      for (let i = 0; i < loudChunks + 2; i++) expect(rule.hear(chunk(0.2, ''))).toBe(false);
      expect(rule.hear(chunk(0.2))).toBe(true);
      // Words in a quiet residue never count.
      rule.reset();
      for (let i = 0; i < 20; i++) expect(rule.hear(chunk(0.001))).toBe(false);
      // A short burst, then a long gap: the count starts over.
      rule.reset();
      for (let i = 0; i < loudChunks - 1; i++) expect(rule.hear(chunk(0.2))).toBe(false);
      for (let i = 0; i < 3; i++) expect(rule.hear(chunk(0.001))).toBe(false);
      expect(rule.hear(chunk(0.2))).toBe(false);
      // Thresholds are the host's to tune.
      const tuned = bargeInDetector({ level: 0.5, speechMs: 100 });
      expect(tuned.hear(chunk(0.4))).toBe(false);
      expect(tuned.hear(chunk(0.6))).toBe(true);
      // And the recogniser's, from the next voice on: a service needs more of both (ADR 0069).
      const service = bargeInDetector();
      service.reset({ speechMs: 800, words: 2 });
      for (let i = 0; i < 7; i++) expect(service.hear(chunk(0.2, 'ja genau'))).toBe(false);
      expect(service.hear(chunk(0.2, 'ja.'))).toBe(false);
      expect(service.hear(chunk(0.2, 'ja, genau'))).toBe(true);
    });

    await it('a turn the recogniser ended by the words goes out at once, an open sentence too', async () => {
      const said: Step[] = [
        { text: 'das ist für' },
        { text: 'das ist für', endpoint: true, endpointSource: 'turn' },
      ];
      const { engine, log } = fakeEngine([[...said, ...gap()]]);
      const sent: Array<[string, number]> = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push([t, log.reads]),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(300);
      expect(JSON.stringify(sent)).toBe('[["das ist für",2]]');
      hf.stop('cancelled');
    });

    await it('words that were not sent when it breaks off are handed back', async () => {
      const { engine } = fakeEngine([[{ text: 'mach das' }, { text: 'mach das licht' }, { text: '' }]]);
      const open = engine.openRecognizer.bind(engine);
      let accepted = 0;
      const broken: ConversationEngine = {
        ...engine,
        openRecognizer: async (how) => {
          const recognizer = await open(how);
          return {
            ...recognizer,
            accept: (samples) => {
              if (++accepted > 2) throw new Error('no connection');
              return recognizer.accept(samples);
            },
          };
        },
      };
      const lost: string[] = [];
      const sent: string[] = [];
      const hf = handsFree({
        engine: broken,
        voice: null,
        onSend: (t) => sent.push(t),
        onLost: (t) => lost.push(t),
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(300);
      expect(lost.join('|')).toBe('mach das licht');
      expect(sent.length).toBe(0);
      expect(hf.state.kind).toBe('error');
      expect(hf.microphoneOpen).toBe(false);
    });

    await it('a service hears only where the profile lets it, and only while it is chosen', async () => {
      const { engine, log } = fakeEngine([[{ text: '' }], [{ text: '' }], [{ text: '' }]]);
      const requests: string[] = [];
      let chosen: HearingVendor | null = 'elbic';
      const asked: string[] = [];
      const both = hostedConversationEngine(engine, {
        protocol: (vendor) => hearingProtocol(vendor, 'http://127.0.0.1:1'),
        access: async (vendor) => (asked.push(vendor), { headers: {} }),
        open: ({ url }) => (requests.push(url), { send() {}, close() {} }),
        chosen: () => chosen,
      });
      const start = async (voice: VoicePolicy | null) => {
        const hf = handsFree({ engine: both.bind!({ voice }), voice, onSend: () => {}, silenceSeconds: 600 });
        void hf.start();
        await tick(100);
        const { service } = hf;
        hf.stop('cancelled');
        return service;
      };
      expect(await start('local-only')).toBe(null);
      expect(requests.length).toBe(0);
      expect(log.endOfTurn.length).toBe(1);
      expect(await start('any')).toBe('elbic');
      expect(requests.length).toBe(1);
      // The model of this device is not loaded for it.
      expect(log.endOfTurn.length).toBe(1);
      chosen = 'mistral';
      expect(await start(null)).toBe('Mistral');
      // Each time the one that is chosen, and no other.
      expect(asked.join()).toBe('elbic,mistral');
      chosen = null;
      expect(await start(null)).toBe(null);
      expect(requests.length).toBe(2);
    });

    await it('is starting in the tap itself, and a second tap during the load cancels it', async () => {
      const { engine, log } = fakeEngine([[{ text: 'x' }]]);
      let load: () => void = () => {};
      const loading = new Promise<void>((resolve) => (load = resolve));
      const open = engine.openRecognizer.bind(engine);
      let loads = 0;
      engine.openRecognizer = async (options) => {
        loads++;
        await loading;
        return open(options);
      };
      const seen: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: () => {},
        silenceSeconds: 600,
        onState: (state) => seen.push(state.kind),
      });
      hf.toggle();
      // Synchronously: the tap has its answer before anything loaded.
      expect(hf.state.kind).toBe('starting');
      expect(hf.active).toBe(true);
      expect(handsFreeView(hf.state)?.active).toBe(true);
      expect(handsFreeView(hf.state)?.listening).toBe(false);
      await tick(20);
      expect(hf.state.kind).toBe('starting');
      const loadsBefore = loads;
      hf.toggle();
      expect(hf.state.kind).toBe('ended');
      expect(hf.microphoneOpen).toBe(false);
      load();
      await tick(40);
      // The second tap ended this start; it did not begin another load beside it.
      expect(loads).toBe(loadsBefore);
      expect(log.openNow).toBe(0);
      expect(log.recognizerClosed).toBe(loadsBefore);
      expect(seen.join(' ')).toBe('starting ended');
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
      expect(handsFreeView({ kind: 'speaking', listening: true })?.listening).toBe(true);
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
  await describe('hands-free and its own voice, heard late', async () => {
    await it("a sentence spoken while the recogniser loaded is not the person's turn", async () => {
      // The microphone runs during the load and the clock with it: 0.1 s per chunk. Lotsman speaks
      // from chunk 3 to chunk 8 and is silent again before the model is there.
      const heard: number[] = [];
      let produced = 0;
      let opened = 0;
      let loaded!: (recognizer: StreamingRecognizer) => void;
      const engine: ConversationEngine = {
        sampleRate: 16000,
        engine: 'fake-stream',
        availability: async () => ({ kind: 'ready', local: true }),
        openSource: () => {
          const first = ++opened === 1;
          let stopped = false;
          return {
            start() {},
            async read() {
              await Promise.resolve();
              return !first || stopped || produced >= 12 ? null : new Float32Array(1600).fill(++produced);
            },
            stop: () => void (stopped = true),
          };
        },
        openRecognizer: () => new Promise<StreamingRecognizer>((resolve) => (loaded = resolve)),
      };
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onSend: (t) => sent.push(t),
        speaking: () => produced >= 3 && produced <= 8,
        now: () => produced * 100,
      });
      void hf.start();
      await tick(200);
      expect(produced).toBe(12);
      loaded({
        accept: (chunk) => (heard.push(chunk[0] ?? 0), { text: 'zu warten', endpoint: false }),
        finish: () => ({ text: heard.length > 0 ? 'zu warten' : '' }),
        reset() {},
        close() {},
      });
      await tick(200);
      // Asked "is it speaking now?" the answer is no, and all twelve chunks were the person's.
      expect(heard.length).toBe(0);
      expect(sent.length).toBe(0);
      hf.stop('cancelled');
    });

    await it('audio of the voice that is decoded after the voice ended is still the voice', async () => {
      // Full duplex, and the loop falls two seconds behind the microphone at chunk 2 (a decode next
      // to the synthesis). The voice sounds for chunks 2 to 4 by the clock of the loop; the audio it
      // is in reaches the recogniser until chunk 24.
      const residue = { text: 'zu warten', level: 0.001 };
      const { engine, log } = fakeEngine(
        [
          [
            { text: '' },
            ...Array.from({ length: 22 }, () => residue),
            { ...residue, endpoint: true },
            ...gap(),
            ...ended('ich'),
            ...gap(),
          ],
        ],
        undefined,
        { opens: true },
      );
      // The clock for the next chunk, set while the current one is decoded: no read ever waits.
      let clock = 100;
      let interrupts = 0;
      const sent: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        speaking: () => {
          const next = log.reads + 1;
          clock = next < 2 ? next * 100 : 2000 + next * 100;
          return log.reads >= 2 && log.reads <= 4;
        },
        interruptVoice: () => void interrupts++,
        now: () => clock,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(600);
      expect(interrupts).toBe(0);
      expect(sent.join('|')).toBe('ich');
      expect(log.opens).toBe(1);
      hf.stop('tap');
    });

    await it('an utterance that repeats what was just read aloud is dropped, and said', async () => {
      const { engine, log } = fakeEngine([
        [{ text: '' }],
        [...ended('ohne auf die Post zu warten.'), ...gap(), ...ended('ja genau'), ...gap()],
      ]);
      let release: () => void = () => {};
      const sent: string[] = [];
      const echoes: string[] = [];
      const acknowledged: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        onEcho: (t) => echoes.push(t),
        acknowledge: (t) => acknowledged.push(t),
        spoken: () => ['Du kannst jetzt senden, ohne auf die Pause zu warten.'],
        whenQuiet: () => new Promise<void>((resolve) => (release = resolve)),
        now: () => log.reads * 100,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(20);
      hf.speechStarted();
      release();
      await tick(900);
      expect(echoes.join('|')).toBe('ohne auf die Post zu warten.');
      expect(sent.join('|')).toBe('ja genau');
      // No "Mmh…" for its own voice either.
      expect(acknowledged.length).toBe(1);
      expect(hf.state.kind).toBe('listening');
      hf.stop('tap');
    });

    await it("the same words long after the voice are the person's", async () => {
      const { engine, log } = fakeEngine([
        [{ text: '' }],
        [...silent(60), ...ended('ohne auf die Pause zu warten'), ...gap()],
      ]);
      let release: () => void = () => {};
      const sent: string[] = [];
      const echoes: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        onEcho: (t) => echoes.push(t),
        spoken: () => ['Du kannst jetzt senden, ohne auf die Pause zu warten.'],
        whenQuiet: () => new Promise<void>((resolve) => (release = resolve)),
        now: () => log.reads * 100,
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(20);
      hf.speechStarted();
      release();
      await tick(900);
      expect(echoes.length).toBe(0);
      expect(sent.join('|')).toBe('ohne auf die Pause zu warten');
      hf.stop('tap');
    });

    await it('an echo during the wait leaves what the person said waiting', async () => {
      // The microphone reopened after the voice; its last words still come back, in the pause the
      // person makes in the middle of a sentence.
      const { engine } = fakeEngine([
        [{ text: '' }],
        [
          ...ended('Ich möchte, dass'),
          ...ended('Sicherheitsnetz dazu.'),
          ...ended('du das prüfst'),
          ...gap(),
        ],
      ]);
      const sent: string[] = [];
      const echoes: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        onEcho: (t) => echoes.push(t),
        spoken: () => ['Der Textvergleich kommt als Sicherheitsnetz dazu.'],
        silenceSeconds: 600,
      });
      void hf.start();
      await tick(20);
      hf.speechStarted();
      await tick(900);
      expect(echoes.join('|')).toBe('Sicherheitsnetz dazu.');
      expect(sent.join('|')).toBe('Ich möchte, dass du das prüfst');
      hf.stop('cancelled');
    });

    await it('an echo during the wait is not heard a second time either', async () => {
      const heardSamples = async (withEcho: boolean): Promise<{ samples: number[]; sent: string }> => {
        const { engine } = fakeEngine([
          [{ text: '' }],
          [
            ...ended('Ich möchte, dass'),
            ...(withEcho ? ended('Sicherheitsnetz dazu.') : []),
            ...ended('du das prüfst'),
            ...gap(),
          ],
        ]);
        const samples: number[] = [];
        const refiner: UtteranceRefiner = {
          prepare: () => {},
          refine: async (audio) => {
            samples.push(audio.length);
            return 'Ich möchte, dass du das prüfst.';
          },
          release: () => {},
        };
        const sent: string[] = [];
        const hf = handsFree({
          engine: { ...engine, refiner },
          voice: 'local-only',
          onSend: (t) => sent.push(t),
          spoken: () => ['Der Textvergleich kommt als Sicherheitsnetz dazu.'],
          silenceSeconds: 600,
        });
        void hf.start();
        await tick(20);
        hf.speechStarted();
        await tick(900);
        hf.stop('cancelled');
        return { samples, sent: sent.join('|') };
      };
      const clean = await heardSamples(false);
      const echoed = await heardSamples(true);
      expect(echoed.sent).toBe('Ich möchte, dass du das prüfst.');
      expect(echoed.samples.length).toBe(1);
      // The echo's 1.9 s are not in the audio the second hearing gets.
      expect(echoed.samples.join(',')).toBe(clean.samples.join(','));
    });

    await it('barge-in: loud residue that repeats the voice does not interrupt it, a person does', async () => {
      const run = async (text: string): Promise<{ interrupts: number; sent: string }> => {
        const loud = { text, level: 0.1 };
        const { engine, log } = fakeEngine(
          [[{ text: '' }, ...Array.from({ length: 6 }, () => loud), ...ended('ich'), ...gap()]],
          undefined,
          { opens: true },
        );
        let voice = true;
        let interrupts = 0;
        const sent: string[] = [];
        const hf = handsFree({
          engine,
          voice: null,
          onSend: (t) => sent.push(t),
          speaking: () => voice && log.reads >= 2 && log.reads <= 7,
          interruptVoice: () => {
            interrupts++;
            voice = false;
          },
          spoken: () => ['Du kannst senden, ohne auf die Pause zu warten.'],
          silenceSeconds: 600,
        });
        void hf.start();
        await tick(500);
        hf.stop('cancelled');
        return { interrupts, sent: sent.join('|') };
      };
      expect(JSON.stringify(await run('ohne auf die pause'))).toBe(
        JSON.stringify({ interrupts: 0, sent: 'ich' }),
      );
      expect((await run('moment mal')).interrupts).toBe(1);
    });
  });

  await describe('hands-free: "Stopp" and "Warte"', async () => {
    /** Said once and over: three loud chunks, then quiet; the model writes it down and ends nothing. */
    const word = (text: string, quiet = 6): Step[] => [
      ...Array.from({ length: 3 }, () => ({ text: '', level: 0.1 })),
      ...Array.from({ length: quiet }, () => ({ text })),
    ];
    const conversation = (script: Step[], options: Partial<HandsFreeOptions> = {}, echo = false) => {
      const { engine, log } = fakeEngine([script], undefined, echo ? { opens: true } : undefined);
      const events: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        // Audio time, so that "just after the voice" is a number of chunks.
        now: () => log.reads * 100,
        onSend: (text) => events.push(`sent ${text}`),
        onCommand: (command) => events.push(command) > 0,
        onWaitOver: () => events.push('wait over'),
        ...options,
      });
      return { hf, log, events };
    };

    await it('acts on the word before the pause of a sentence, and sends nothing', async () => {
      const { hf, log, events } = conversation([{ text: '' }, ...word('Stopp')]);
      void hf.start();
      await tick(400);
      expect(events.join()).toBe('stop');
      // Four chunks up to the end of the word, then the short quiet; the recogniser saw no endpoint.
      expect(log.reads * 100).toBe(400 + COMMAND_QUIET_MS);
      expect(hf.state.kind === 'listening' && hf.state.partial === '').toBe(true);
      hf.stop('cancelled');
    });

    await it('without onCommand the word is a message, as before', async () => {
      const { hf, events } = conversation([...ended('Stopp'), ...gap(), ...gap()], { onCommand: undefined });
      void hf.start();
      await tick(600);
      expect(events.join()).toBe('sent Stopp');
      hf.stop('cancelled');
    });

    await it('is a message when nothing runs that could stop', async () => {
      const { hf, events } = conversation(word('Stopp'), {
        onCommand: () => false,
      });
      void hf.start();
      await tick(400);
      expect(events.join()).toBe('sent Stopp');
      hf.stop('cancelled');
    });

    await it('does not cut a sentence that begins with the word', async () => {
      // Twelve loud chunks: more was said than the model has written down so far.
      const { hf, events } = conversation([
        ...Array.from({ length: 12 }, () => ({ text: '', level: 0.1 })),
        ...Array.from({ length: 9 }, () => ({ text: 'Stopp' })),
        ...ended('Stopp den Testlauf.'),
        ...gap(),
      ]);
      void hf.start();
      await tick(800);
      expect(events.join()).toBe('sent Stopp den Testlauf.');
      hf.stop('cancelled');
    });

    await it('a word too quiet to be measured waits for the recogniser, and still counts', async () => {
      const { hf, events } = conversation([...ended('Warte mal'), ...silent(5)]);
      void hf.start();
      await tick(400);
      expect(events.join()).toBe('wait');
      hf.stop('cancelled');
    });

    await it('"Warte" keeps the conversation open past the silence limit, up to its own', async () => {
      const { hf, log, events } = conversation(word('Warte'), { silenceSeconds: 5 });
      void hf.start();
      for (let i = 0; i < 400 && hf.active; i++) await tick(40);
      expect(events.join()).toBe('wait,wait over');
      expect(hf.state.kind === 'ended' && hf.state.reason).toBe('silence');
      // The wait, and after it the ordinary limit.
      const seconds = (log.accepts - 9) / 10;
      expect(seconds > WAIT_SECONDS && seconds < WAIT_SECONDS + 10).toBe(true);
    });

    await it('"Warte" is over with the next message, before it is sent', async () => {
      const { hf, events } = conversation([...word('Warte'), ...ended('Ja'), ...gap()]);
      void hf.start();
      await tick(800);
      expect(events.join()).toBe('wait,wait over,sent Ja');
      hf.stop('cancelled');
    });

    await it('"Warte" in the middle of a sentence keeps what was said, "Stopp" drops it', async () => {
      for (const [said, wanted] of [
        ['Warte', 'wait,wait over,sent Starte die Tests und dann den Bau.'],
        ['Stopp', 'sent dann den Bau.'],
      ] as const) {
        const { hf, events } = conversation([
          ...ended('Starte die Tests und'),
          ...word(said),
          // Longer than the longest grace: only the word can have kept it.
          ...silent(80),
          ...ended('dann den Bau.'),
          ...gap(),
        ]);
        void hf.start();
        await tick(1500);
        expect(events.join()).toBe(wanted);
        hf.stop('cancelled');
      }
    });

    await it('over the voice a short word silences it, and ends nothing else', async () => {
      let voice = true;
      const { hf, events } = conversation(
        [...silent(3), ...word('Stopp'), ...silent(20)],
        {
          speaking: () => voice,
          interruptVoice: () => {
            voice = false;
            events.push('silenced');
          },
          spoken: () => ['Drei Sitzungen laufen.'],
        },
        true,
      );
      void hf.start();
      await tick(800);
      // Not `stop`: the turn that runs is ended by a second one.
      expect(events.join()).toBe('silenced');
      expect(hf.state.kind).toBe('listening');
      hf.stop('cancelled');
    });

    await it('a sentence said over the voice comes without the words of the voice before it', async () => {
      let voice = true;
      const { hf, events } = conversation(
        [
          ...Array.from({ length: 5 }, () => ({ text: 'Drei Sitzungen', level: 0.001 })),
          ...Array.from({ length: 6 }, () => ({ text: 'Drei Sitzungen', level: 0.1 })),
          ...ended('Drei Sitzungen laufen. Nein, die andere.'),
          ...gap(),
        ],
        {
          speaking: () => voice,
          interruptVoice: () => (voice = false),
          spoken: () => ['Drei Sitzungen laufen.'],
        },
        true,
      );
      void hf.start();
      await tick(900);
      expect(events.join()).toBe('sent Nein, die andere.');
      hf.stop('cancelled');
    });

    await it('its own voice saying the word does nothing, neither over the voice nor just after it', async () => {
      const echoes: string[] = [];
      const own = { spoken: () => ['Sag einfach Stopp.'], onEcho: (text: string) => echoes.push(text) };
      // Over the voice: as loud as a person, and ending in the word.
      let interrupts = 0;
      const over = conversation(
        [...word('Sag einfach Stopp', 6), ...silent(30)],
        {
          ...own,
          speaking: () => over.log.reads <= 9,
          interruptVoice: () => void interrupts++,
        },
        true,
      );
      void over.hf.start();
      await tick(800);
      expect(interrupts).toBe(0);
      expect(over.events.join()).toBe('');
      over.hf.stop('cancelled');
      // The room's tail of it, heard after the voice.
      const after = conversation(
        [...silent(3), ...silent(4), ...word('Stopp')],
        { ...own, speaking: () => after.log.reads >= 1 && after.log.reads <= 3, interruptVoice: () => {} },
        true,
      );
      void after.hf.start();
      await tick(800);
      expect(after.events.join()).toBe('');
      expect(echoes.join()).toBe('Stopp');
      after.hf.stop('cancelled');
    });

    await it('the same word from a person a moment later counts', async () => {
      const { hf, log, events } = conversation(
        [...silent(16), ...word('Stopp')],
        {
          spoken: () => ['Sag einfach Stopp.'],
          speaking: () => log.reads >= 1 && log.reads <= 3,
          interruptVoice: () => {},
        },
        true,
      );
      void hf.start();
      await tick(800);
      expect(events.join()).toBe('stop');
      hf.stop('cancelled');
    });
  });

  await describe('hands-free: an answer to what Lotsman asked', async () => {
    /** The voice sounds for the first `voiceChunks`; `takes`: whether the word was for a question. */
    const heard = async (script: Step[], voiceChunks: number, echo: boolean, takes = true) => {
      const { engine, log } = fakeEngine([script], undefined, echo ? { opens: true } : undefined);
      const since: Array<number | null> = [];
      const events: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        now: () => log.reads * 100,
        speaking: () => log.reads >= 1 && log.reads <= voiceChunks,
        interruptVoice: () => {},
        acknowledge: () => events.push('mmh'),
        onHeard: (text, sinceVoiceMs) => {
          events.push(`heard ${text}`);
          since.push(sinceVoiceMs);
          return takes;
        },
        onSend: (text) => events.push(`sent ${text}`),
      });
      void hf.start();
      await tick(1200);
      const listening = hf.state.kind === 'listening' && hf.state.partial === '';
      hf.stop('cancelled');
      return { since, events, listening };
    };
    const loud = (chunks: number, text = ''): Step[] =>
      Array.from({ length: chunks }, () => ({ text, level: 0.1 }));

    await it('is no message, and says how long after the voice it began', async () => {
      // Voice up to 300 ms (the sample at 400 ms is the first to find it silent), quiet up to 1300 ms.
      const said = await heard([...silent(13), ...loud(3), ...ended('Ja.'), ...gap()], 3, true);
      expect(said.events.join()).toBe('heard Ja.');
      expect(said.since.join()).toBe('900');
      expect(said.listening).toBe(true);
    });

    await it('began before the voice ended: said so, whenever it is written down', async () => {
      const said = await heard(
        [...silent(2), ...loud(6), ...loud(2, 'Ja.'), ...ended('Ja.'), ...gap()],
        5,
        true,
      );
      expect(said.events[0]).toBe('heard Ja.');
      expect((said.since[0] ?? 0) < 0).toBe(true);
    });

    await it('too quiet to be heard beginning: as early as it can have been', async () => {
      const said = await heard([...silent(33), ...ended('Ja.'), ...gap()], 3, true);
      // Written down 3.5 s after the voice (the script stands still in its echo), and a text trails its
      // sound by up to 2 s.
      expect(said.since.join()).toBe('1500');
    });

    await it('goes out like any other when nothing was asked', async () => {
      const said = await heard([...ended('Ja.'), ...gap()], 0, false, false);
      expect(said.events.join()).toBe('heard Ja.,mmh,sent Ja.');
    });

    await it('a sentence in two parts counts from its first word', async () => {
      const said = await heard(
        [
          ...silent(5),
          ...loud(3),
          ...ended('Ja und'),
          ...loud(3),
          ...ended('zwar bald.'),
          ...gap(),
          ...gap(),
        ],
        0,
        false,
      );
      expect(said.events.join()).toBe('heard Ja und zwar bald.');
      expect((said.since[0] ?? 0) > 1e6).toBe(true);
    });
  });

  await describe('hands-free: whether somebody speaks', async () => {
    const sound = (chunks: number, text = ''): Step[] =>
      Array.from({ length: chunks }, () => ({ text, level: 0.1 }));

    await it('from the first sound, also before its text, and says when it was none', async () => {
      const seen: string[] = [];
      const { engine, log } = fakeEngine([
        [...sound(2), ...Array.from({ length: 40 }, () => ({ text: '' })), ...sound(2), ...sound(2, 'Ich')],
      ]);
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onSend: () => {},
        onLevel: () => seen.push(hf.hearing ? '+' : '-'),
        onHush: () => seen.push('hush'),
      });
      void hf.start();
      for (let i = 0; i < 4000 && log.reads < 46; i++) await Promise.resolve();
      const text = seen.slice(0, 48).join('');
      hf.stop('cancelled');
      // Asked before each chunk is looked at. A pause between two words is not the end of a sound.
      expect(/^-\++hush-+\++$/.test(text)).toBe(true);
      expect(hf.hearing).toBe(false);
    });

    await it('a noise that goes on is nobody', async () => {
      let hushes = 0;
      const { engine, log } = fakeEngine([sound(60)]);
      const hf = handsFree({
        engine,
        voice: null,
        silenceSeconds: 600,
        onSend: () => {},
        onHush: () => hushes++,
      });
      void hf.start();
      for (let i = 0; i < 4000 && log.reads < 50; i++) await Promise.resolve();
      expect(hushes).toBe(1);
      expect(hf.hearing).toBe(false);
      hf.stop('cancelled');
    });
  });

  await describe('hands-free: send while listening', async () => {
    await it('takes nothing while an utterance is already on its way out', async () => {
      // "ja" is a closed answer: sent at its endpoint, after the second hearing. Its text is still
      // in the recogniser meanwhile, and a Send in that moment must not send it again.
      const { engine } = fakeEngine([[...ended('ja'), ...gap()]], undefined, undefined, true);
      let release: (text: string) => void = () => {};
      let refining = false;
      const refiner: UtteranceRefiner = {
        prepare: () => {},
        refine: () =>
          new Promise<string>((resolve) => {
            refining = true;
            release = resolve;
          }),
        release: () => {},
      };
      const sent: string[] = [];
      const hf = handsFree({
        engine: { ...engine, refiner },
        voice: 'local-only',
        onSend: (t) => sent.push(t),
        silenceSeconds: 600,
      });
      void hf.start();
      for (let i = 0; i < 5000 && !refining; i++) await Promise.resolve();
      expect(refining).toBe(true);
      expect(hf.takePending()).toBe('');
      release('Ja.');
      await tick(50);
      expect(sent.join('|')).toBe('Ja.');
      hf.stop('tap');
    });

    await it('takes the words heard so far, tail included, and goes on listening', async () => {
      const { engine, log } = fakeEngine(
        [
          [
            ...Array.from({ length: 5 }, () => ({ text: 'schick das' })),
            ...silent(3),
            ...ended('und noch etwas'),
            ...gap(),
          ],
        ],
        undefined,
        undefined,
        true,
      );
      const sent: string[] = [];
      const acknowledged: string[] = [];
      const hf = handsFree({
        engine,
        voice: null,
        onSend: (t) => sent.push(t),
        acknowledge: (t) => acknowledged.push(t),
        silenceSeconds: 600,
      });
      void hf.start();
      for (let i = 0; i < 2000 && log.reads < 3; i++) await Promise.resolve();
      expect(hf.pending).toBe(true);
      expect(handsFreeView(hf.state)?.pending).toBe(true);
      expect(hf.takePending()).toBe('schick das');
      // Nothing was sent by the mode itself: the host sends what it took.
      expect(sent.length).toBe(0);
      expect(acknowledged.length).toBe(1);
      expect(hf.pending).toBe(false);
      expect(hf.state.kind).toBe('listening');
      expect(hf.microphoneOpen).toBe(true);
      expect(log.opens).toBe(1);
      await tick(900);
      // The rest of that utterance is not sent a second time; the next one is a message of its own.
      expect(sent.join('|')).toBe('und noch etwas');
      expect(hf.microphoneOpen).toBe(true);
      hf.stop('cancelled');
    });

    await it('takes a fragment that waits, and nothing is sent when its wait would have ended', async () => {
      const { engine } = fakeEngine(
        [[...ended('Der Freihandmodus ist'), ...gap(), ...gap()]],
        undefined,
        undefined,
        true,
      );
      const sent: string[] = [];
      const hf = handsFree({ engine, voice: null, onSend: (t) => sent.push(t), silenceSeconds: 600 });
      void hf.start();
      await waiting(hf);
      expect(hf.pending).toBe(true);
      expect(hf.takePending()).toBe('Der Freihandmodus ist');
      await tick(900);
      expect(sent.length).toBe(0);
      expect(hf.state.kind).toBe('listening');
      hf.stop('cancelled');
    });

    await it('joins the waiting fragment and the words said after it', async () => {
      const { engine, log } = fakeEngine(
        [
          [
            ...ended('Ich möchte, dass'),
            ...Array.from({ length: 6 }, () => ({ text: 'du das prüfst' })),
            ...gap(),
          ],
        ],
        undefined,
        undefined,
        true,
      );
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      void hf.start();
      for (let i = 0; i < 4000 && log.reads < 22; i++) await Promise.resolve();
      expect(hf.takePending()).toBe('Ich möchte, dass du das prüfst');
      hf.stop('cancelled');
    });

    await it('has nothing to take in silence, while starting, speaking or after the end', async () => {
      const { engine } = fakeEngine([silent(10)], undefined, undefined, true);
      const hf = handsFree({ engine, voice: null, onSend: () => {}, silenceSeconds: 600 });
      expect(hf.takePending()).toBe('');
      void hf.start();
      expect(hf.pending).toBe(false);
      expect(hf.takePending()).toBe('');
      await tick(60);
      expect(hf.state.kind).toBe('listening');
      expect(hf.pending).toBe(false);
      expect(hf.takePending()).toBe('');
      expect(handsFreeView(hf.state)?.pending).toBe(false);
      hf.speechStarted();
      expect(hf.takePending()).toBe('');
      hf.stop('tap');
      expect(hf.takePending()).toBe('');
    });
  });
}
