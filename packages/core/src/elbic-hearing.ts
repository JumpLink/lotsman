/**
 * elbic's realtime hearing, `kugel-ear-1`, as plain functions (ADR 0069). elbic is a brand of KugelAudio GmbH.
 *
 * - **The EU server.** `api.elbic.com` may answer from outside the EU, says the vendor.
 * - **There is no message that ends a turn and keeps the connection**: `end_of_speech` ends both, so there is no `cut`.
 * - **It says nothing until somebody speaks**: no greeting, no sign of life.
 * - **A better transcript may follow a turn** (`alternatives`). Too late, the message is out; the spellings that
 *   delay it are switched off.
 */

import {
  brokeOff,
  notReached,
  parsed,
  pcm16Text,
  type HearingEvent,
  type HearingProtocol,
} from './hearing-protocol.ts';
import { creditUsedUp, requestRefused, speechRefusal, VENDOR_NAMES } from './speech-vendor.ts';
import type { Patience } from './turn-end.ts';

export const ELBIC_API = 'https://api.eu.elbic.com';
export const ELBIC_HEARING_MODEL = 'kugel-ear-1';
const SAMPLE_RATE = 16_000;
const SERVICE = VENDOR_NAMES.elbic;
/** Any other code is refused, not ignored. */
const LANGUAGES = 'de en fr it es pt nl pl ro tr cs ru vi ar zh'.split(' ');

const known = (language: string | undefined): { language?: string } =>
  language && LANGUAGES.includes(language) ? { language } : {};

/** The service knows two levels. The cautious one waits longer in the middle of a thought, and less at its end. */
const LEVELS: Readonly<Record<Patience, { level: 'responsive' | 'conservative'; silenceMs: number }>> = {
  short: { level: 'responsive', silenceMs: 3500 },
  normal: { level: 'responsive', silenceMs: 3500 },
  long: { level: 'conservative', silenceMs: 3000 },
};

export function elbicHearing(api = ELBIC_API): HearingProtocol {
  return {
    vendor: 'elbic',
    service: SERVICE,
    sampleRate: SAMPLE_RATE,
    greets: false,
    signsOfLife: false,
    silenceMs: (patience) => LEVELS[patience].silenceMs,
    address: () => `${api.replace(/^http/, 'ws')}/v1/audio/transcriptions/stream`,
    talk: ({ patience, language, project }) => ({
      waits: false,
      open: () => [
        JSON.stringify({
          type: 'config',
          sample_rate: SAMPLE_RATE,
          model: ELBIC_HEARING_MODEL,
          ...known(language),
          turn_detection: 'kugelturn',
          turn_detection_level: LEVELS[patience].level,
          word_alternatives: false,
          ...(project === undefined ? {} : { project_id: project }),
        }),
      ],
      audio: (samples) => JSON.stringify({ type: 'audio_chunk', audio_b64: pcm16Text(samples) }),
      read: (message) => [read(message)],
    }),
    ended: ({ status, code }) => {
      if (code === 4003) return creditUsedUp(SERVICE);
      // A message it cannot read, or audio before a config it accepted.
      if (code === 1003 || code === 1008) return requestRefused(SERVICE);
      if (code !== undefined) return brokeOff(SERVICE);
      return speechRefusal(SERVICE, status) ?? notReached(SERVICE);
    },
    recording: {
      url: `${api}/v1/audio/transcriptions`,
      fields: ({ language, project }) => ({
        model: ELBIC_HEARING_MODEL,
        ...known(language),
        ...(project === undefined ? {} : { project_id: String(project) }),
      }),
    },
  };
}

function read(message: string): HearingEvent {
  const { type, partial_text: text, is_final: final, error_code: problem, error, code } = parsed(message);
  if (type === 'partial') {
    const words = typeof text === 'string' ? text : '';
    return final === true ? { kind: 'turn', text: words } : { kind: 'partial', text: words };
  }
  if (error === undefined && problem === undefined) return { kind: 'alive' };
  const failed = (reason: Error): HearingEvent => ({ kind: 'failed', error: reason });
  if (problem === 'INSUFFICIENT_CREDITS') return failed(creditUsedUp(SERVICE));
  return failed(speechRefusal(SERVICE, typeof code === 'number' ? code : undefined) ?? brokeOff(SERVICE));
}
