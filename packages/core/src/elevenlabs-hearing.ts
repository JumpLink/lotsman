/**
 * ElevenLabs' realtime hearing, `scribe_v3_live`, as plain functions (ADR 0069).
 *
 * The early guess of a turn's end (`eager_end_of_turn`) is not asked for: nothing is done with it. Zero retention
 * (`enable_logging=false`) is for enterprise customers only and is neither sent nor promised.
 */

import { ELEVENLABS_API, elevenLabsHeaders, SpeechRefused } from './elevenlabs.ts';
import type { HearingEvent, HearingProtocol } from './hosted-hearing.ts';
import { _, fmt } from './i18n.ts';
import type { Patience } from './turn-end.ts';

export const ELEVENLABS_HEARING_MODEL = 'scribe_v3_live';
const SAMPLE_RATE = 16_000;
/** With audio coming in, the service answers at least this often. Its range is 500 to 10,000. */
const SIGN_OF_LIFE_MS = 1000;

/**
 * How sure the service must be that the person has finished (0.7 to 0.95, 0.9 is its own choice), the silence
 * after which half as sure is enough, and the silence that ends the turn in any case (at most 3 s). A first
 * guess: to be measured with people.
 */
const ENDS: Readonly<Record<Patience, { sure: number; pauseMs: number; silenceMs: number }>> = {
  short: { sure: 0.8, pauseMs: 500, silenceMs: 1200 },
  normal: { sure: 0.9, pauseMs: 1000, silenceMs: 2000 },
  long: { sure: 0.95, pauseMs: 2000, silenceMs: 3000 },
};

export function elevenLabsHearing(api = ELEVENLABS_API): HearingProtocol {
  return {
    service: 'ElevenLabs',
    sampleRate: SAMPLE_RATE,
    silenceMs: (patience) => ENDS[patience].silenceMs,
    request(key, { patience, language }) {
      const ends = ENDS[patience];
      const query = new URLSearchParams({
        model_id: ELEVENLABS_HEARING_MODEL,
        ...(language ? { language_code: language } : {}),
        audio_format: `pcm_${SAMPLE_RATE}`,
        commit_strategy: 'turn_prediction',
        end_of_turn_threshold: String(ends.sure),
        end_of_turn_silence_ms: String(ends.pauseMs),
        vad_silence_threshold_secs: String(ends.silenceMs / 1000),
        keepalive_interval_ms: String(SIGN_OF_LIFE_MS),
      });
      return {
        url: `${api.replace(/^http/, 'ws')}/v1/speech-to-text/realtime?${query.toString()}`,
        headers: elevenLabsHeaders(key),
      };
    },
    audio: (samples, commit = false) =>
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: base64(pcm16(samples)),
        commit,
        sample_rate: SAMPLE_RATE,
      }),
    read,
  };
}

function read(message: string): HearingEvent {
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return { kind: 'alive' };
  }
  const { message_type: type, text } = (typeof value === 'object' && value !== null ? value : {}) as {
    message_type?: unknown;
    text?: unknown;
  };
  const words = typeof text === 'string' ? text : '';
  switch (type) {
    case 'partial_transcript':
    case 'eager_end_of_turn':
    case 'turn_resumed':
      return { kind: 'partial', text: words };
    case 'committed_transcript':
    case 'committed_transcript_with_timestamps':
      return { kind: 'turn', text: words };
    case 'auth_error':
      return refused(_('ElevenLabs does not accept the API key'));
    case 'quota_exceeded':
      return refused(_('the credit of the ElevenLabs account is used up'));
    case 'unaccepted_terms':
      return refused(_('the terms of ElevenLabs have not been accepted in the account'));
    case 'invalid_request':
      return refused(_('ElevenLabs refused the request'));
    case 'rate_limited':
      return refused(_('too many requests to ElevenLabs at once'));
    case 'resource_exhausted':
    case 'queue_overflow':
    case 'transcriber_error':
    case 'input_error':
    case 'chunk_size_exceeded':
    case 'insufficient_audio_activity':
    case 'session_time_limit_exceeded':
    case 'error':
      // Which of them is no use to the person, and it may be over with the next connection.
      return { kind: 'failed', error: new Error(fmt(_('{service} broke off'), { service: 'ElevenLabs' })) };
    default:
      // `commit_throttled` among them: a commit that is not answered is noticed by itself.
      return { kind: 'alive' };
  }
}

const refused = (text: string): HearingEvent => ({ kind: 'failed', error: new SpeechRefused(text) });

/** 16 bit, little-endian. */
export function pcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(value * 32767), true);
  });
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let from = 0; from < bytes.length; from += 0x2000)
    text += String.fromCharCode(...bytes.subarray(from, from + 0x2000));
  return btoa(text);
}
