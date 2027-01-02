/**
 * ElevenLabs' realtime hearing, `scribe_v3_live`, as plain functions (ADR 0069).
 *
 * The early guess of a turn's end (`eager_end_of_turn`) is not asked for: nothing is done with it. Zero retention
 * (`enable_logging=false`) is for enterprise customers only and is neither sent nor promised.
 */

import { ELEVENLABS_API, elevenLabsProblem } from './elevenlabs.ts';
import {
  brokeOff,
  notReached,
  parsed,
  pcm16Text,
  type HearingEvent,
  type HearingProtocol,
} from './hearing-protocol.ts';
import { _ } from './i18n.ts';
import { creditUsedUp, requestRefused, speechRefusal, SpeechRefused, VENDOR_NAMES } from './speech-vendor.ts';
import type { Patience } from './turn-end.ts';

export const ELEVENLABS_HEARING_MODEL = 'scribe_v3_live';
export const ELEVENLABS_RECORDING_MODEL = 'scribe_v3';
const SAMPLE_RATE = 16_000;
const SERVICE = VENDOR_NAMES.elevenlabs;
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
  const audio = (samples: Float32Array, commit = false): string =>
    JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: pcm16Text(samples),
      commit,
      sample_rate: SAMPLE_RATE,
    });
  return {
    vendor: 'elevenlabs',
    service: SERVICE,
    sampleRate: SAMPLE_RATE,
    greets: true,
    signsOfLife: true,
    silenceMs: (patience) => ENDS[patience].silenceMs,
    address: ({ patience, language }) => {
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
      return `${api.replace(/^http/, 'ws')}/v1/speech-to-text/realtime?${query.toString()}`;
    },
    talk: () => ({
      waits: false,
      open: () => [],
      audio: (samples) => audio(samples),
      cut: (samples) => [audio(samples, true)],
      read: (message) => [read(message)],
    }),
    ended: ({ status, code }) =>
      code === undefined ? (speechRefusal(SERVICE, status) ?? notReached(SERVICE)) : brokeOff(SERVICE),
    recording: {
      url: `${api}/v1/speech-to-text`,
      fields: ({ language }) => ({
        model_id: ELEVENLABS_RECORDING_MODEL,
        file_format: 'pcm_s16le_16',
        timestamps_granularity: 'none',
        // Otherwise "(laughter)" stands in the message.
        tag_audio_events: 'false',
        ...(language ? { language_code: language } : {}),
      }),
      // "Latency will be lower", says the vendor.
      raw: true,
      refused: elevenLabsProblem,
    },
  };
}

function read(message: string): HearingEvent {
  const { message_type: type, text } = parsed(message);
  const words = typeof text === 'string' ? text : '';
  switch (type) {
    case 'partial_transcript':
      return { kind: 'partial', text: words };
    case 'eager_end_of_turn':
      return { kind: 'eager-end' };
    case 'turn_resumed':
      return { kind: 'resumed' };
    case 'committed_transcript':
    case 'committed_transcript_with_timestamps':
      return { kind: 'turn', text: words };
    case 'auth_error':
      return failed(speechRefusal(SERVICE, 401)!);
    case 'quota_exceeded':
      return failed(creditUsedUp(SERVICE));
    case 'unaccepted_terms':
      return failed(new SpeechRefused(_('the terms of ElevenLabs have not been accepted in the account')));
    case 'invalid_request':
      return failed(requestRefused(SERVICE));
    case 'rate_limited':
      return failed(speechRefusal(SERVICE, 429)!);
    case 'resource_exhausted':
    case 'queue_overflow':
    case 'transcriber_error':
    case 'input_error':
    case 'chunk_size_exceeded':
    case 'insufficient_audio_activity':
    case 'session_time_limit_exceeded':
    case 'error':
      // Which of them is no use to the person, and it may be over with the next connection.
      return failed(brokeOff(SERVICE));
    default:
      // `commit_throttled` among them: a commit that is not answered is noticed by itself.
      return { kind: 'alive' };
  }
}

const failed = (error: Error): HearingEvent => ({ kind: 'failed', error });
