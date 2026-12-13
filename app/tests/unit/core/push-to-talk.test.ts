/**
 * Push to talk against a fake recorder and a fake transcriber: the state machine, the candidate
 * table per `voice` policy, the term list as phrases, and where dictated text lands. Nothing here
 * records or plays sound; the audio is synthetic zeros.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  ECHO_TAIL_MS,
  KEEP_WARM_MS,
  MICROPHONE_TIMEOUT_MS,
  TAP_MAX_MS,
  dictationInsertion,
  dictationOffered,
  dictationView,
  missSentence,
  pushToTalk,
  recognitionCandidates,
  recordingClock,
  termsToPhrases,
  type PcmAudio,
  type PushToTalkMiss,
  type PushToTalkState,
  type PushToTalkTimers,
  type RecognitionAvailability,
  type Recorder,
  type TranscribeOptions,
  type Transcriber,
} from '@lotsman/core';

function same(actual: unknown, expected: unknown): void {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

const audio = (seconds: number): PcmAudio => ({
  samples: new Float32Array(Math.round(16000 * seconds)),
  sampleRate: 16000,
});

function fakes(opts: { availability?: RecognitionAvailability; text?: string; seconds?: number } = {}) {
  const log = {
    starts: 0,
    stops: 0,
    cancels: 0,
    options: [] as (TranscribeOptions | undefined)[],
    inserted: [] as string[],
  };
  const recorder: Recorder = {
    start: async () => void log.starts++,
    stop: async () => (log.stops++, audio(opts.seconds ?? 0.5)),
    cancel: () => void log.cancels++,
  };
  const transcriber: Transcriber = {
    availability: async () => opts.availability ?? { kind: 'ready', local: true },
    transcribe: async (_input, options) => (
      log.options.push(options),
      { text: opts.text ?? ' hallo welt ', language: 'de-DE', engine: 'fake' }
    ),
  };
  return { log, recorder, transcriber };
}

/** A clock the test turns: `advance` runs what fell due, in order. */
function fakeTimers(): PushToTalkTimers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    set: (run, ms) => (due.set(next, { at: now + ms, run }), next++),
    clear: (handle) => void due.delete(handle as number),
    pending: () => due.size,
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now || !due.has(id)) continue;
        due.delete(id);
        timer.run();
      }
    },
  };
}

/** An engine that loads only when the test says so, and counts what it was asked. */
function slowEngine(text = 'hallo welt') {
  const log = { prepares: 0, unloads: 0, heard: [] as number[], events: [] as string[] };
  let loaded!: () => void;
  const ready = new Promise<void>((resolve) => (loaded = resolve));
  const recorder: Recorder = {
    start: async () => void log.events.push('capture'),
    stop: async () => audio(2),
    cancel: () => void log.events.push('capture dropped'),
  };
  const transcriber: Transcriber = {
    availability: async () => ({ kind: 'ready', local: true }),
    prepare: () => (log.prepares++, log.events.push('load'), ready),
    unload: () => void (log.unloads++, log.events.push('unload')),
    transcribe: async (input) => {
      await ready;
      log.heard.push(typeof input === 'string' ? -1 : input.samples.length);
      return { text, language: 'de-DE', engine: 'fake' };
    },
  };
  return { log, recorder, transcriber, loaded };
}

export default async function run(): Promise<void> {
  await describe('push to talk never ends a hold without a word', async () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    /** A push to talk whose misses and states are logged, over a recorder the test shapes. */
    const subject = (
      recorder: Partial<Recorder>,
      opts: { availability?: () => RecognitionAvailability; text?: string } = {},
    ) => {
      const timers = fakeTimers();
      const misses: PushToTalkMiss[] = [];
      const states: string[] = [];
      const texts: string[] = [];
      const ptt = pushToTalk({
        recorder: { start: async () => {}, stop: async () => audio(2), cancel: () => {}, ...recorder },
        transcriber: {
          availability: async () => opts.availability?.() ?? { kind: 'ready', local: true },
          transcribe: async () => ({ text: opts.text ?? 'hallo', language: 'de-DE', engine: 'fake' }),
        },
        voice: null,
        timers,
        onState: (state) => states.push(state.kind),
        onMiss: (miss) => misses.push(miss),
        onText: (text) => texts.push(text),
      });
      return { ptt, timers, misses, states, texts };
    };

    await it('a hold the microphone delivered nothing for says so', async () => {
      const { ptt, timers, misses, texts } = subject({ stop: async () => audio(0) });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      await ptt.release();
      same(misses, [{ kind: 'no-audio' }]);
      same(texts, []);
      expect(ptt.state.kind).toBe('idle');
    });

    await it('a hold with audio and no words says "nothing heard"', async () => {
      const { ptt, timers, misses } = subject({}, { text: '  ' });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      await ptt.release();
      same(misses, [{ kind: 'no-words' }]);
    });

    await it('a release inside the tap window stays silent: a slip of the finger is not a miss', async () => {
      const { ptt, timers, misses } = subject({ stop: async () => audio(0.05) });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS - 1);
      await ptt.release();
      same(misses, []);
    });

    await it('a hold on an engine that is not ready names the reason, and asks the engine again', async () => {
      let availability: RecognitionAvailability = { kind: 'unavailable', reason: 'the model is loading' };
      const { ptt, misses, texts } = subject({}, { availability: () => availability });
      await ptt.refresh();
      availability = { kind: 'ready', local: true };
      ptt.press();
      await ptt.release();
      same(misses, [{ kind: 'unavailable', reason: 'the model is loading' }]);
      // The stale answer did not stand: the press asked again, and the next hold records.
      await settle();
      expect(ptt.ready).toBe(true);
      ptt.press();
      await ptt.release();
      same(texts, ['hallo']);
    });

    await it('a refused press that turns out to be a tap says nothing', async () => {
      const { ptt, misses } = subject({}, { availability: () => ({ kind: 'unavailable', reason: 'x' }) });
      await ptt.refresh();
      ptt.press();
      ptt.cancel();
      await ptt.release();
      same(misses, []);
    });

    await it('a download says how far it is, and a hold made meanwhile says that nothing was recorded', async () => {
      let installed = false;
      let report!: (fraction: number) => void;
      let finish!: () => void;
      const misses: PushToTalkMiss[] = [];
      const seen: (number | undefined)[] = [];
      let started = 0;
      const ptt = pushToTalk({
        recorder: { start: async () => void started++, stop: async () => audio(2), cancel: () => {} },
        transcriber: {
          availability: async () =>
            installed
              ? { kind: 'ready', local: true }
              : { kind: 'needs-model', model: 'parakeet', bytes: 670e6 },
          install: (_signal, onProgress) =>
            new Promise<void>((resolve) => {
              report = (fraction) => onProgress?.(fraction);
              finish = () => {
                installed = true;
                resolve();
              };
            }),
          transcribe: async () => ({ text: 'hallo', language: 'de-DE', engine: 'fake' }),
        },
        voice: null,
        timers: fakeTimers(),
        onState: (state) => {
          if (state.kind === 'installing') seen.push(state.percent);
        },
        onMiss: (miss) => misses.push(miss),
        onText: () => {},
      });
      await ptt.refresh();
      const install = ptt.install();
      await settle();
      report(0.004);
      report(0.371);
      report(0.379);
      report(0.999);
      // One state per whole percent, and 100 only when everything has arrived.
      same(seen, [undefined, 0, 37, 99]);
      expect(dictationView(ptt.state, ptt.availability).status).toBe('Downloading speech model 99 %');
      // The button takes a press during the download: that press says why nothing is recorded.
      expect(dictationView(ptt.state, ptt.availability).explains).toBe(true);
      expect(ptt.downloading).toBe(true);
      expect(dictationView({ kind: 'installing' }, ptt.availability).status).toBe(
        'Downloading the speech model…',
      );

      ptt.press();
      await ptt.release();
      same(misses, [{ kind: 'installing' }]);
      expect(missSentence(misses[0]!)).toBe(
        'Nothing recorded: the one-time model download is still running.',
      );
      expect(started).toBe(0);
      expect(ptt.state.kind).toBe('installing');

      finish();
      await install;
      // A late report of the finished download changes nothing.
      report(0.5);
      expect(ptt.state.kind).toBe('idle');
      expect(ptt.ready).toBe(true);
    });

    await it('a metered connection is asked before the download, and a no downloads nothing', async () => {
      let installs = 0;
      let installed = false;
      let metered = true;
      const answers = [false, true];
      const asked: string[] = [];
      const ptt = pushToTalk({
        recorder: { start: async () => {}, stop: async () => audio(2), cancel: () => {} },
        transcriber: {
          availability: async () =>
            installed
              ? { kind: 'ready', local: true }
              : { kind: 'needs-model', model: 'parakeet', bytes: 670e6 },
          install: async () => {
            installs++;
            installed = true;
          },
          transcribe: async () => ({ text: 'hallo', language: 'de-DE', engine: 'fake' }),
        },
        voice: null,
        timers: fakeTimers(),
        downloadConsent: {
          metered: () => metered,
          confirm: async (notice) => {
            asked.push(notice.body);
            return answers.shift() ?? false;
          },
        },
        onText: () => {},
      });
      await ptt.refresh();
      // Two presses while the question is open ask once.
      const first = ptt.install();
      const second = ptt.install();
      await Promise.all([first, second]);
      expect(asked.length).toBe(1);
      expect(asked[0]!.includes('downloaded once')).toBe(true);
      expect(asked[0]!.includes('MB')).toBe(true);
      expect(installs).toBe(0);
      expect(ptt.state.kind).toBe('idle');
      expect(ptt.availability.kind).toBe('needs-model');

      await ptt.install();
      expect(asked.length).toBe(2);
      expect(installs).toBe(1);
      expect(ptt.ready).toBe(true);

      // Off a metered connection nobody is asked.
      installed = false;
      metered = false;
      await ptt.refresh();
      await ptt.install();
      expect(asked.length).toBe(2);
      expect(installs).toBe(2);
    });

    await it('a download that fails ends as an error with its reason, not as a download', async () => {
      // Asked again after the failure: an answer from during the download must not stand.
      let asked = 0;
      const ptt = pushToTalk({
        recorder: { start: async () => {}, stop: async () => audio(2), cancel: () => {} },
        transcriber: {
          availability: async () => {
            asked++;
            return { kind: 'needs-model', model: 'parakeet', bytes: 670e6 };
          },
          install: async (_signal, onProgress) => {
            onProgress?.(0.2);
            throw new Error('network gone');
          },
          transcribe: async () => ({ text: 'hallo', language: 'de-DE', engine: 'fake' }),
        },
        voice: null,
        timers: fakeTimers(),
        onText: () => {},
      });
      await ptt.refresh();
      await ptt.install();
      expect(asked).toBe(2);
      expect(ptt.downloading).toBe(false);
      const view = dictationView(ptt.state, ptt.availability);
      expect(view.status).toBe('Dictation failed: network gone');
      // The next press downloads again.
      expect(view.installs).toBe(true);
      expect(view.buttonEnabled).toBe(true);
    });

    await it('a press while the last recording is still decoded says so', async () => {
      let heard!: () => void;
      const timers = fakeTimers();
      const misses: PushToTalkMiss[] = [];
      const ptt = pushToTalk({
        recorder: { start: async () => {}, stop: async () => audio(2), cancel: () => {} },
        transcriber: {
          availability: async () => ({ kind: 'ready', local: true }),
          transcribe: () =>
            new Promise((resolve) => {
              heard = () => resolve({ text: 'hallo', language: 'de-DE', engine: 'fake' });
            }),
        },
        voice: null,
        timers,
        onMiss: (miss) => misses.push(miss),
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      const first = ptt.release();
      await settle();
      expect(ptt.state.kind).toBe('transcribing');
      ptt.press();
      await ptt.release();
      same(misses, [{ kind: 'busy' }]);
      heard();
      await first;
      expect(ptt.state.kind).toBe('done');
    });

    await it('a microphone that never opens ends as an error, and the next press records', async () => {
      let hang = true;
      const { ptt, timers, states, texts } = subject({
        start: () => (hang ? new Promise<void>(() => {}) : Promise.resolve()),
      });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      void ptt.release();
      await settle();
      // Released, and still waiting for a capture that will not come.
      expect(ptt.state.kind).toBe('transcribing');
      timers.advance(MICROPHONE_TIMEOUT_MS);
      same(ptt.state, { kind: 'error', message: 'The microphone did not start.' });
      expect(states.includes('error')).toBe(true);
      hang = false;
      ptt.press();
      await ptt.release();
      same(texts, ['hallo']);
    });

    await it('a microphone that opened in time is not failed by its bound later', async () => {
      const { ptt, timers } = subject({});
      await ptt.refresh();
      ptt.press();
      await settle();
      timers.advance(MICROPHONE_TIMEOUT_MS * 2);
      same(ptt.state, { kind: 'recording', held: true });
      await ptt.release();
      expect(ptt.state.kind).toBe('done');
    });

    await it('a capture that never hands over its buffer ends as an error', async () => {
      const { ptt, timers } = subject({ stop: () => new Promise<PcmAudio>(() => {}) });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      const released = ptt.release();
      await settle();
      timers.advance(MICROPHONE_TIMEOUT_MS);
      await released;
      same(ptt.state, { kind: 'error', message: 'The microphone did not answer.' });
    });

    await it('a hold the surface takes away says it was interrupted; before it is a hold, nothing', async () => {
      const { ptt, timers, misses } = subject({});
      await ptt.refresh();
      ptt.press();
      ptt.interrupt();
      same(misses, []);
      ptt.press();
      timers.advance(TAP_MAX_MS);
      ptt.interrupt();
      same(misses, [{ kind: 'interrupted' }]);
      expect(ptt.state.kind).toBe('cancelled');
    });

    await it('every miss has its own sentence', async () => {
      const sentences = [
        missSentence({ kind: 'no-audio' }),
        missSentence({ kind: 'no-words' }),
        missSentence({ kind: 'busy' }),
        missSentence({ kind: 'unavailable', reason: 'no model' }),
        missSentence({ kind: 'interrupted' }),
      ];
      expect(new Set(sentences).size).toBe(5);
      expect(sentences.every((sentence) => sentence.length > 0 && sentence.length <= 60)).toBe(true);
      expect(sentences[3]!.includes('no model')).toBe(true);
    });

    await it('an engine that is not available keeps its button pressable, so a press can say why', async () => {
      const v = dictationView({ kind: 'idle' }, { kind: 'unavailable', reason: 'not built yet' });
      expect(v.buttonEnabled).toBe(false);
      expect(v.explains).toBe(true);
      expect(dictationView({ kind: 'transcribing' }, { kind: 'ready', local: true }).explains).toBe(false);
    });
  });

  await describe('push to talk and a slow engine', async () => {
    await it('captures in the press itself, before the engine is asked to load', async () => {
      const { log, recorder, transcriber } = slowEngine();
      const timers = fakeTimers();
      const cues: string[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        onCapturing: () => cues.push(ptt.state.kind),
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      // Synchronously, inside the press: the microphone. No engine yet, and no cue before it is live.
      same(log.events, ['capture']);
      same(cues, []);
      expect(ptt.state.kind).toBe('recording');
      await Promise.resolve();
      await Promise.resolve();
      // The microphone is live, but the press may still be a tap: no cue, and nothing to see.
      same(cues, []);
      same(ptt.state, { kind: 'recording', held: false });
      timers.advance(TAP_MAX_MS - 1);
      expect(log.prepares).toBe(0);
      same(ptt.state, { kind: 'recording', held: false });
      timers.advance(1);
      same(log.events, ['capture', 'load']);
      // Past a tap's length: now it is a recording for the person, and the cue means "speak now".
      same(ptt.state, { kind: 'recording', held: true });
      same(cues, ['recording']);
      ptt.cancel();
    });

    await it('a tap shows no recording at any point: no held state, no cue, no model', async () => {
      const { log, recorder, transcriber } = slowEngine();
      const timers = fakeTimers();
      const cues: string[] = [];
      const seen: PushToTalkState[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        onState: (s) => seen.push(s),
        onCapturing: () => cues.push('tick'),
        onText: () => {},
      });
      await ptt.refresh();
      seen.length = 0;
      ptt.press();
      await Promise.resolve();
      await Promise.resolve();
      timers.advance(TAP_MAX_MS - 1);
      ptt.cancel();
      timers.advance(KEEP_WARM_MS * 2);
      await new Promise((resolve) => setTimeout(resolve, 5));
      same(seen, [{ kind: 'recording', held: false }, { kind: 'cancelled' }]);
      for (const state of seen) {
        const view = dictationView(state, { kind: 'ready', local: true }, 0.1);
        expect(view.recording).toBe(false);
        expect(view.status).toBe('');
      }
      same(cues, []);
      expect(log.prepares).toBe(0);
    });

    await it('the cue waits for the microphone when it opens after the tap window', async () => {
      const timers = fakeTimers();
      let opened!: () => void;
      const cues: string[] = [];
      const recorder: Recorder = {
        start: () => new Promise<void>((resolve) => (opened = resolve)),
        stop: async () => audio(2),
        cancel: () => {},
      };
      const ptt = pushToTalk({
        recorder,
        transcriber: slowEngine().transcriber,
        voice: null,
        timers,
        onCapturing: () => cues.push('tick'),
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      same(ptt.state, { kind: 'recording', held: true });
      same(cues, []);
      opened();
      await Promise.resolve();
      await Promise.resolve();
      same(cues, ['tick']);
      ptt.cancel();
    });

    await it('a release before the engine is ready waits, then delivers the whole recording', async () => {
      const { log, recorder, transcriber, loaded } = slowEngine();
      const timers = fakeTimers();
      const seen: string[] = [];
      const texts: string[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        onState: (s) => seen.push(s.kind),
        onText: (t) => texts.push(t),
      });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      const released = ptt.release();
      await new Promise((resolve) => setTimeout(resolve, 5));
      // Twice: the press, and the press that has become a hold.
      same(seen, ['recording', 'recording', 'transcribing']);
      same(texts, []);
      loaded();
      await released;
      same(seen, ['recording', 'recording', 'transcribing', 'done']);
      same(texts, ['hallo welt']);
      // Two seconds of audio from the first sample: nothing was cut for the load.
      same(log.heard, [32000]);
      expect(log.prepares).toBe(1);
    });

    await it('a release inside the tap window still loads and transcribes', async () => {
      const { log, recorder, transcriber, loaded } = slowEngine();
      const timers = fakeTimers();
      const texts: string[] = [];
      const ptt = pushToTalk({ recorder, transcriber, voice: null, timers, onText: (t) => texts.push(t) });
      await ptt.refresh();
      ptt.press();
      const released = ptt.release();
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(log.prepares).toBe(1);
      loaded();
      await released;
      same(texts, ['hallo welt']);
    });

    await it('a recording too short to decode loads nothing', async () => {
      const { log, recorder, transcriber } = slowEngine();
      const timers = fakeTimers();
      const ptt = pushToTalk({
        recorder: { ...recorder, stop: async () => audio(0.05) },
        transcriber,
        voice: null,
        timers,
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      expect(ptt.state.kind).toBe('idle');
      expect(log.prepares).toBe(0);
      expect(log.unloads).toBe(0);
    });

    await it('a tap is not a recording: nothing loads, nothing ticks, nothing is transcribed', async () => {
      const { log, recorder, transcriber } = slowEngine();
      const timers = fakeTimers();
      const texts: string[] = [];
      const cues: string[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        onCapturing: () => cues.push('tick'),
        onText: (t) => texts.push(t),
      });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS - 50);
      ptt.cancel();
      timers.advance(KEEP_WARM_MS * 2);
      await new Promise((resolve) => setTimeout(resolve, 5));
      same(log.events, ['capture', 'capture dropped']);
      same(cues, []);
      same(texts, []);
      expect(ptt.state.kind).toBe('cancelled');
      expect(timers.pending()).toBe(0);
    });

    await it('a cancelled hold drops the recording and gives the engine back after the rest', async () => {
      const { log, recorder, transcriber, loaded } = slowEngine();
      const timers = fakeTimers();
      const texts: string[] = [];
      const ptt = pushToTalk({ recorder, transcriber, voice: null, timers, onText: (t) => texts.push(t) });
      await ptt.refresh();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      ptt.cancel();
      loaded();
      timers.advance(KEEP_WARM_MS - 1);
      expect(log.unloads).toBe(0);
      timers.advance(1);
      same(log.events, ['capture', 'load', 'capture dropped', 'unload']);
      same(texts, []);
    });

    await it('keeps the engine for the next dictation and unloads it after the rest', async () => {
      const { log, recorder, transcriber, loaded } = slowEngine();
      const timers = fakeTimers();
      const ptt = pushToTalk({ recorder, transcriber, voice: null, timers, onText: () => {} });
      await ptt.refresh();
      loaded();
      ptt.press();
      timers.advance(TAP_MAX_MS);
      await ptt.release();
      timers.advance(KEEP_WARM_MS - 1);
      // A second dictation inside the rest: the unload is called off, not merely postponed by luck.
      ptt.press();
      timers.advance(KEEP_WARM_MS);
      expect(log.unloads).toBe(0);
      await ptt.release();
      timers.advance(KEEP_WARM_MS);
      expect(log.unloads).toBe(1);
      expect(timers.pending()).toBe(0);
    });

    await it('unloads at once when asked, and with keepWarmMs 0', async () => {
      const { log, recorder, transcriber, loaded } = slowEngine();
      const timers = fakeTimers();
      loaded();
      const ptt = pushToTalk({ recorder, transcriber, voice: null, timers, onText: () => {} });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      ptt.unload();
      ptt.unload();
      expect(log.unloads).toBe(1);
      expect(timers.pending()).toBe(0);

      const eager = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        keepWarmMs: 0,
        onText: () => {},
      });
      await eager.refresh();
      eager.press();
      await eager.release();
      expect(log.unloads).toBe(2);
    });

    await it('a cue that throws does not cost the recording', async () => {
      const { recorder, transcriber } = slowEngine();
      const timers = fakeTimers();
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        timers,
        onCapturing: () => {
          throw new Error('no motor');
        },
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      await new Promise((resolve) => setTimeout(resolve, 5));
      timers.advance(TAP_MAX_MS);
      same(ptt.state, { kind: 'recording', held: true });
      ptt.cancel();
    });
  });

  await describe('push to talk', async () => {
    await it('goes idle → recording → transcribing → done and hands the text over, trimmed', async () => {
      const { log, recorder, transcriber } = fakes();
      const seen: string[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: 'local-only',
        onState: (s: PushToTalkState) => seen.push(s.kind),
        onText: (t) => log.inserted.push(t),
      });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      same(seen, ['recording', 'transcribing', 'done']);
      same(log.inserted, ['hallo welt']);
    });

    await it('a press silences Lotsman first and cuts the echo from the recording', async () => {
      for (const audible of [true, false]) {
        const events: string[] = [];
        const heard: number[] = [];
        const recorder: Recorder = {
          start: async () => void events.push('start'),
          stop: async () => audio(1),
          cancel: () => {},
        };
        const transcriber: Transcriber = {
          availability: async () => ({ kind: 'ready', local: true }),
          transcribe: async (input) => (
            heard.push(typeof input === 'string' ? -1 : input.samples.length),
            { text: 'hallo', language: 'de-DE', engine: 'fake' }
          ),
        };
        const ptt = pushToTalk({
          recorder,
          transcriber,
          voice: null,
          silenceSpeech: () => (events.push('silence'), audible),
          onText: () => {},
        });
        await ptt.refresh();
        ptt.press();
        await ptt.release();
        same(events, ['silence', 'start']);
        same(heard, [audible ? 16000 - (16000 * ECHO_TAIL_MS) / 1000 : 16000]);
      }
    });

    await it('a throwing silenceSpeech still records', async () => {
      const { log, recorder, transcriber } = fakes();
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        silenceSpeech: () => {
          throw new Error('voice gone');
        },
        onText: (t) => log.inserted.push(t),
      });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      same(log.inserted, ['hallo welt']);
    });

    await it('treats empty audio and a tap as nothing, not an error', async () => {
      for (const seconds of [0, 0.02]) {
        const { log, recorder, transcriber } = fakes({ seconds });
        const ptt = pushToTalk({ recorder, transcriber, voice: null, onText: (t) => log.inserted.push(t) });
        await ptt.refresh();
        ptt.press();
        await ptt.release();
        expect(ptt.state.kind).toBe('idle');
        same(log.options, []);
        same(log.inserted, []);
      }
    });

    await it('treats an empty transcript as nothing', async () => {
      const { log, recorder, transcriber } = fakes({ text: '   ' });
      const ptt = pushToTalk({ recorder, transcriber, voice: null, onText: (t) => log.inserted.push(t) });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      expect(ptt.state.kind).toBe('idle');
      same(log.inserted, []);
    });

    await it('cancel drops the recording and inserts nothing', async () => {
      const { log, recorder, transcriber } = fakes();
      const ptt = pushToTalk({ recorder, transcriber, voice: null, onText: (t) => log.inserted.push(t) });
      await ptt.refresh();
      ptt.press();
      ptt.cancel();
      await ptt.release();
      expect(ptt.state.kind).toBe('cancelled');
      expect(log.cancels).toBe(1);
      same(log.inserted, []);
    });

    await it('cancel during transcription drops the late answer', async () => {
      const { log, recorder } = fakes();
      let finish: (() => void) | undefined;
      const transcriber: Transcriber = {
        availability: async () => ({ kind: 'ready', local: true }),
        transcribe: () =>
          new Promise(
            (resolve) => (finish = () => resolve({ text: 'spät', language: 'de', engine: 'fake' })),
          ),
      };
      const ptt = pushToTalk({ recorder, transcriber, voice: null, onText: (t) => log.inserted.push(t) });
      await ptt.refresh();
      ptt.press();
      const released = ptt.release();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      ptt.cancel();
      finish?.();
      await released;
      expect(ptt.state.kind).toBe('cancelled');
      same(log.inserted, []);
    });

    await it('does not record when the engine is unavailable or the policy is off for the cloud', async () => {
      const unavailable = fakes({ availability: { kind: 'unavailable', reason: 'no' } });
      const a = pushToTalk({
        recorder: unavailable.recorder,
        transcriber: unavailable.transcriber,
        voice: null,
        onText: () => {},
      });
      await a.refresh();
      a.press();
      expect(unavailable.log.starts).toBe(0);

      const cloud = fakes({ availability: { kind: 'ready', local: false } });
      const b = pushToTalk({
        recorder: cloud.recorder,
        transcriber: cloud.transcriber,
        voice: 'local-only',
        onText: () => {},
      });
      await b.refresh();
      expect(b.availability.kind).toBe('unavailable');
      b.press();
      expect(cloud.log.starts).toBe(0);
    });

    await it('passes the term list as phrases and the language', async () => {
      const { log, recorder, transcriber } = fakes();
      const ptt = pushToTalk({
        recorder,
        transcriber,
        voice: null,
        lang: 'de-DE',
        terms: () => ['Lotsman', 'lotsman'],
        onText: () => {},
      });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      expect(log.options[0]?.lang).toBe('de-DE');
      same(log.options[0]?.phrases, [{ phrase: 'Lotsman', boost: 5 }]);
    });
  });

  await describe('recognition candidates', async () => {
    const ids = (voice: Parameters<typeof recognitionCandidates>[0], filter = {}) =>
      recognitionCandidates(voice, filter).map((c) => c.id);

    await it('off leaves none, local-only leaves no cloud', async () => {
      same(ids('off'), []);
      expect(recognitionCandidates('local-only').every((c) => c.local)).toBe(true);
    });

    await it('lists the cloud last and only after agreement under any', async () => {
      expect(ids('any').includes('voxtral')).toBe(false);
      const agreed = ids('any', { cloudAgreed: true });
      expect(agreed[agreed.length - 1]).toBe('voxtral');
      expect(ids('local-only', { cloudAgreed: true }).includes('voxtral')).toBe(false);
    });

    await it('can skip the GPU class', async () => {
      expect(ids(null, { without: ['gpu'] }).includes('whisper-large-v3-turbo')).toBe(false);
    });

    await it('offers dictation only with a transcriber and a policy that is not off', async () => {
      const { transcriber } = fakes();
      expect(dictationOffered(transcriber, 'off')).toBe(false);
      expect(dictationOffered(undefined, null)).toBe(false);
      expect(dictationOffered(transcriber, 'local-only')).toBe(true);
    });
  });

  await describe('term list and insertion', async () => {
    await it('trims, drops blanks and case-insensitive duplicates', async () => {
      same(termsToPhrases([' Pascal ', '', 'pascal', 'GJS  Test']), [
        { phrase: 'Pascal', boost: 5 },
        { phrase: 'GJS Test', boost: 5 },
      ]);
    });

    await it('spaces dictated text only where needed', async () => {
      expect(dictationInsertion('', '', ' hi ')).toBe('hi');
      expect(dictationInsertion('Hallo', '', 'Welt')).toBe(' Welt');
      expect(dictationInsertion('Hallo ', 'x', 'Welt')).toBe('Welt ');
      expect(dictationInsertion('a', 'b', '  ')).toBe('');
    });
  });

  await describe('the dictation view', async () => {
    await it('says why the button is disabled', async () => {
      const v = dictationView({ kind: 'idle' }, { kind: 'unavailable', reason: 'not built yet' });
      expect(v.buttonEnabled).toBe(false);
      expect(v.tooltip).toBe('not built yet');
    });

    await it('names the model and size and routes the click to install', async () => {
      const v = dictationView({ kind: 'idle' }, { kind: 'needs-model', model: 'parakeet', bytes: 640e6 });
      expect(v.installs).toBe(true);
      expect(v.tooltip.includes('parakeet')).toBe(true);
      expect(v.tooltip.includes('640 MB')).toBe(true);
    });

    await it('shows recording once the press is a hold, and nothing before', async () => {
      const v = dictationView({ kind: 'recording', held: true }, { kind: 'ready', local: true });
      expect(v.recording).toBe(true);
      const early = dictationView({ kind: 'recording', held: false }, { kind: 'ready', local: true }, 0.1);
      same(early, dictationView({ kind: 'idle' }, { kind: 'ready', local: true }));
    });

    await it('carries the running time of the recording when the surface has a clock', async () => {
      expect(recordingClock(0)).toBe('0:00');
      expect(recordingClock(9.9)).toBe('0:09');
      expect(recordingClock(75)).toBe('1:15');
      const v = dictationView({ kind: 'recording', held: true }, { kind: 'ready', local: true }, 3.2);
      expect(v.status.includes('0:03')).toBe(true);
      // Released before the engine is ready: the same calm line as any transcription.
      const waiting = dictationView({ kind: 'transcribing' }, { kind: 'ready', local: true }, 3.2);
      expect(waiting.status.includes('0:03')).toBe(false);
      expect(waiting.buttonEnabled).toBe(false);
    });
  });
}
