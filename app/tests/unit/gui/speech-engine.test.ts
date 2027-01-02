/** Engine selection: the real `@gjsify/speech-synthesis` when it has a voice, else a reason. Silent fakes only. */
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

import { describe, expect, it } from '@gjsify/unit';
import { speechAccess } from '@lotsman/core';

import {
  checkSpeechKey,
  elevenLabsVoices,
  gjsifyVoiceSetup,
  hostedStream,
  hostedSynthesize,
  pcmPlayer,
  realSpeech,
  spokenLanguage,
  voiceWarmth,
  withHostedSpeech,
  type FetchLike,
  type SynthesisModule,
  type SynthesisPackage,
} from '../../../src/frontends/gui/speech-engine.ts';
import { FAKE_KEY, fakeElevenLabs } from '../../support/fake-elevenlabs.ts';
import { FakeVoiceSetup, appSpeechFromHook } from '../../../src/frontends/gui/speech-hook.ts';

function fakeModule(voices: number, withSetup = false): SynthesisModule {
  return {
    speechSynthesis: {
      speak() {},
      cancel() {},
      speaking: false,
      getVoices: () => Array.from({ length: voices }, () => ({})),
    },
    SpeechSynthesisUtterance: class {
      constructor(readonly text: string) {}
    },
    ...(withSetup ? { voiceSetup: new FakeVoiceSetup(0) } : {}),
  };
}

interface PackageState {
  helper?: boolean;
  local?: string;
  spiel?: boolean;
  installOk?: boolean;
}

function fakePackage(state: PackageState): SynthesisPackage & { installs: number } {
  const pkg = {
    installs: 0,
    findSherpaHelper: () => (state.helper ? '/fake/gjsify-sherpa-tts' : null),
    synthesisModelAvailability: () => state.local ?? 'downloadable',
    installSynthesisModel: async (options: {
      onProgress?: (p: { received: number; total: number }) => void;
      signal?: AbortSignal;
    }) => {
      pkg.installs += 1;
      options.onProgress?.({ received: 50, total: 100 });
      return state.installOk ?? true;
    },
    hasSpeechSynthesisBackend: async () => state.spiel ?? false,
    describeSpeechSynthesisBackend: async () => 'none (absent): no libspiel',
    DEFAULT_SYNTHESIS_MODEL: 'piper-fake',
    SYNTHESIS_MODELS: [{ id: 'piper-fake', voiceName: 'Fake', files: [{ bytes: 60 }, { bytes: 40 }] }],
  };
  return pkg;
}

const ACCESS = speechAccess('elevenlabs', { key: FAKE_KEY });

export default async () => {
  await describe('gjsifyVoiceSetup', async () => {
    await it('is ready with the helper and the local voice, without asking Spiel', async () => {
      let asked = false;
      const pkg = fakePackage({ helper: true, local: 'available' });
      pkg.hasSpeechSynthesisBackend = async () => {
        asked = true;
        return false;
      };
      expect((await gjsifyVoiceSetup(pkg).availability()).kind).toBe('ready');
      expect(asked).toBe(false);
    });

    await it('is ready through Spiel without a local voice', async () => {
      const setup = gjsifyVoiceSetup(fakePackage({ helper: false, spiel: true }));
      expect((await setup.availability()).kind).toBe('ready');
    });

    await it('names the one download the local voice needs', async () => {
      const availability = await gjsifyVoiceSetup(fakePackage({ helper: true })).availability();
      expect(availability.kind).toBe('needs-voice');
      if (availability.kind === 'needs-voice') {
        expect(availability.voice).toBe('Fake');
        expect(availability.bytes).toBe(100);
      }
    });

    await it("is unavailable with the package's reason without helper and Spiel", async () => {
      const availability = await gjsifyVoiceSetup(fakePackage({ helper: false })).availability();
      expect(availability.kind).toBe('unavailable');
      if (availability.kind === 'unavailable') expect(availability.reason).toBe('none (absent): no libspiel');
    });

    await it('reports progress and rejects a failed download', async () => {
      const seen: Array<{ done: number; total: number | null }> = [];
      const ok = fakePackage({ helper: true });
      await gjsifyVoiceSetup(ok).install((p) => seen.push(p));
      expect(seen[0]).toStrictEqual({ done: 50, total: 100 });
      let failed = false;
      await gjsifyVoiceSetup(fakePackage({ helper: true, installOk: false }))
        .install(() => {})
        .catch(() => (failed = true));
      expect(failed).toBe(true);
    });

    await it('rejects with an AbortError when the signal aborted', async () => {
      const abort = new AbortController();
      abort.abort();
      let name = '';
      await gjsifyVoiceSetup(fakePackage({ helper: true, installOk: false }))
        .install(() => {}, abort.signal)
        .catch((error: Error) => (name = error.name));
      expect(name).toBe('AbortError');
    });
  });

  await describe('voiceWarmth', async () => {
    /** The package as it behaves: one helper, `speaking` some promise turns after `speak`. */
    function fakeHelper(backend = 'sherpa-onnx (local helper process, voice Fake)') {
      const log: string[] = [];
      const chats = { speaking: false, pending: false, speak() {}, cancel() {} };
      const pkg = {
        describeSpeechSynthesisBackend: async () => backend,
        speechSynthesis: chats,
        SpeechSynthesis: class {
          speaking = false;
          speak(utterance: { text: string }): void {
            log.push(`load${utterance.text}`);
            void Promise.resolve().then(() => (this.speaking = true));
          }
          cancel(): void {
            if (this.speaking) log.push('end');
            this.speaking = false;
          }
        },
        SpeechSynthesisUtterance: class {
          constructor(readonly text: string) {}
        },
      };
      return { warmth: voiceWarmth(pkg), log, chats };
    }
    const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

    await it('loads with an empty text and ends the process afterwards', async () => {
      const { warmth, log } = fakeHelper();
      warmth.prepare();
      await settled();
      expect(log.join()).toBe('load');
      warmth.release();
      await settled();
      expect(log.at(-1)).toBe('end');
    });

    await it('touches neither a voice in use nor another backend', async () => {
      const { warmth, log, chats } = fakeHelper();
      chats.speaking = true;
      warmth.prepare();
      warmth.release();
      await settled();
      expect(log.length).toBe(0);
      const spiel = fakeHelper('libspiel (gi://Spiel, system), 1 provider(s), 3 voice(s)');
      spiel.warmth.prepare();
      spiel.warmth.release();
      await settled();
      expect(spiel.log.length).toBe(0);
    });

    await it('a conversation that begins while the last one is given back keeps its voice', async () => {
      const { warmth, log } = fakeHelper();
      warmth.release();
      warmth.prepare();
      await settled();
      expect(log.join()).toBe('load');
    });
  });

  await describe('realSpeech', async () => {
    await it('is unavailable with a reason when the package is missing', async () => {
      const result = await realSpeech(async () => {
        throw new Error('Cannot find module');
      });
      expect(result.engine).toBe(undefined);
      expect(typeof result.unavailable).toBe('string');
    });

    await it('is unavailable when the engine lists no voice', async () => {
      const result = await realSpeech(async () => fakeModule(0));
      expect(result.engine).toBe(undefined);
      expect(typeof result.unavailable).toBe('string');
    });

    await it('uses the engine when it lists a voice', async () => {
      const result = await realSpeech(async () => fakeModule(1));
      expect(result.engine).not.toBe(undefined);
      expect(result.engine!.utterance('Hallo').text).toBe('Hallo');
    });

    await it("passes the engine's own voice setup on", async () => {
      const result = await realSpeech(async () => fakeModule(0, true));
      expect(result.setup).not.toBe(undefined);
      expect(result.unavailable).toBe(undefined);
    });
  });

  await describe('appSpeechFromHook', async () => {
    await it('offers nothing when off', async () => {
      expect(appSpeechFromHook(false, undefined)).toBe(undefined);
    });
    await it('offers the toggle insensitive for "unavailable"', async () => {
      const result = appSpeechFromHook(false, 'unavailable');
      expect(result?.engine).toBe(undefined);
      expect(typeof result?.unavailable).toBe('string');
    });
    await it('needs a fake download for "download"', async () => {
      const result = appSpeechFromHook(false, 'download');
      expect(result?.setup instanceof FakeVoiceSetup).toBe(true);
      const availability = await result!.setup!.availability();
      expect(availability.kind).toBe('needs-voice');
    });
  });

  await describe('hostedSynthesize', async () => {
    const pocket = { provider: 'pocket' as const, url: 'http://pocket.test' };
    await it('posts the sentence and turns Pocket PCM into WAV', async () => {
      const calls: Array<{ url: string; body: string }> = [];
      const fetchFn: FetchLike = async (url, init) => {
        calls.push({ url, body: init.body ?? '' });
        return {
          status: 200,
          headers: { get: (name) => (name === 'x-sample-rate' ? '24000' : 'application/octet-stream') },
          arrayBuffer: async () => new Uint8Array([0, 0, 1, 0]).buffer,
        };
      };
      const wav = await hostedSynthesize(fetchFn, async () => null)(
        pocket,
        'Hallo.',
        new AbortController().signal,
      );
      expect(calls[0]!.url).toBe('http://pocket.test/tts');
      expect(JSON.parse(calls[0]!.body).text).toBe('Hallo.');
      expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
    });
    await it('gives up on a server that does not answer', async () => {
      const fetchFn: FetchLike = (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      let message = '';
      try {
        await hostedSynthesize(fetchFn, async () => null, 5)(pocket, 'Hallo.', new AbortController().signal);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.includes('in time')).toBe(true);
    });
  });

  await describe('hostedSynthesize against a local HTTP server', async () => {
    await it('speaks Pocket over real HTTP: PCM in, WAV out, 503 named', async () => {
      const seen: string[] = [];
      let busy = false;
      const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk: Uint8Array | string) => (body += chunk.toString()));
        request.on('end', () => {
          seen.push(`${request.method} ${request.url} ${body}`);
          if (busy) {
            response.writeHead(503);
            response.end();
            return;
          }
          response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Sample-Rate': '16000' });
          response.end(Buffer.from([1, 0, 2, 0]));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      try {
        const { port } = server.address() as { port: number };
        const settings = { provider: 'pocket' as const, url: `http://127.0.0.1:${port}` };
        const synthesize = hostedSynthesize(
          (url, init) => fetch(url, init),
          async () => null,
        );
        const wav = await synthesize(settings, 'Hallo.', new AbortController().signal);
        expect(seen[0]).toBe('POST /tts {"text":"Hallo."}');
        expect(wav.length).toBe(48);
        expect(new DataView(wav.buffer, wav.byteOffset).getUint32(24, true)).toBe(16000);
        busy = true;
        let message = '';
        try {
          await synthesize(settings, 'Zwei.', new AbortController().signal);
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message.includes('busy')).toBe(true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  await describe('ElevenLabs against a local stand-in', async () => {
    const settings = { provider: 'elevenlabs' as const, voice: 'v1' };
    /** Every request to the service goes to the stand-in. */
    const to =
      (url: string): FetchLike =>
      (asked, init) =>
        fetch(asked.replace('https://api.elevenlabs.io', url), init);
    const limits = { secondAfterMs: 150, firstWithinMs: 600, nextWithinMs: 300 };
    const read = async (pieces: AsyncIterable<Uint8Array>): Promise<{ bytes: number; firstMs: number }> => {
      const from = Date.now();
      let firstMs = 0;
      let bytes = 0;
      for await (const piece of pieces) {
        if (bytes === 0) firstMs = Date.now() - from;
        bytes += piece.length;
      }
      return { bytes, firstMs };
    };
    const none = new AbortController().signal;

    await it('hands over the audio while it still arrives', async () => {
      const fake = await fakeElevenLabs();
      try {
        Object.assign(fake.speech, { msPerCharacter: 20, pieceMs: 40, pace: 1 });
        const stream = hostedStream(to(fake.url), async () => ACCESS, limits, 'de');
        const from = Date.now();
        const { bytes, firstMs } = await read(stream(settings, 'Zwanzig Zeichen hier', {}, none));
        expect(bytes).toBe(400 * 48);
        expect(firstMs < (Date.now() - from) / 2).toBe(true);
        expect(fake.said.length).toBe(1);
        expect(fake.said[0]?.body['language_code']).toBe('de');
      } finally {
        await fake.close();
      }
    });

    await it('asks a second time when the first answer does not come', async () => {
      const fake = await fakeElevenLabs();
      try {
        fake.speech.firstMs = (request) => (request === 0 ? null : 5);
        const stream = hostedStream(to(fake.url), async () => ACCESS, limits);
        const { bytes, firstMs } = await read(stream(settings, 'Hallo.', {}, none));
        expect(bytes > 0 && firstMs >= 145).toBe(true);
        expect(fake.said.length).toBe(2);
      } finally {
        await fake.close();
      }
    });

    await it('fails in plain words when the service refuses, breaks off or is not there', async () => {
      const fake = await fakeElevenLabs();
      const problem = async (key: string, url = fake.url): Promise<string> =>
        read(
          hostedStream(to(url), async () => speechAccess('elevenlabs', { key }), limits)(
            settings,
            'Hallo. '.repeat(20),
            {},
            none,
          ),
        ).then(
          () => 'nothing',
          (error: Error) => error.message,
        );
      try {
        expect((await problem('synthetic-wrong-key')).includes('does not accept')).toBe(true);
        expect(fake.said.length).toBe(0);
        fake.speech.refuse = {
          status: 401,
          body: `{"detail":{"status":"quota_exceeded","x":"${FAKE_KEY}"}}`,
        };
        const quota = await problem(FAKE_KEY);
        expect(quota.includes('credit') && !quota.includes(FAKE_KEY)).toBe(true);
        fake.speech.refuse = null;
        fake.speech.breakAfter = 2;
        expect((await problem(FAKE_KEY)) !== 'nothing').toBe(true);
        expect((await problem(FAKE_KEY, 'http://127.0.0.1:1')).includes('cannot be reached')).toBe(true);
      } finally {
        await fake.close();
      }
    });

    await it('asks the service once whether it accepts a key, and never rejects', async () => {
      const fake = await fakeElevenLabs();
      const use = { hearing: true, voice: true };
      const ask = (key: string | null, url = fake.url) =>
        checkSpeechKey(
          'elevenlabs',
          use,
          async (vendor) => speechAccess(vendor, key === null ? 'not-connected' : { key }),
          to(url),
        );
      try {
        expect(await ask(FAKE_KEY)).toBe('works');
        expect(fake.other).toStrictEqual(['GET /v1/voices']);
        expect(fake.said.length).toBe(0);
        expect(await ask('synthetic-wrong-key')).toBe('refused');
        expect(await ask('no header\ncan carry this')).toBe('refused');
        expect(fake.other.length).toBe(2);
        expect(await ask(FAKE_KEY, 'http://127.0.0.1:1')).toBe('unreachable');
      } finally {
        await fake.close();
      }
    });

    await it('lists the voices of the account', async () => {
      const fake = await fakeElevenLabs();
      try {
        fake.voices = { voices: [{ voice_id: 'a', name: 'Anna', labels: { language: 'de' } }] };
        expect((await elevenLabsVoices(async () => ACCESS, to(fake.url), 'de'))[0]?.name).toBe('Anna');
        let message = '';
        await elevenLabsVoices(async () => speechAccess('elevenlabs', 'not-connected'), to(fake.url)).catch(
          (error: Error) => (message = error.message),
        );
        expect(message.includes('no API key')).toBe(true);
      } finally {
        await fake.close();
      }
    });
  });

  await describe('pcmPlayer', async () => {
    await it('gives the audio to the player on PATH, in order, and ends with it', async () => {
      const { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const { default: process } = await import('node:process');
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-pcm-'));
      const path = process.env['PATH'];
      const script = (text: string): void => {
        writeFileSync(join(dir, 'pw-cat'), `#!/bin/sh\n${text}\n`);
        chmodSync(join(dir, 'pw-cat'), 0o755);
      };
      process.env['PATH'] = `${dir}:${path}`;
      try {
        script(`echo "$@" > ${dir}/args; cat > ${dir}/heard`);
        const player = pcmPlayer();
        await player.write(new Uint8Array([1, 2]));
        await player.write(new Uint8Array(30_000));
        await player.end();
        player.kill();
        expect(readFileSync(join(dir, 'heard')).length).toBe(30_002);
        expect(readFileSync(join(dir, 'args'), 'utf8').includes('--rate 24000 --format s16')).toBe(true);

        script('exit 3');
        const dead = pcmPlayer();
        let failed = 0;
        for (let i = 0; i < 20 && failed === 0; i++)
          await dead.write(new Uint8Array(8_000)).catch(() => failed++);
        expect(failed).toBe(1);

        script('exec sleep 20');
        const from = Date.now();
        const killed = pcmPlayer();
        const ending = killed.end();
        killed.kill();
        await ending;
        expect(Date.now() - from < 2_000).toBe(true);
      } finally {
        process.env['PATH'] = path;
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('spokenLanguage', async () => {
    await it('reads the language of the session, and none from a locale without one', async () => {
      expect(spokenLanguage({ LANG: 'de_DE.UTF-8' })).toBe('de');
      expect(spokenLanguage({ LANGUAGE: 'fr:en', LANG: 'de_DE.UTF-8' })).toBe('fr');
      expect(spokenLanguage({ LANG: 'C.UTF-8' })).toBe(undefined);
      expect(spokenLanguage({})).toBe(undefined);
    });
  });

  await describe('withHostedSpeech', async () => {
    const deps = { settings: () => ({ provider: 'local' as const }), access: async () => null };
    await it('wraps a local engine so each chat can bind its own', async () => {
      const result = await realSpeech(async () => fakeModule(1));
      const wrapped = withHostedSpeech(result, { ...deps, play: async () => undefined });
      expect(typeof wrapped.engine!.bind).toBe('function');
      expect(wrapped.engine!.synthesis).toBe(result.engine!.synthesis);
    });
    await it('leaves speech without an engine or a player as it is', async () => {
      const none = { unavailable: 'x' };
      expect(withHostedSpeech(none, { ...deps, play: async () => undefined })).toBe(none);
      const result = await realSpeech(async () => fakeModule(1));
      expect(withHostedSpeech(result, { ...deps, play: null })).toBe(result);
    });
  });

  await describe('useShippedSherpaHelper', async () => {
    await it('points the engine at the helper beside the bundle, and leaves a set path alone', async () => {
      const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const { pathToFileURL } = await import('node:url');
      const { useShippedSherpaHelper } = await import('../../../src/frontends/gui/speech-engine.ts');
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-sherpa-'));
      try {
        const bundle = pathToFileURL(join(dir, 'app.gjs.mjs')).href;
        const none: NodeJS.ProcessEnv = {};
        useShippedSherpaHelper(none, bundle);
        expect(none.GJSIFY_SHERPA_TTS).toBeUndefined();
        mkdirSync(join(dir, 'sherpa-tts'));
        writeFileSync(join(dir, 'sherpa-tts', 'gjsify-sherpa-tts'), 'x');
        useShippedSherpaHelper(none, bundle);
        expect(none.GJSIFY_SHERPA_TTS).toBe(join(dir, 'sherpa-tts', 'gjsify-sherpa-tts'));
        const set: NodeJS.ProcessEnv = { GJSIFY_SHERPA_TTS: '/mine' };
        useShippedSherpaHelper(set, bundle);
        expect(set.GJSIFY_SHERPA_TTS).toBe('/mine');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
};
