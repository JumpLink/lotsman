/** ElevenLabs' protocol (ADR 0069) as the vendor documents it: requests, refusals, the list of voices. */
import { describe, expect, it } from '@gjsify/unit';
import {
  elevenLabsProblem,
  parseElevenLabsVoices,
  speechAccess,
  speechNeedsKey,
  speechRequest,
  speechRoute,
  speechSettingsProblem,
  SpeechRefused,
  type SpeechProviderSettings,
} from '@lotsman/core';

const VOICE: SpeechProviderSettings = { provider: 'elevenlabs', voice: 'voice/1', voiceName: 'Anna' };
const KEY = 'synthetic-key-0001';
const ACCESS = speechAccess('elevenlabs', { key: KEY });

export default async () => {
  await describe('an ElevenLabs request', async () => {
    await it('goes to the dialogue address for the v4 model, with the language and no context', async () => {
      const request = speechRequest(VOICE, 'Hallo.', ACCESS, { language: 'de', previous: 'Davor.' });
      expect(request.url).toBe(
        'https://api.elevenlabs.io/v1/text-to-dialogue/stream?output_format=pcm_24000',
      );
      expect(request.body).toBe(
        '{"inputs":[{"text":"Hallo.","voice_id":"voice/1"}],"model_id":"eleven_v4_turbo","language_code":"de"}',
      );
      expect(request.headers['xi-api-key']).toBe(KEY);
      expect(request.redirect).toBe('error');
    });
    await it('goes to the voice for an older model, with the end of the sentence before', async () => {
      const request = speechRequest({ ...VOICE, model: 'eleven_flash_v2_5' }, 'Hallo.', ACCESS, {
        previous: `${'x'.repeat(200)}Ende.`,
      });
      expect(request.url).toBe(
        'https://api.elevenlabs.io/v1/text-to-speech/voice%2F1/stream?output_format=pcm_24000',
      );
      const body = JSON.parse(request.body) as Record<string, string>;
      expect(body['previous_text']?.length).toBe(100);
      expect(body['previous_text']?.endsWith('Ende.')).toBe(true);
      expect('language_code' in body).toBe(false);
    });
    await it('never repeats a key it cannot send', async () => {
      for (const key of [null, 'secret\nwith a line', 'sécret']) {
        let problem: unknown;
        try {
          speechRequest(VOICE, 'Hallo.', key === null ? null : speechAccess('elevenlabs', { key }));
        } catch (error) {
          problem = error;
        }
        expect(problem instanceof SpeechRefused).toBe(true);
        expect(String(problem).includes('cret')).toBe(false);
      }
    });
  });

  await describe('ElevenLabs as the voice', async () => {
    await it('needs a key and a chosen voice, and a policy that lets the text out', async () => {
      expect(speechNeedsKey('elevenlabs')).toBe(true);
      expect(speechRoute(VOICE, null)).toBe('remote');
      expect(speechRoute(VOICE, 'local-only')).toBe('local');
      expect(speechRoute({ provider: 'elevenlabs' }, null)).toBe('local');
      expect(speechSettingsProblem(VOICE)).toBe(null);
      expect(typeof speechSettingsProblem({ provider: 'elevenlabs' })).toBe('string');
    });
  });

  await describe('elevenLabsProblem', async () => {
    await it('says what is wrong without repeating the answer', async () => {
      const said = (status: number, body = '') => elevenLabsProblem(status, `${body} ${KEY}`).message;
      expect(said(401).includes('does not accept')).toBe(true);
      expect(said(401, '{"detail":{"status":"quota_exceeded"}}').includes('credit')).toBe(true);
      expect(said(401, '{"detail":{"status":"missing_permissions"}}').includes('allow')).toBe(true);
      expect(said(404).includes('voice')).toBe(true);
      expect(said(503).includes('503')).toBe(true);
      for (const status of [400, 401, 402, 404, 422, 429, 500])
        expect(said(status).includes(KEY)).toBe(false);
    });
    await it('tells what is worth asking again from what is not', async () => {
      expect(elevenLabsProblem(422) instanceof SpeechRefused).toBe(true);
      expect(elevenLabsProblem(500) instanceof SpeechRefused).toBe(false);
    });
  });

  await describe('parseElevenLabsVoices', async () => {
    await it('lists own voices first, then those for the language, and skips what is no voice', async () => {
      const voices = parseElevenLabsVoices(
        {
          voices: [
            { voice_id: 'a', name: 'Zoe', labels: { gender: 'female', age: 'middle_aged' } },
            { voice_id: 'b', name: 'Bert', category: 'premade', verified_languages: [{ language: 'de' }] },
            { voice_id: 'c', name: 'Mine', category: 'cloned' },
            { voice_id: 'd', name: 'Carl', labels: { language: 'de' } },
            { name: 'no id' },
            null,
          ],
        },
        'de',
      );
      expect(voices.map(({ name }) => name).join()).toBe('Mine,Bert,Carl,Zoe');
      expect(voices.at(-1)?.about).toBe('female, middle aged');
      for (const odd of [null, [], {}, { voices: 3 }])
        expect(parseElevenLabsVoices(odd, 'de').length).toBe(0);
    });
  });
};
