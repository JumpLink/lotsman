/**
 * Speaking through a server (ADR 0022): the route a sentence takes, the requests, the decoding, and the
 * fallback to the local voice. Silent: `synthesize` and `play` are fakes, and the "local voice" records.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  bindSpeech,
  decodeBase64,
  ELEVENLABS_TAGS,
  hostedSpeechEngine,
  HostedSpeech,
  MISTRAL_SPEECH_MODEL,
  MISTRAL_SPEECH_URL,
  pcm16ToWav,
  RETRY_AFTER_MS,
  speechAudio,
  speechIsLocal,
  speechAccess,
  speechRequest,
  speechRoute,
  speechSettingsProblem,
  type SpeechEngine,
  type HostedSpeechOptions,
  type PcmPlayer,
  type SpeechProviderSettings,
  type SpeechUtteranceLike,
} from '@lotsman/core';

function same(actual: unknown, expected: unknown): void {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

function fakeLocal(): SpeechEngine & { spoken: string[]; cancels: () => number } {
  const spoken: string[] = [];
  let cancels = 0;
  return {
    spoken,
    cancels: () => cancels,
    utterance: (text) => ({ text }),
    synthesis: {
      speak: (u) => void spoken.push(u.text),
      cancel: () => void cancels++,
      speaking: false,
    },
  };
}

/** The streamed half, for tests of the providers that have none. */
const WHOLE: Pick<HostedSpeechOptions, 'stream' | 'openPlayer'> = {
  stream: () => {
    throw new Error('not streamed');
  },
  openPlayer: () => {
    throw new Error('no raw player');
  },
};
const POCKET: SpeechProviderSettings = { provider: 'pocket', url: 'http://pocket.example:8020/' };
const LAN_POCKET: SpeechProviderSettings = { provider: 'pocket', url: 'http://127.0.0.1:8020' };
const MISTRAL: SpeechProviderSettings = { provider: 'mistral', voice: 'voice-1' };
const ascii = (text: string) => new TextEncoder().encode(text);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export default async () => {
  await describe('speechRoute', async () => {
    await it('keeps the local voice when no server is chosen', async () => {
      expect(speechRoute({ provider: 'local' }, null)).toBe('local');
      expect(speechRoute({ provider: 'pocket' }, 'any')).toBe('local');
    });
    await it('uses the server when the policy allows it', async () => {
      expect(speechRoute(MISTRAL, null)).toBe('remote');
      expect(speechRoute(POCKET, 'any')).toBe('remote');
    });
    await it('never sends a local-only profile to a server elsewhere', async () => {
      expect(speechRoute(MISTRAL, 'local-only')).toBe('local');
      expect(speechRoute(POCKET, 'local-only')).toBe('local');
      expect(speechRoute(MISTRAL, 'off')).toBe('local');
    });
    await it('lets local-only use a Pocket server on this machine', async () => {
      expect(speechIsLocal(LAN_POCKET)).toBe(true);
      expect(speechIsLocal({ provider: 'pocket', url: 'http://localhost:1' })).toBe(true);
      expect(speechIsLocal({ provider: 'pocket', url: 'http://127.example.org' })).toBe(false);
      expect(speechRoute(LAN_POCKET, 'local-only')).toBe('remote');
    });
  });

  await describe('speechSettingsProblem', async () => {
    await it('asks for a Pocket address with a scheme', async () => {
      expect(speechSettingsProblem({ provider: 'pocket' }) !== null).toBe(true);
      expect(speechSettingsProblem({ provider: 'pocket', url: 'pocket:8020' }) !== null).toBe(true);
      expect(speechSettingsProblem(POCKET)).toBe(null);
      expect(speechSettingsProblem(MISTRAL)).toBe(null);
    });
  });

  await describe('speechRequest', async () => {
    await it('posts text to Pocket at /tts', async () => {
      const request = speechRequest({ ...POCKET, voice: 'juergen' }, 'Hallo.', null);
      expect(request.url).toBe('http://pocket.example:8020/tts');
      same(JSON.parse(request.body), { text: 'Hallo.', voice: 'juergen' });
      expect('Authorization' in request.headers).toBe(false);
    });
    await it('posts to Mistral with the key in the header only', async () => {
      const request = speechRequest(MISTRAL, 'Hallo.', speechAccess('mistral', { key: 'k-123' }));
      expect(request.url).toBe(MISTRAL_SPEECH_URL);
      expect(request.headers['Authorization']).toBe('Bearer k-123');
      same(JSON.parse(request.body), {
        model: MISTRAL_SPEECH_MODEL,
        input: 'Hallo.',
        voice_id: 'voice-1',
        response_format: 'wav',
      });
      expect(request.body.includes('k-123')).toBe(false);
      expect(request.redirect).toBe('error');
    });
    await it('refuses Mistral without a key', async () => {
      expect(() => speechRequest(MISTRAL, 'Hallo.', null)).toThrow();
    });
  });

  await describe('speechAudio', async () => {
    await it('decodes Mistral base64 audio_data', async () => {
      const body = ascii(JSON.stringify({ audio_data: 'UklGRg==' }));
      const wav = speechAudio('mistral', {
        status: 200,
        contentType: 'application/json',
        sampleRate: null,
        body,
      });
      expect(new TextDecoder().decode(wav)).toBe('RIFF');
    });
    await it('wraps Pocket PCM in a WAV header at its sample rate', async () => {
      const pcm = new Uint8Array([1, 0, 2, 0]);
      const wav = speechAudio('pocket', {
        status: 200,
        contentType: 'application/octet-stream',
        sampleRate: '22050',
        body: pcm,
      });
      expect(wav.length).toBe(48);
      expect(new DataView(wav.buffer).getUint32(24, true)).toBe(22050);
      expect(wav[44]).toBe(1);
    });
    await it('names busy, refused and empty answers', async () => {
      const at =
        (status: number, body = new Uint8Array()) =>
        () =>
          speechAudio('pocket', { status, contentType: null, sampleRate: null, body });
      expect(at(503)).toThrow();
      expect(at(401)).toThrow();
      expect(at(500)).toThrow();
      expect(at(200)).toThrow();
    });
    await it('decodes base64 and builds a header like the spec', async () => {
      same(Array.from(decodeBase64('AAEC/w==')), [0, 1, 2, 255]);
      expect(new TextDecoder().decode(pcm16ToWav(new Uint8Array(3), 8000).subarray(8, 12))).toBe('WAVE');
    });
  });

  await describe('HostedSpeech', async () => {
    await it('speaks locally when the route is local', async () => {
      const local = fakeLocal();
      let asked = 0;
      const speech = new HostedSpeech({
        ...WHOLE,
        settings: () => MISTRAL,
        voice: 'local-only',
        local,
        synthesize: async () => {
          asked++;
          return new Uint8Array();
        },
        play: async () => undefined,
      });
      speech.speak({ text: 'Eins.' });
      await tick();
      same(local.spoken, ['Eins.']);
      expect(asked).toBe(0);
    });

    await it('plays sentences in order and fetches the next while one plays', async () => {
      const local = fakeLocal();
      const fetched: string[] = [];
      const played: string[] = [];
      let finish: (() => void) | null = null;
      const speech = new HostedSpeech({
        ...WHOLE,
        settings: () => POCKET,
        voice: null,
        local,
        synthesize: async (_s, text) => {
          fetched.push(text);
          return ascii(text);
        },
        play: (wav) =>
          new Promise<void>((resolve) => {
            played.push(new TextDecoder().decode(wav));
            finish = resolve;
          }),
      });
      speech.speak({ text: 'Eins.' });
      speech.speak({ text: 'Zwei.' });
      await tick();
      same(played, ['Eins.']);
      same(fetched, ['Eins.', 'Zwei.']);
      expect(speech.speaking).toBe(true);
      finish!();
      await tick();
      await tick();
      same(played, ['Eins.', 'Zwei.']);
      finish!();
      await tick();
      expect(speech.speaking).toBe(false);
      same(local.spoken, []);
    });

    await it('falls back to the local voice with one notice, then waits before retrying', async () => {
      const local = fakeLocal();
      const notices: string[] = [];
      let now = 1000;
      let asked = 0;
      const speech = new HostedSpeech({
        ...WHOLE,
        settings: () => MISTRAL,
        voice: 'any',
        local,
        now: () => now,
        synthesize: async () => {
          asked++;
          throw new Error('offline');
        },
        play: async () => undefined,
        onNotice: (message) => notices.push(message),
      });
      speech.speak({ text: 'Eins.' });
      speech.speak({ text: 'Zwei.' });
      await tick();
      await tick();
      same(local.spoken, ['Eins.', 'Zwei.']);
      expect(notices.length).toBe(1);
      expect(notices[0]!.includes('offline')).toBe(true);
      // Zwei. was requested while Eins. was pending; after the failure nothing more goes out.
      expect(asked).toBe(2);
      speech.speak({ text: 'Drei.' });
      await tick();
      expect(asked).toBe(2);
      same(local.spoken, ['Eins.', 'Zwei.', 'Drei.']);
      now += RETRY_AFTER_MS;
      speech.speak({ text: 'Vier.' });
      await tick();
      expect(asked).toBe(3);
    });

    await it('says when the local voice could not say a sentence either', async () => {
      const local = fakeLocal();
      let failed = 0;
      const heard: SpeechUtteranceLike[] = [];
      const speech = new HostedSpeech({
        ...WHOLE,
        local: { ...local, synthesis: { ...local.synthesis, speak: (u) => void heard.push(u) } },
        voice: 'any',
        settings: () => MISTRAL,
        synthesize: async () => Promise.reject(new Error('offline')),
        play: async () => {},
      });
      speech.speak({ text: 'Darf er?', onerror: () => failed++ });
      await tick();
      expect(heard.map((u) => u.text).join()).toBe('Darf er?');
      (heard[0]?.onerror as (() => void) | undefined)?.();
      expect(failed).toBe(1);
    });

    await it('cancel stops the server playback and the local fallback', async () => {
      const local = fakeLocal();
      let aborted = false;
      const speech = new HostedSpeech({
        ...WHOLE,
        settings: () => POCKET,
        voice: null,
        local,
        synthesize: async () => ascii('x'),
        play: (_wav, signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              resolve();
            });
          }),
      });
      speech.speak({ text: 'Eins.' });
      speech.speak({ text: 'Zwei.' });
      await tick();
      speech.cancel();
      await tick();
      expect(aborted).toBe(true);
      expect(speech.speaking).toBe(false);
      expect(speech.pending).toBe(false);
    });
  });

  await describe('hostedSpeechEngine', async () => {
    await it('is the local voice unbound, and a HostedSpeech per chat when bound', async () => {
      const local = fakeLocal();
      const engine = hostedSpeechEngine(local, {
        ...WHOLE,
        settings: () => MISTRAL,
        synthesize: async () => new Uint8Array(),
        play: async () => undefined,
      });
      expect(engine.synthesis).toBe(local.synthesis);
      const bound = bindSpeech(engine, { voice: null, onNotice: () => undefined });
      expect(bound.synthesis instanceof HostedSpeech).toBe(true);
      expect(bindSpeech(local, { voice: null, onNotice: () => undefined })).toBe(local);
    });
  });

  await describe('the local voice of a hosted engine', async () => {
    await it('is loaded ahead only where it will be the one that speaks', async () => {
      let prepared = 0;
      let released = 0;
      const engine = hostedSpeechEngine(
        { ...fakeLocal(), prepare: () => void prepared++, release: () => void released++ },
        { ...WHOLE, settings: () => MISTRAL, synthesize: async () => new Uint8Array(), play: async () => {} },
      );
      bindSpeech(engine, { voice: 'any', onNotice: () => {} }).prepare?.();
      expect(prepared).toBe(0);
      const local = bindSpeech(engine, { voice: 'local-only', onNotice: () => {} });
      local.prepare?.();
      expect(prepared).toBe(1);
      local.release?.();
      expect(released).toBe(1);
    });
  });

  await describe('a streamed voice', async () => {
    const ELEVEN: SpeechProviderSettings = { provider: 'elevenlabs', voice: 'v1' };
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    /** 48 bytes are a millisecond. `plan`: milliseconds per sentence; `null` fails, `'hang'` waits. */
    function scene(plan: Record<string, number | null>, more: Partial<HostedSpeechOptions> = {}) {
      const log: string[] = [];
      const local = fakeLocal();
      const notices: string[] = [];
      let open = 0;
      const openPlayer = (): PcmPlayer => {
        const id = ++open;
        log.push(`open${id}`);
        let until = 0;
        return {
          async write(pcm) {
            until = Math.max(until, Date.now()) + pcm.length / 48;
            log.push(`write${id}`);
          },
          async end() {
            await sleep(until - Date.now());
            log.push(`end${id}`);
          },
          kill: () => void log.push(`kill${id}`),
        };
      };
      const asked: string[] = [];
      const speech = new HostedSpeech({
        settings: () => ELEVEN,
        voice: null,
        local,
        synthesize: async () => Promise.reject(new Error('not whole')),
        play: async () => undefined,
        onNotice: (message) => void notices.push(message),
        openPlayer,
        async *stream(_settings, text, context) {
          asked.push(`${context.previous ?? '-'}>${text}`);
          const ms = plan[text];
          await sleep(1);
          if (ms === null || ms === undefined) throw new Error('offline');
          yield new Uint8Array(48 * ms);
        },
        ...more,
      });
      return { speech, log, local, notices, asked };
    }
    const quiet = async (speech: HostedSpeech): Promise<void> => {
      for (let i = 0; i < 400 && (speech.speaking || speech.pending); i++) await sleep(5);
    };

    await it('plays an answer through one player and is silent only when it has ended', async () => {
      const { speech, log, asked, local } = scene({ 'Eins.': 40, 'Zwei.': 40, 'Drei.': 40 });
      const from = Date.now();
      speech.speak({ text: 'Eins.' });
      speech.speak({ text: 'Zwei.' });
      // Comes while the second one still sounds.
      await sleep(50);
      expect(speech.speaking).toBe(true);
      speech.speak({ text: 'Drei.' });
      await quiet(speech);
      expect(Date.now() - from >= 115).toBe(true);
      same(log, ['open1', 'write1', 'write1', 'write1', 'end1', 'kill1']);
      same(asked, ['->Eins.', 'Eins.>Zwei.', 'Zwei.>Drei.']);
      same(local.spoken, []);
    });

    await it('lets what was said before a failure end, then the local voice goes on', async () => {
      const { speech, log, local, notices } = scene({ 'Eins.': 60, 'Zwei.': null });
      speech.speak({ text: 'Eins.' });
      speech.speak({ text: 'Zwei.' });
      speech.speak({ text: 'Drei.' });
      await sleep(25);
      same(local.spoken, []);
      // Late, and after the failure: it waits its turn.
      speech.speak({ text: 'Vier.' });
      same(local.spoken, []);
      for (let i = 0; i < 100 && local.spoken.length < 3; i++) await sleep(5);
      same(local.spoken, ['Zwei.', 'Drei.', 'Vier.']);
      expect(log.includes('end1')).toBe(true);
      expect(notices.length).toBe(1);
      expect(notices[0]!.includes('offline')).toBe(true);
    });

    await it('gives tags to the service that knows them, and none to the local voice in the middle of it', async () => {
      const { speech, asked, local } = scene({ '[laughs] Eins.': 40, '[whispers] Zwei.': null });
      expect(speech.tags).toBe(ELEVENLABS_TAGS);
      for (const text of ['[laughs] Eins.', '[whispers] Zwei.', '[sighs] Drei.']) speech.speak({ text });
      for (let i = 0; i < 200 && local.spoken.length < 2; i++) await sleep(5);
      same(asked.slice(0, 2), ['->[laughs] Eins.', 'Eins.>[whispers] Zwei.']);
      same(local.spoken, ['Zwei.', 'Drei.']);
      // While the local voice speaks the agent is not told of any.
      expect(speech.tags).toBeNull();
    });

    await it('follows the voice when another one is chosen under way', async () => {
      let settings: SpeechProviderSettings = ELEVEN;
      const { speech } = scene({}, { settings: () => settings });
      expect(speech.tags).toBe(ELEVENLABS_TAGS);
      settings = { ...ELEVEN, model: 'eleven_flash_v2_5' };
      expect(speech.tags).toBeNull();
      settings = { provider: 'local' };
      expect(speech.tags).toBeNull();
    });

    await it('says on screen what is wrong where no local voice is installed', async () => {
      let failed = 0;
      const { speech, local, notices } = scene(
        { 'Eins.': null },
        {
          setup: {
            availability: async () => ({ kind: 'needs-voice', voice: 'x', bytes: null }),
            install: async () => undefined,
          },
        },
      );
      speech.speak({ text: 'Eins.', onerror: () => failed++ });
      await quiet(speech);
      same(local.spoken, []);
      expect(failed).toBe(1);
      expect(notices.length === 1 && notices[0]!.includes('no voice on this device')).toBe(true);
    });

    await it('cancel kills the player at once and forgets the answer', async () => {
      const { speech, log, local } = scene({ 'Eins.': 2_000, 'Zwei.': 30 });
      speech.speak({ text: 'Eins.' });
      await sleep(15);
      speech.cancel();
      expect(log.at(-1)).toBe('kill1');
      expect(speech.speaking).toBe(false);
      speech.speak({ text: 'Zwei.' });
      await quiet(speech);
      same(log, ['open1', 'write1', 'kill1', 'open2', 'write2', 'end2', 'kill2']);
      same(local.spoken, []);
    });

    await it('asks for the local download and loads the local voice only where that one speaks', async () => {
      let prepared = 0;
      let connected = 0;
      const engine = hostedSpeechEngine(
        { ...fakeLocal(), prepare: () => void prepared++ },
        {
          ...WHOLE,
          settings: () => ELEVEN,
          synthesize: async () => new Uint8Array(),
          play: async () => undefined,
          connect: () => void connected++,
          setup: {
            availability: async () => ({ kind: 'needs-voice', voice: 'x', bytes: null }),
            install: async () => undefined,
          },
        },
      );
      const remote = bindSpeech(engine, { voice: null, onNotice: () => undefined });
      const local = bindSpeech(engine, { voice: 'local-only', onNotice: () => undefined });
      remote.prepare?.();
      expect(`${prepared} ${connected}`).toBe('0 1');
      expect((await remote.setup!.availability()).kind).toBe('ready');
      local.prepare?.();
      expect(`${prepared} ${connected}`).toBe('1 1');
      expect((await local.setup!.availability()).kind).toBe('needs-voice');
    });
  });
};
