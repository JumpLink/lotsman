/**
 * Dictating through a service (ADR 0069): what is sent and when, who says yes, and what becomes of a recording when
 * the service fails. The services are stand-ins on 127.0.0.1, the recordings are made here.
 */
import { describe, expect, it } from '@gjsify/unit';
import {
  dictationView,
  HEARING_VENDORS,
  hearingProtocol,
  hostedTranscriber,
  PushToTalk,
  speechAccess,
  type HearingVendor,
  type PcmAudio,
  type PushToTalkMiss,
  type RecognitionAvailability,
  type SendRecording,
  type Transcriber,
  type VoicePolicy,
} from '@lotsman/core';

import { sendRecording } from '../../../src/frontends/gui/dictation-engine.ts';
import { FAKE_KEY } from '../../support/fake-elevenlabs.ts';
import { fakeRecordingServer } from '../../support/fake-recording.ts';

const AUDIO: PcmAudio = { samples: new Float32Array(8000).fill(0.25), sampleRate: 16_000 };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One chat with a service chosen, and a device whose recogniser counts what is asked of it. */
function chat(
  options: {
    vendor?: HearingVendor | null;
    voice?: VoicePolicy | null;
    local?: RecognitionAvailability;
    send?: SendRecording;
    api?: string;
    key?: string;
    agreed?: boolean;
    /** What the person answers when nobody can write. */
    stuck?: (round: number) => boolean | Promise<boolean>;
  } = {},
) {
  const seen = {
    chosen: options.vendor === undefined ? ('elbic' as HearingVendor | null) : options.vendor,
    agreed: options.agreed === false ? null : 'elbic',
    local: options.local ?? { kind: 'ready', local: true },
    now: 0,
    asked: 0,
    prepared: 0,
    installed: 0,
    wrote: 0,
    sent: 0,
    stuck: [] as string[],
    notices: [] as string[],
    services: [] as Array<string | undefined>,
  } as {
    chosen: HearingVendor | null;
    agreed: HearingVendor | null;
    local: RecognitionAvailability;
    now: number;
    asked: number;
    prepared: number;
    installed: number;
    wrote: number;
    sent: number;
    stuck: string[];
    notices: string[];
    services: Array<string | undefined>;
  };
  if (options.agreed !== false) seen.agreed = seen.chosen;
  const device: Transcriber = {
    availability: async () => (seen.asked++, seen.local),
    prepare: async () => void seen.prepared++,
    install: async () => void seen.installed++,
    transcribe: async () => {
      if (seen.local.kind !== 'ready') throw new Error('no model');
      seen.wrote++;
      return { text: 'hier geschrieben', language: 'de', engine: 'device' };
    },
  };
  const send = options.send ?? (async () => ({ status: 200, body: '{"text":" dort geschrieben "}' }));
  const engine: Transcriber = hostedTranscriber<HearingVendor>(device, {
    chosen: () => seen.chosen,
    agreed: (vendor) => seen.agreed === vendor,
    agree: (vendor) => void (seen.agreed = vendor),
    protocol: (vendor) => hearingProtocol(vendor, options.api),
    access: async (vendor) => speechAccess(vendor, { key: options.key ?? FAKE_KEY }),
    send: (request, signal) => (seen.sent++, send(request, signal)),
    language: () => 'de',
    now: () => seen.now,
    answerMs: 200,
  }).bind!({
    voice: options.voice ?? null,
    onNotice: (message) => seen.notices.push(message),
    onChange: () => seen.services.push(engine?.service),
    onStuck: async (reason) => {
      seen.stuck.push(reason);
      return (await options.stuck?.(seen.stuck.length)) ?? false;
    },
  });
  return { seen, engine };
}

/** Push to talk over it, with a hold after 5 ms. */
function button(engine: Transcriber, agree?: (service: string) => Promise<boolean>) {
  const texts: string[] = [];
  const misses: PushToTalkMiss['kind'][] = [];
  let recordings = 0;
  const ptt = new PushToTalk({
    recorder: { start: async () => void recordings++, stop: async () => AUDIO, cancel() {} },
    transcriber: engine,
    voice: null,
    warmAfterMs: 5,
    onText: (text) => texts.push(text),
    onMiss: ({ kind }) => misses.push(kind),
    ...(agree ? { agree } : {}),
  });
  const hold = async (ms = 20): Promise<void> => {
    ptt.press();
    // A tap lets go in the same turn of the loop: on a busy computer 5 ms are over after any wait.
    if (ms > 0) await sleep(ms);
    await ptt.release();
  };
  return { ptt, texts, misses, hold, recordings: () => recordings };
}

const problem = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'nothing',
    (error: Error) => error.message,
  );

export default async () => {
  await describe('a recording goes to the chosen service', async () => {
    for (const vendor of HEARING_VENDORS) {
      await it(`${vendor}: in one request, whole, as the vendor wants it`, async () => {
        const server = await fakeRecordingServer(vendor);
        try {
          const { seen, engine } = chat({ vendor, api: server.url, send: sendRecording });
          const heard = await engine.transcribe(AUDIO);
          expect(heard.text).toBe('Das ist diktiert.');
          expect(server.asked).toBe(1);
          const { file, fields } = server.taken[0]!;
          expect(fields['language'] ?? fields['language_code']).toBe('de');
          // Every sample is there, and as it was.
          const sound = file.name.endsWith('.wav') ? file.bytes.subarray(44) : file.bytes;
          expect(sound.length).toBe(AUDIO.samples.length * 2);
          expect([sound[0], sound[1], sound.at(-2), sound.at(-1)]).toStrictEqual([0, 32, 0, 32]);
          expect([seen.asked, seen.prepared, seen.installed, seen.wrote]).toStrictEqual([0, 0, 0, 0]);
        } finally {
          await server.close();
        }
      });
    }

    await it('an address the service points to never gets the key', async () => {
      const [server, other] = [await fakeRecordingServer('elbic'), await fakeRecordingServer('elbic')];
      try {
        server.refuse = { status: 307, body: '', location: `${other.url}/v1/audio/transcriptions` };
        const { seen, engine } = chat({ api: server.url, send: sendRecording });
        expect((await engine.transcribe(AUDIO)).engine).toBe('device');
        expect([server.asked, other.asked, seen.notices.length]).toStrictEqual([1, 0, 1]);
      } finally {
        await server.close();
        await other.close();
      }
    });

    await it('the device is not asked, loaded or downloaded while a service hears', async () => {
      const { seen, engine } = chat({ local: { kind: 'needs-model', model: 'big', bytes: 1 } });
      const { ptt, texts, hold } = button(engine);
      await ptt.refresh();
      expect(ptt.availability.kind).toBe('ready');
      expect(ptt.service).toBe('elbic');
      await hold();
      expect(texts).toStrictEqual(['dort geschrieben']);
      expect([seen.asked, seen.prepared, seen.installed]).toStrictEqual([0, 0, 0]);
    });

    await it('a tap and a hold that is given up send nothing', async () => {
      const { seen, engine } = chat();
      const { ptt } = button(engine);
      await ptt.refresh();
      ptt.press();
      ptt.cancel();
      ptt.press();
      await sleep(20);
      ptt.cancel();
      await sleep(5);
      expect(seen.sent).toBe(0);
    });

    await it('never with local-only, nor with this device chosen', async () => {
      for (const options of [{ voice: 'local-only' as const }, { vendor: null }]) {
        const { seen, engine } = chat(options);
        expect(engine.service).toBe(undefined);
        expect(engine.firstUse?.()).toBe(null);
        expect((await engine.availability()) as unknown).toStrictEqual({ kind: 'ready', local: true });
        expect((await engine.transcribe(AUDIO)).engine).toBe('device');
        expect(seen.sent).toBe(0);
      }
    });

    await it('switched off while the button is held, it gets nothing', async () => {
      const { seen, engine } = chat();
      const { ptt, texts } = button(engine);
      await ptt.refresh();
      ptt.press();
      await sleep(20);
      seen.chosen = null;
      await ptt.release();
      expect([seen.sent, texts[0]]).toStrictEqual([0, 'hier geschrieben']);
    });
  });

  await describe('the person is asked before the first dictation to a service', async () => {
    await it('a tap asks nothing; a hold asks, records nothing, and the next one is written', async () => {
      const { seen, engine } = chat({ agreed: false });
      const questions: string[] = [];
      let yes = false;
      const { ptt, texts, misses, hold, recordings } = button(engine, async (service) => {
        questions.push(service);
        return yes;
      });
      await ptt.refresh();
      await hold(0);
      expect(questions).toStrictEqual([]);
      await hold();
      expect([questions, recordings(), misses]).toStrictEqual([['elbic'], 0, []]);
      yes = true;
      await hold();
      expect([questions.length, recordings(), seen.sent]).toStrictEqual([2, 0, 0]);
      await hold();
      expect([questions.length, recordings(), seen.sent]).toStrictEqual([2, 1, 1]);
      expect(texts).toStrictEqual(['dort geschrieben']);
    });

    await it('a second hold while the question is open asks no second time', async () => {
      const { engine } = chat({ agreed: false });
      let questions = 0;
      let answer: (yes: boolean) => void = () => undefined;
      const { ptt, hold } = button(engine, () => (questions++, new Promise((resolve) => (answer = resolve))));
      await ptt.refresh();
      await hold();
      expect(ptt.downloading).toBe(true);
      await hold();
      expect(questions).toBe(1);
      answer(true);
      await sleep(5);
      expect(ptt.downloading).toBe(false);
    });

    await it('without a yes nothing is sent, whatever calls it', async () => {
      const { seen, engine } = chat({ agreed: false });
      expect((await engine.transcribe(AUDIO)).engine).toBe('device');
      expect(seen.sent).toBe(0);
    });
  });

  await it('the line under way names the service, and nothing else of the button changes', async () => {
    const line = (kind: 'recording' | 'transcribing', service: string | null) =>
      dictationView(
        kind === 'recording' ? { kind, held: true } : { kind },
        { kind: 'ready', local: false },
        3,
        service,
      ).status;
    expect(line('recording', 'elbic').startsWith('☁ ')).toBe(true);
    expect(line('recording', null).startsWith('☁')).toBe(false);
    expect(line('transcribing', 'elbic').startsWith('elbic ')).toBe(true);
    expect(line('transcribing', null)).toBe('Transcribing…');
  });

  await describe('a service that fails', async () => {
    await it('this device writes it, says why, and goes on for a minute', async () => {
      let fails = true;
      const { seen, engine } = chat({
        send: async () => {
          if (fails) throw new Error(`no route for ${FAKE_KEY}`);
          return { status: 200, body: '{"text":"wieder da"}' };
        },
      });
      expect((await engine.transcribe(AUDIO)).text).toBe('hier geschrieben');
      expect(seen.notices).toStrictEqual(['This device writes it down now: elbic cannot be reached.']);
      // The mark goes with the recording: elbic had it, then this device.
      expect(seen.services.slice(0, 2)).toStrictEqual(['elbic', undefined]);
      fails = false;
      expect(engine.service).toBe(undefined);
      await engine.prepare?.();
      expect([(await engine.transcribe(AUDIO)).text, seen.prepared]).toStrictEqual(['hier geschrieben', 1]);
      seen.now = 60_001;
      expect(engine.service).toBe('elbic');
      expect((await engine.transcribe(AUDIO)).text).toBe('wieder da');
      expect([seen.sent, seen.notices.length]).toStrictEqual([2, 1]);
    });

    await it('without a model here the recording is kept until the person decides', async () => {
      const needs: RecognitionAvailability = { kind: 'needs-model', model: 'big', bytes: 1 };
      const bodies: number[] = [];
      const { seen, engine } = chat({
        local: needs,
        stuck: () => true,
        send: async ({ body }) => {
          bodies.push(body.length);
          return bodies.length < 3 ? { status: 503, body: '' } : { status: 200, body: '{"text":"doch"}' };
        },
      });
      expect((await engine.transcribe(AUDIO)).text).toBe('doch');
      expect([bodies.length, seen.stuck.length]).toStrictEqual([3, 2]);
      // The whole recording each time.
      expect(bodies.every((length) => length > AUDIO.samples.length * 2)).toBe(true);
      expect([seen.installed, seen.prepared]).toStrictEqual([0, 0]);
      const gone = chat({ local: needs, send: async () => ({ status: 402, body: '' }) });
      expect((await problem(gone.engine.transcribe(AUDIO))).includes('credit')).toBe(true);
      expect([gone.seen.sent, gone.seen.stuck.length, gone.seen.installed]).toStrictEqual([1, 1, 0]);
    });

    await it('a dictation given up while the question is open ends without words', async () => {
      const stop = new AbortController();
      const { engine, seen } = chat({
        local: { kind: 'unavailable', reason: 'none' },
        send: async () => ({ status: 500, body: '' }),
        stuck: () => (stop.abort(), true),
      });
      expect(await problem(engine.transcribe(AUDIO, { signal: stop.signal }))).toBe('transcription aborted');
      expect(seen.sent).toBe(1);
    });

    await it('one that never answers is given up, and Esc ends the request', async () => {
      const waits: SendRecording = (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        );
      const late = chat({ send: waits });
      expect((await late.engine.transcribe(AUDIO)).engine).toBe('device');
      expect(late.seen.notices[0]?.includes('elbic does not answer')).toBe(true);
      const stop = new AbortController();
      const given = chat({ send: waits });
      const work = problem(given.engine.transcribe(AUDIO, { signal: stop.signal }));
      stop.abort();
      expect((await work) !== 'nothing').toBe(true);
      expect([given.seen.wrote, given.seen.notices.length]).toStrictEqual([0, 0]);
    });

    await it('says what is wrong without repeating the answer', async () => {
      for (const [vendor, status, body, says] of [
        ['elbic', 403, '{"error_code":"PERMISSION_DENIED"}', 'does not allow'],
        ['elbic', 422, FAKE_KEY, 'refused the request'],
        ['mistral', 401, FAKE_KEY, 'does not accept the API key'],
        ['elevenlabs', 401, `{"detail":{"status":"quota_exceeded","x":"${FAKE_KEY}"}}`, 'credit'],
        ['elevenlabs', 200, FAKE_KEY, 'broke off'],
      ] as const) {
        const { engine, seen } = chat({ vendor, send: async () => ({ status, body }) });
        await engine.transcribe(AUDIO);
        expect(seen.notices.length).toBe(1);
        expect(seen.notices[0]!.includes(says)).toBe(true);
        expect(seen.notices[0]!.includes(FAKE_KEY)).toBe(false);
      }
    });
  });
};
