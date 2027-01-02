/** What each hearing service is sent and how its messages are read, as the vendors document it (ADR 0069). */
import { describe, expect, it } from '@gjsify/unit';

import {
  elbicHearing,
  elevenLabsHearing,
  HEARING_VENDORS,
  hearingProtocol,
  mistralHearing,
  pcm16,
  speechAccess,
  SpeechRefused,
  type HearingProtocol,
  type HearingVendor,
} from '@lotsman/core';

const KEY = 'synthetic-key-0001';
const json = (text: string | undefined) => JSON.parse(text ?? '{}') as Record<string, unknown>;
const talk = (protocol: HearingProtocol, patience: 'short' | 'normal' | 'long' = 'normal', language = 'de') =>
  protocol.talk({ patience, language });
const problem = (run: () => unknown): SpeechRefused | null => {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof SpeechRefused ? error : null;
  }
};

export default async () => {
  await describe('what lets a request in', async () => {
    await it('is a header, each vendor in its own way', async () => {
      const headers = (vendor: HearingVendor, credential: { key: string } | { token: string }) =>
        JSON.stringify(speechAccess(vendor, credential).headers);
      expect(headers('elevenlabs', { key: KEY })).toBe(`{"xi-api-key":"${KEY}"}`);
      expect(headers('elevenlabs', { token: 't1' })).toBe('{"Authorization":"Bearer t1"}');
      expect(headers('mistral', { key: KEY })).toBe(`{"Authorization":"Bearer ${KEY}"}`);
      // The prefix is for elbic's own libraries; the service answers 401 to it.
      expect(headers('elbic', { key: `eu-${KEY}` })).toBe(`{"Authorization":"Bearer ${KEY}"}`);
    });
    await it('says what is missing, and never repeats a key it cannot send', async () => {
      for (const vendor of HEARING_VENDORS) {
        expect(problem(() => speechAccess(vendor, 'not-connected'))?.noAccess).toBe('not-connected');
        const again = problem(() => speechAccess(vendor, 'sign-in-again'));
        expect(again?.noAccess).toBe('sign-in-again');
        expect(again?.message.includes('sign in again')).toBe(true);
        const broken = problem(() => speechAccess(vendor, { key: 'secret\nline' }));
        expect(broken !== null && !broken.message.includes('secret')).toBe(true);
      }
    });
  });

  await describe('every hearing service', async () => {
    await it('is a file of its own behind the same port, and its address holds no key', async () => {
      for (const vendor of HEARING_VENDORS) {
        const protocol = hearingProtocol(vendor);
        expect(protocol.vendor).toBe(vendor);
        expect(protocol.sampleRate).toBe(16_000);
        expect(protocol.address({ patience: 'normal', language: 'de' }).startsWith('wss://')).toBe(true);
        for (const patience of ['short', 'normal', 'long'] as const)
          expect(protocol.silenceMs(patience) >= 1000 && protocol.silenceMs(patience) <= 4000).toBe(true);
      }
      expect([...pcm16(new Float32Array([0, 1, -1, 2]))].join()).toBe('0,0,255,127,1,128,255,127');
    });
    await it('a refused connection is told from one that is worth another try', async () => {
      for (const vendor of HEARING_VENDORS) {
        const { ended, service } = hearingProtocol(vendor);
        for (const status of [401, 402, 403, 429])
          expect(ended({ status }) instanceof SpeechRefused).toBe(true);
        for (const end of [{}, { status: 503 }, { code: 1006 }, { code: 1012 }, { code: 1013 }]) {
          expect(ended(end) instanceof SpeechRefused).toBe(false);
          expect(ended(end).message.includes(service)).toBe(true);
        }
      }
    });
  });

  await describe('elbic', async () => {
    await it('is asked at the server in the EU, with its settings in the first message', async () => {
      const protocol = elbicHearing();
      const address = 'wss://api.eu.elbic.com/v1/audio/transcriptions/stream';
      expect(protocol.address({ patience: 'normal' })).toBe(address);
      const config = json(talk(protocol).open()[0]);
      expect(JSON.stringify(config)).toBe(
        '{"type":"config","sample_rate":16000,"model":"kugel-ear-1","language":"de","turn_detection":"kugelturn",' +
          '"turn_detection_level":"responsive","word_alternatives":false}',
      );
      expect(json(talk(protocol, 'long').open()[0])['turn_detection_level']).toBe('conservative');
      // It refuses a language it does not know, and finds it out when none is named.
      expect('language' in json(talk(protocol, 'normal', 'da').open()[0])).toBe(false);
      expect(json(protocol.talk({ patience: 'normal', project: 7 }).open()[0])['project_id']).toBe(7);
      expect(talk(protocol).audio(new Float32Array([1]))).toBe('{"type":"audio_chunk","audio_b64":"/38="}');
      // Its `end_of_speech` ends the connection as well.
      expect(talk(protocol).cut).toBe(undefined);
    });
    await it('a final text is the turn, and what comes after it is not', async () => {
      const { read } = talk(elbicHearing());
      const one = (value: unknown) => read(JSON.stringify(value))[0]!;
      const partial = { type: 'partial', partial_text: 'Guten', is_final: false };
      expect(one(partial)).toStrictEqual({ kind: 'partial', text: 'Guten' });
      expect(one({ ...partial, partial_text: 'Guten Tag.', is_final: true })).toStrictEqual({
        kind: 'turn',
        text: 'Guten Tag.',
      });
      const later = { type: 'alternatives', partial_text: 'Guten Tag!', revises_final: true };
      expect(one(later)).toStrictEqual({ kind: 'alive' });
      for (const code of ['INSUFFICIENT_CREDITS', 'VALIDATION_ERROR', 'INTERNAL_ERROR']) {
        const status = { INSUFFICIENT_CREDITS: 402, VALIDATION_ERROR: 422, INTERNAL_ERROR: 500 }[code];
        const event = one({ error: `secret ${KEY}`, error_code: code, code: status });
        const error = event.kind === 'failed' ? event.error : null;
        expect(error instanceof SpeechRefused).toBe(code !== 'INTERNAL_ERROR');
        expect(error !== null && !error.message.includes('secret')).toBe(true);
      }
      expect(elbicHearing().ended({ code: 4003 }).message.includes('credit')).toBe(true);
    });
  });

  await describe('Mistral', async () => {
    const event = (type: string, more: object = {}) => JSON.stringify({ type, ...more });
    await it('gets its settings once it has spoken, before any audio', async () => {
      const protocol = mistralHearing();
      expect(protocol.address({ patience: 'normal' })).toBe(
        'wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3',
      );
      const session = talk(protocol, 'short');
      expect(session.waits).toBe(true);
      expect(session.open().length).toBe(0);
      const [settings, ready] = session.read(event('session.created'));
      expect(ready).toStrictEqual({ kind: 'ready' });
      const sent = json(settings?.kind === 'answer' ? settings.message : undefined);
      expect(JSON.stringify(sent)).toBe(
        '{"type":"session.update","session":{"audio_format":{"encoding":"pcm_s16le","sample_rate":16000},' +
          '"language":"de","target_streaming_delay_ms":480,"turn_detection":{"start_threshold":0.5,' +
          '"eager_end_threshold":0.4,"end_threshold":0.33,"min_silence_ms":300,"end_timeout_ms":2500}}}',
      );
    });
    await it('the words that come after the end of a turn are part of it', async () => {
      const { read } = talk(mistralHearing());
      expect(read(event('transcription.text.delta', { text: ' Mach' }))).toStrictEqual([
        { kind: 'partial', text: 'Mach' },
      ]);
      expect(read(event('transcription.text.delta', { text: ' das' }))[0]).toStrictEqual({
        kind: 'partial',
        text: 'Mach das',
      });
      expect(read(event('turn.eager_end'))).toStrictEqual([{ kind: 'eager-end' }]);
      expect(read(event('turn.resume'))).toStrictEqual([{ kind: 'resumed' }]);
      const [answer, ending] = read(event('turn.end', { end_reason: 'threshold' }));
      expect(answer).toStrictEqual({ kind: 'answer', message: '{"type":"input_audio.flush_now"}' });
      expect(ending).toStrictEqual({ kind: 'ending' });
      read(event('transcription.text.delta', { text: ' Licht an.' }));
      expect(read(event('transcription.flush_done'))).toStrictEqual([
        { kind: 'turn', text: 'Mach das Licht an.' },
      ]);
      expect(read(event('transcription.text.delta', { text: ' Danke' }))[0]).toStrictEqual({
        kind: 'partial',
        text: 'Danke',
      });
    });
    await it('an answer that comes too late ends nothing', async () => {
      const session = talk(mistralHearing());
      session.read(event('transcription.text.delta', { text: 'Eins' }));
      session.read(event('turn.end'));
      expect(session.late!()).toStrictEqual([{ kind: 'turn', text: 'Eins' }]);
      session.read(event('transcription.text.delta', { text: 'Zwei' }));
      expect(session.read(event('transcription.flush_done'))).toStrictEqual([{ kind: 'alive' }]);
    });
    await it('reads an error by its number', async () => {
      const { read } = talk(mistralHearing());
      for (const [code, lasts] of [
        [402, true],
        ['429', true],
        [500, false],
        ['odd', false],
      ] as const) {
        const [failed] = read(event('error', { error: { message: 'secret', code } }));
        const error = failed?.kind === 'failed' ? failed.error : null;
        expect(error instanceof SpeechRefused).toBe(lasts);
        expect(error !== null && !error.message.includes('secret')).toBe(true);
      }
    });
  });

  await describe('ElevenLabs', async () => {
    const protocol = elevenLabsHearing();
    await it('asks for the end of a turn, a sign of life and no retention promise', async () => {
      const url = protocol.address({ patience: 'normal', language: 'de' });
      expect(
        url.startsWith('wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live'),
      ).toBe(true);
      const query = new URL(url).searchParams;
      expect(query.get('commit_strategy')).toBe('turn_prediction');
      expect(query.get('audio_format')).toBe('pcm_16000');
      expect(query.get('language_code')).toBe('de');
      expect(query.get('enable_logging')).toBe(null);
    });
    await it('stays inside the ranges of the service for every patience', async () => {
      for (const patience of ['short', 'normal', 'long'] as const) {
        const query = new URL(protocol.address({ patience })).searchParams;
        const sure = Number(query.get('end_of_turn_threshold'));
        const pause = Number(query.get('end_of_turn_silence_ms'));
        const silence = Number(query.get('vad_silence_threshold_secs')) * 1000;
        expect(sure >= 0.7 && sure <= 0.95).toBe(true);
        expect(pause >= 100 && pause <= 2500 && pause < silence && silence <= 3000).toBe(true);
        expect(protocol.silenceMs(patience)).toBe(silence);
      }
    });
    await it('ends an utterance with its audio', async () => {
      const sent = json(talk(protocol).cut!(new Float32Array([1]))[0]);
      expect(sent['audio_base_64']).toBe('/38=');
      expect(sent['commit']).toBe(true);
    });
    await it('reads what the service says, and shows none of its words in an error', async () => {
      const session = talk(protocol);
      const read = (value: unknown) => session.read(JSON.stringify(value))[0]!;
      expect(read({ message_type: 'partial_transcript', text: 'Guten' })).toStrictEqual({
        kind: 'partial',
        text: 'Guten',
      });
      expect(read({ message_type: 'committed_transcript', text: 'Guten Tag.' }).kind).toBe('turn');
      expect(read({ message_type: 'session_started' }).kind).toBe('alive');
      expect(read({ message_type: 'something_new' }).kind).toBe('alive');
      expect(session.read('no json')[0]!.kind).toBe('alive');
      for (const type of ['auth_error', 'quota_exceeded', 'transcriber_error', 'invalid_request']) {
        const event = read({ message_type: type, error: 'synthetic-key-0001' });
        expect(event.kind).toBe('failed');
        if (event.kind !== 'failed') continue;
        expect(event.error.message.includes('synthetic')).toBe(false);
        expect(event.error.name === 'SpeechRefused').toBe(type !== 'transcriber_error');
      }
    });
  });
};
