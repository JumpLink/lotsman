/**
 * The dictation adapter over fake gjsify APIs: availability mapping, install, transcribe and the
 * recorder's buffering. No model, no microphone, no native typelib, no sound.
 */
import { describe, expect, it } from '@gjsify/unit';
import { pushToTalk, type Transcriber } from '@lotsman/core';

import {
  captureCue,
  DICTATION_SAMPLE_RATE,
  gjsifyConversation,
  gjsifyPcmSource,
  gjsifyRecorder,
  gjsifyTranscriber,
  joinFloat32,
  realDictation,
  shareTranscriber,
  utteranceRefiner,
  type MicrophoneSession,
  type ModelState,
  type RecognitionApi,
  type RecognitionSession,
  type StreamingApi,
} from '../../../src/frontends/gui/dictation-engine.ts';
import { ModelInstallError } from '../../../src/frontends/gui/model-install.ts';

function recognition(
  state: ModelState,
  backendOk = true,
): RecognitionApi & { installed: number; seen: unknown[] } {
  const api = {
    installed: 0,
    seen: [] as unknown[],
    backend: () => ({ ok: backendOk, detail: 'no sherpa' }),
    model: () => ({ id: 'parakeet-fake', bytes: 640_000_000 }),
    state: async () => state,
    install: async () => {
      api.installed += 1;
      return true;
    },
    transcribe: async (samples: Float32Array | string, options: unknown) => {
      api.seen.push({ samples, options });
      return { text: 'hallo welt', language: null, engine: 'fake/parakeet' };
    },
  };
  return api;
}

function floats(...values: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(values).buffer);
}

function session(chunks: Uint8Array[], synthetic = false): MicrophoneSession & { stopped: number } {
  const queue = [...chunks];
  let waiting: ((value: Uint8Array | null) => void) | null = null;
  const self = {
    synthetic,
    stopped: 0,
    start() {},
    read(): Promise<Uint8Array | null> {
      const next = queue.shift();
      if (next) return Promise.resolve(next);
      if (self.stopped > 0) return Promise.resolve(null);
      return new Promise((resolve) => {
        waiting = resolve;
      });
    },
    stop() {
      self.stopped += 1;
      waiting?.(null);
    },
  };
  return self;
}

export default async function run(): Promise<void> {
  await describe('the dictation adapter', async () => {
    await it('maps the model states to availability', async () => {
      expect((await gjsifyTranscriber(recognition('available')).availability()).kind).toBe('ready');
      const needs = await gjsifyTranscriber(recognition('downloadable')).availability();
      expect(needs.kind).toBe('needs-model');
      if (needs.kind === 'needs-model') {
        expect(needs.model).toBe('parakeet-fake');
        expect(needs.bytes).toBe(640_000_000);
      }
      expect((await gjsifyTranscriber(recognition('downloading')).availability()).kind).toBe('unavailable');
      expect((await gjsifyTranscriber(recognition('unavailable')).availability()).kind).toBe('unavailable');
    });

    await it('says why when the native backend is absent', async () => {
      const availability = await gjsifyTranscriber(recognition('available', false)).availability();
      expect(availability.kind).toBe('unavailable');
      if (availability.kind === 'unavailable') expect(availability.reason.includes('no sherpa')).toBe(true);
    });

    await it('installs through the api and fails loudly when it does not cache', async () => {
      const api = recognition('downloadable');
      await gjsifyTranscriber(api).install?.();
      expect(api.installed).toBe(1);
      const failing = { ...api, install: async () => false };
      let failed = false;
      try {
        await gjsifyTranscriber(failing).install?.();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    });

    await it('says why a download failed, and keeps an abort as it came', async () => {
      const api = recognition('downloadable');
      const refused = {
        ...api,
        install: async (): Promise<boolean> => {
          throw new ModelInstallError({ kind: 'http', status: 503 }, 'HTTP 503 from models.example');
        },
      };
      let message = '';
      try {
        await gjsifyTranscriber(refused).install?.();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.includes('503')).toBe(true);
      // The URL and the sizes are for the log, not for the line under the composer.
      expect(message.includes('models.example')).toBe(false);

      const aborted = {
        ...api,
        install: async (): Promise<boolean> => {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        },
      };
      let name = '';
      try {
        await gjsifyTranscriber(aborted).install?.();
      } catch (error) {
        name = (error as Error).name;
      }
      expect(name).toBe('AbortError');
    });

    await it('transcribes PCM at 16 kHz and falls back to the lang hint', async () => {
      const api = recognition('available');
      const samples = new Float32Array([0, 0.5]);
      const result = await gjsifyTranscriber(api).transcribe(
        { samples, sampleRate: 16_000 },
        { lang: 'de-DE' },
      );
      expect(result.text).toBe('hallo welt');
      expect(result.language).toBe('de-DE');
      expect(result.engine).toBe('fake/parakeet');
      expect((api.seen[0] as { samples: Float32Array }).samples).toBe(samples);
    });

    await it('refuses PCM at another rate', async () => {
      let failed = false;
      try {
        await gjsifyTranscriber(recognition('available')).transcribe({
          samples: new Float32Array(1),
          sampleRate: 44_100,
        });
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    });

    await it('joins misaligned chunks into whole samples', async () => {
      const all = floats(1, 2, 3);
      const joined = joinFloat32([all.subarray(0, 5), all.subarray(5, 11), all.subarray(11)]);
      expect(joined.length).toBe(3);
      expect(joined[2]).toBe(3);
      expect(joinFloat32([new Uint8Array(7)]).length).toBe(1);
    });

    await it('records until stop and returns the buffer', async () => {
      const mic = session([floats(0.25, 0.5), floats(0.75)]);
      const recorder = gjsifyRecorder({ open: () => mic });
      await recorder.start();
      const audio = await recorder.stop();
      expect(audio.sampleRate).toBe(16_000);
      expect(audio.samples.length).toBe(3);
      expect(audio.samples[2]).toBe(0.75);
      expect(mic.stopped).toBe(1);
    });

    await it('cancel discards, and is safe when idle', async () => {
      const mic = session([floats(1)]);
      const recorder = gjsifyRecorder({ open: () => mic });
      recorder.cancel();
      await recorder.start();
      recorder.cancel();
      expect(mic.stopped).toBe(1);
      expect((await recorder.stop()).samples.length).toBe(0);
    });

    await it('does not record a stand-in tone', async () => {
      const mic = session([], true);
      let failed = false;
      try {
        await gjsifyRecorder({ open: () => mic }).start();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
      expect(mic.stopped).toBe(1);
    });

    await it('runs hold → release → text through the whole port', async () => {
      const api = recognition('available');
      const recorder = gjsifyRecorder({
        open: () => session([floats(...Array.from({ length: 4000 }, () => 0.1))]),
      });
      const got: string[] = [];
      const ptt = pushToTalk({
        recorder,
        transcriber: gjsifyTranscriber(api),
        voice: 'local-only',
        onText: (t) => got.push(t),
      });
      await ptt.refresh();
      ptt.press();
      await ptt.release();
      expect(got.length).toBe(1);
      expect(got[0]).toBe('hallo welt');
    });

    await it('offers a clean unavailable when the packages do not load', async () => {
      const { transcriber } = await realDictation(async () => {
        throw new Error('typelib missing');
      });
      const availability = await transcriber.availability();
      expect(availability.kind).toBe('unavailable');
      if (availability.kind === 'unavailable')
        expect(availability.reason.includes('typelib missing')).toBe(true);
    });
    await it('the conversation source joins split samples and stops the device only once', async () => {
      const whole = floats(0.5, -0.5);
      const mic = session([whole.subarray(0, 3), whole.subarray(3)]);
      const source = gjsifyPcmSource({ open: () => mic });
      source.start();
      const first = await source.read();
      expect(first?.length).toBe(0);
      const second = await source.read();
      expect(second?.length).toBe(2);
      expect(second?.[1]).toBe(-0.5);
      source.stop();
      source.stop();
      expect(mic.stopped).toBe(1);
      expect(await source.read()).toBe(null);
    });

    await it('the conversation source refuses a synthetic device', async () => {
      const mic = session([], true);
      let message = '';
      try {
        gjsifyPcmSource({ open: () => mic }).start();
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message.length > 0).toBe(true);
      expect(mic.stopped).toBe(1);
    });

    await it('the conversation engine maps the streaming model state and opens no device until asked', async () => {
      let opened = 0;
      const streaming: StreamingApi = {
        backend: () => ({ ok: true, detail: '' }),
        model: () => ({ id: 'zipformer-fake', bytes: 68_000_000 }),
        state: async () => 'downloadable',
        install: async () => true,
        open: async () => ({
          accept: () => ({ text: '', endpoint: false }),
          finish: () => ({ text: '' }),
          close() {},
        }),
      };
      const engine = gjsifyConversation(streaming, {
        open: () => {
          opened += 1;
          return session([]);
        },
      });
      const availability = await engine.availability();
      expect(availability.kind).toBe('needs-model');
      expect(opened).toBe(0);
      engine.openSource();
      expect(opened).toBe(0);
    });
  });

  await describe('the engine that stays loaded', async () => {
    const noFrame = async (): Promise<void> => {};
    /** A host with sessions: counts loads, decodes and closes, and loads when the test says so. */
    function warm(): RecognitionApi & {
      log: string[];
      land(): void;
      fail(): void;
      seen: unknown[];
    } {
      const base = recognition('available');
      const log: string[] = [];
      const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
      let made = 0;
      return Object.assign(base, {
        log,
        land: () => waiting.shift()?.resolve(),
        fail: () => waiting.shift()?.reject(new Error('no memory')),
        session: (): RecognitionSession => {
          const id = ++made;
          return {
            name: `fake/session-${id}`,
            open: () => {
              log.push(`open ${id}`);
              return new Promise<void>((resolve, reject) => waiting.push({ resolve, reject }));
            },
            decode: (samples) => {
              log.push(`decode ${id}:${samples.length}`);
              return { text: 'warm', language: 'de' };
            },
            close: () => void log.push(`close ${id}`),
          };
        },
      });
    }
    const pcm = { samples: new Float32Array(1600), sampleRate: 16_000 };
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

    await it('loads once and decodes every recording on the same model', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      const preparing = t.prepare!();
      const first = t.transcribe(pcm);
      api.land();
      await preparing;
      const result = await first;
      expect(result.text).toBe('warm');
      expect(result.engine).toBe('fake/session-1');
      await t.transcribe(pcm);
      expect(api.log.join(', ')).toBe('open 1, decode 1:1600, decode 1:1600');
      // The package's own load-decode-free path was never taken.
      expect(api.seen.length).toBe(0);
    });

    await it('paints a frame between the load and the decode', async () => {
      const api = warm();
      const order: string[] = [];
      const t = gjsifyTranscriber(api, async () => void order.push(`frame after ${api.log.length} steps`));
      const heard = t.transcribe(pcm);
      api.land();
      await heard;
      expect(order.join()).toBe('frame after 1 steps');
      expect(api.log.join(', ')).toBe('open 1, decode 1:1600');
    });

    await it('unload closes the model, and the next recording loads it again', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      const preparing = t.prepare!();
      api.land();
      await preparing;
      t.unload!();
      t.unload!();
      await settle();
      expect(api.log.join(', ')).toBe('open 1, close 1');
      const heard = t.transcribe(pcm);
      api.land();
      await heard;
      expect(api.log.join(', ')).toBe('open 1, close 1, open 2, decode 2:1600');
    });

    await it('an unload during the load closes the model only once it has landed', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      void t.prepare!();
      t.unload!();
      await settle();
      expect(api.log.join(', ')).toBe('open 1');
      api.land();
      await settle();
      expect(api.log.join(', ')).toBe('open 1, close 1');
    });

    await it('a recording that waited on a model unloaded and landed takes a fresh one', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      void t.prepare!();
      t.unload!();
      api.land();
      await settle();
      const heard = t.transcribe(pcm);
      await settle();
      api.land();
      const result = await heard;
      expect(result.engine).toBe('fake/session-2');
      expect(api.log.join(', ')).toBe('open 1, close 1, open 2, decode 2:1600');
    });

    await it('a load wanted again before it landed is taken back: never two models at once', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      void t.prepare!();
      t.unload!();
      const heard = t.transcribe(pcm);
      await settle();
      expect(api.log.join(', ')).toBe('open 1');
      api.land();
      const result = await heard;
      expect(result.engine).toBe('fake/session-1');
      expect(api.log.join(', ')).toBe('open 1, decode 1:1600');
    });

    await it('a load that fails is reported by the recording and tried again by the next', async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      const heard = t.transcribe(pcm);
      api.fail();
      let message = '';
      try {
        await heard;
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message).toBe('no memory');
      const again = t.transcribe(pcm);
      api.land();
      expect((await again).text).toBe('warm');
    });

    await it("a file, and a host without sessions, go the package's own way", async () => {
      const api = warm();
      const t = gjsifyTranscriber(api, noFrame);
      await t.transcribe('/tmp/synthetic.wav');
      expect(api.seen.length).toBe(1);
      expect(api.log.length).toBe(0);
      const plain = recognition('available');
      const cold = gjsifyTranscriber(plain, noFrame);
      await cold.prepare!();
      cold.unload!();
      await cold.transcribe(pcm);
      expect(plain.seen.length).toBe(1);
    });

    await it('the recorder paints a frame before it opens the microphone', async () => {
      const order: string[] = [];
      const mic = session([floats(1)]);
      const recorder = gjsifyRecorder(
        { open: () => (order.push('open'), mic) },
        async () => void order.push('frame'),
      );
      await recorder.start();
      expect(order.join()).toBe('frame,open');
      await recorder.stop();
    });

    await it('a tap that ends before the frame opens no microphone at all', async () => {
      let opened = 0;
      let frame!: () => void;
      const recorder = gjsifyRecorder(
        { open: () => (opened++, session([])) },
        () => new Promise<void>((resolve) => (frame = resolve)),
      );
      const starting = recorder.start();
      recorder.cancel();
      frame();
      await starting;
      expect(opened).toBe(0);
    });

    await it('the capture cue stops asking a host that has no motor', async () => {
      let runs = 0;
      const cue = captureCue((onFailed) => {
        runs++;
        onFailed();
      });
      cue();
      cue();
      expect(runs).toBe(1);
      let throws = 0;
      const broken = captureCue(() => {
        throws++;
        throw new Error('no fbcli');
      });
      broken();
      broken();
      expect(throws).toBe(1);
    });
  });

  await describe('one offline model for push to talk and the conversation', async () => {
    function fakeTranscriber() {
      const log = { prepares: 0, unloads: 0, transcribes: 0 };
      const transcriber: Transcriber = {
        availability: async () => ({ kind: 'ready', local: true }),
        prepare: async () => void log.prepares++,
        unload: () => void log.unloads++,
        transcribe: async () => {
          log.transcribes++;
          return { text: ' Hallo, die Welt. ', language: 'de', engine: 'fake' };
        },
      };
      return { transcriber, log };
    }

    await it('gives the model back only when the last holder lets go', async () => {
      const { transcriber, log } = fakeTranscriber();
      const share = shareTranscriber(transcriber);
      const dictation = share();
      const conversation = share();
      await dictation.prepare?.();
      await conversation.prepare?.();
      // The mode switch: push to talk lets go after the conversation took hold.
      dictation.unload?.();
      expect(log.unloads).toBe(0);
      dictation.unload?.();
      expect(log.unloads).toBe(0);
      conversation.unload?.();
      expect(log.unloads).toBe(1);
      conversation.unload?.();
      expect(log.unloads).toBe(1);
    });

    await it('counts a transcription as a hold, so a later unload frees the model', async () => {
      const { transcriber, log } = fakeTranscriber();
      const dictation = shareTranscriber(transcriber)();
      dictation.unload?.();
      expect(log.unloads).toBe(0);
      await dictation.transcribe({ samples: new Float32Array(16), sampleRate: DICTATION_SAMPLE_RATE });
      dictation.unload?.();
      expect(log.unloads).toBe(1);
    });

    await it('the second hearing answers only once its model is loaded', async () => {
      const { transcriber, log } = fakeTranscriber();
      let loaded: () => void = () => {};
      transcriber.prepare = () => new Promise<void>((resolve) => (loaded = resolve));
      const refiner = utteranceRefiner(transcriber);
      const samples = new Float32Array(1600);
      refiner.prepare();
      let refused = '';
      await refiner.refine(samples).catch((error: Error) => (refused = error.message));
      // Still loading: the conversation sends the streaming text at once instead of waiting.
      expect(refused).toBe('the offline model is not loaded');
      expect(log.transcribes).toBe(0);
      loaded();
      await Promise.resolve();
      await Promise.resolve();
      expect(await refiner.refine(samples)).toBe(' Hallo, die Welt. ');
      refiner.release();
      expect(log.unloads).toBe(1);
      let after = '';
      await refiner.refine(samples).catch((error: Error) => (after = error.message));
      expect(after).toBe('the offline model is not loaded');
    });

    await it('a load that lands after the release does not arm the second hearing', async () => {
      const { transcriber } = fakeTranscriber();
      let loaded: () => void = () => {};
      transcriber.prepare = () => new Promise<void>((resolve) => (loaded = resolve));
      const refiner = utteranceRefiner(transcriber);
      refiner.prepare();
      refiner.release();
      loaded();
      await Promise.resolve();
      await Promise.resolve();
      let refused = false;
      await refiner.refine(new Float32Array(16)).catch(() => (refused = true));
      expect(refused).toBe(true);
    });

    await it('there is no second hearing over an engine that keeps nothing loaded', async () => {
      const { transcriber, log } = fakeTranscriber();
      delete (transcriber as { prepare?: unknown }).prepare;
      const refiner = utteranceRefiner(transcriber);
      refiner.prepare();
      await Promise.resolve();
      let refused = false;
      await refiner.refine(new Float32Array(16)).catch(() => (refused = true));
      expect(refused).toBe(true);
      expect(log.transcribes).toBe(0);
    });

    await it('the conversation engine carries the second hearing only when given one', async () => {
      const streaming = {
        backend: () => ({ ok: true, detail: '' }),
        model: () => ({ id: 'stream', bytes: 1 }),
        state: async () => 'available' as const,
        install: async () => true,
        open: async () => {
          throw new Error('not opened in this test');
        },
      };
      const microphone = { open: () => session([]) };
      const refiner = utteranceRefiner(fakeTranscriber().transcriber);
      expect(gjsifyConversation(streaming, microphone, null, refiner).refiner).toBe(refiner);
      expect('refiner' in gjsifyConversation(streaming, microphone, null)).toBe(false);
    });
  });
}
