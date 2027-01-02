/**
 * Mistral's realtime hearing, `voxtral-mini-transcribe-realtime-3`, as plain functions (ADR 0069).
 *
 * - **The service speaks first**, and its settings are fixed with the first audio: both wait for `session.created`.
 * - **Text is only ever added**, in pieces that carry their own spaces.
 * - **The last words come after the end of the turn.** So the end asks for them (`flush_now`), and the turn is whole
 *   when they are there (`flush_done`). The vendor describes both, but not together with its turn detection: when
 *   no answer comes, the turn closes after the time by which the words have to be there anyway.
 * - **The global server.** Whether the one in the EU hears in real time is not documented, and the vendor promises no
 *   place for this one.
 */

import {
  brokeOff,
  notReached,
  parsed,
  pcm16Text,
  type HearingEvent,
  type HearingProtocol,
  type HearingTalk,
} from './hearing-protocol.ts';
import { requestRefused, speechRefusal, VENDOR_NAMES } from './speech-vendor.ts';
import type { Patience } from './turn-end.ts';

export const MISTRAL_API = 'https://api.mistral.ai';
export const MISTRAL_HEARING_MODEL = 'voxtral-mini-transcribe-realtime-3';
/** The realtime model takes no recordings. */
export const MISTRAL_RECORDING_MODEL = 'voxtral-mini-transcribe-3';
const SAMPLE_RATE = 16_000;
const SERVICE = VENDOR_NAMES.mistral;
/** How long the model listens on before it writes a word down: the vendor's starting point. */
const DELAY_MS = 480;
/** The delay, and time for the way back. */
const LATE_MS = DELAY_MS + 320;

/** *Short* is the vendor's "aggressive", *Normal* its default. *Long* is a first guess, to be measured with people. */
const TURNS: Readonly<Record<Patience, { eager: number; end: number; pauseMs: number; silenceMs: number }>> =
  {
    short: { eager: 0.4, end: 0.33, pauseMs: 300, silenceMs: 2500 },
    normal: { eager: 0.5, end: 0.33, pauseMs: 500, silenceMs: 3000 },
    long: { eager: 0.5, end: 0.25, pauseMs: 1000, silenceMs: 4000 },
  };

export function mistralHearing(api = MISTRAL_API): HearingProtocol {
  return {
    vendor: 'mistral',
    service: SERVICE,
    sampleRate: SAMPLE_RATE,
    greets: true,
    signsOfLife: false,
    silenceMs: (patience) => TURNS[patience].silenceMs,
    address: () =>
      `${api.replace(/^http/, 'ws')}/v1/audio/transcriptions/realtime?model=${MISTRAL_HEARING_MODEL}`,
    talk: ({ patience, language }) => talk(patience, language),
    ended: ({ status, code }) => {
      if (code === 1008) return requestRefused(SERVICE);
      if (code !== undefined) return brokeOff(SERVICE);
      return speechRefusal(SERVICE, status) ?? notReached(SERVICE);
    },
    recording: {
      url: `${api}/v1/audio/transcriptions`,
      fields: ({ language }) => ({ model: MISTRAL_RECORDING_MODEL, ...(language ? { language } : {}) }),
    },
  };
}

function talk(patience: Patience, language: string | undefined): HearingTalk {
  const turns = TURNS[patience];
  const settings = JSON.stringify({
    type: 'session.update',
    session: {
      audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
      ...(language ? { language } : {}),
      target_streaming_delay_ms: DELAY_MS,
      turn_detection: {
        start_threshold: 0.5,
        eager_end_threshold: turns.eager,
        end_threshold: turns.end,
        min_silence_ms: turns.pauseMs,
        end_timeout_ms: turns.silenceMs,
      },
    },
  });
  const flush = JSON.stringify({ type: 'input_audio.flush_now' });
  const audio = (samples: Float32Array): string =>
    JSON.stringify({ type: 'input_audio.append', audio: pcm16Text(samples) });
  let text = '';
  /** Flushes on their way, and how many of them nobody waits for any more. */
  let flushing = 0;
  let stale = 0;
  const whole = (): HearingEvent => {
    const turn: HearingEvent = { kind: 'turn', text: text.trim() };
    text = '';
    return turn;
  };
  return {
    waits: true,
    lateMs: LATE_MS,
    open: () => [],
    audio,
    cut: (samples) => {
      flushing++;
      return [audio(samples), flush];
    },
    late: () => {
      stale = flushing;
      return [whole()];
    },
    read: (message) => {
      const { type, text: more, error } = parsed(message);
      switch (type) {
        case 'session.created':
          return [{ kind: 'answer', message: settings }, { kind: 'ready' }];
        case 'transcription.text.delta':
          if (typeof more === 'string') text += more;
          return [{ kind: 'partial', text: text.trim() }];
        case 'turn.eager_end':
          return [{ kind: 'eager-end' }];
        case 'turn.resume':
          return [{ kind: 'resumed' }];
        case 'turn.end':
          flushing++;
          return [{ kind: 'answer', message: flush }, { kind: 'ending' }];
        case 'transcription.flush_done':
          if (flushing > 0) flushing--;
          if (stale === 0) return [whole()];
          stale--;
          return [{ kind: 'alive' }];
        case 'error': {
          const { code } = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown };
          const status = typeof code === 'number' || typeof code === 'string' ? Number(code) : undefined;
          return [{ kind: 'failed', error: speechRefusal(SERVICE, status) ?? brokeOff(SERVICE) }];
        }
        default:
          return [{ kind: 'alive' }];
      }
    },
  };
}
