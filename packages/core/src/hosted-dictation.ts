/**
 * Dictating through a service (ADR 0069, point 8): a `Transcriber` that sends the recording to whoever hears the
 * conversation, with the recogniser of this device behind it.
 *
 * - **Nothing leaves before the button is let go.** The recording goes out whole, in one request, so a tap and Esc
 *   send nothing, and it is still here when the service fails.
 * - **The person has said yes to this service once** (`firstUse`), and the choice is asked again right before sending.
 * - **The model of this device is not touched while a service hears**: not loaded, not downloaded, not asked for. It
 *   is loaded when the service failed. Where it is not there, the person decides about the recording (`onStuck`):
 *   it is neither thrown away nor is a large download started behind their back.
 * - **Never another service.**
 *
 * Nothing in here logs: audio and words are the person's.
 */

import {
  brokeOff,
  noAnswer,
  notReached,
  parsed,
  pcm16,
  type HearingHow,
  type HearingProtocol,
} from './hearing-protocol.ts';
import { pcm16ToWav, RETRY_AFTER_MS } from './hosted-speech.ts';
import { _, fmt } from './i18n.ts';
import {
  VENDOR_NAMES,
  type SpeechAccess,
  type SpeechAccessSource,
  type SpeechVendor,
} from './speech-vendor.ts';
import type { PcmAudio, Transcriber } from './transcribe.ts';

export interface RecordingRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** One POST that follows no redirect. Rejects when nobody was reached. */
export type SendRecording = (
  request: RecordingRequest,
  signal: AbortSignal,
) => Promise<{ readonly status: number; readonly body: string }>;

/** An answer takes this long at most, and the way there longer with a longer recording: 0.5 s per second of it. */
const ANSWER_MS = 8000;
const PER_SECOND_MS = 500;

/** The recording as the form all three services take. */
export function recordingRequest(
  protocol: HearingProtocol,
  audio: PcmAudio,
  access: SpeechAccess,
  language?: string,
  boundary = `lotsman-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`,
): RecordingRequest {
  const { url, fields, raw } = protocol.recording;
  const how: Pick<HearingHow, 'language' | 'project'> = { language, project: access.project };
  const sound = pcm16(audio.samples);
  const text = new TextEncoder();
  const part = (name: string, rest = ''): string =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${rest}\r\n`;
  const parts = [
    ...Object.entries(fields(how)).map(([name, value]) => text.encode(`${part(name)}\r\n${value}\r\n`)),
    text.encode(
      `${part('file', `; filename="recording.${raw ? 'pcm' : 'wav'}"`)}Content-Type: ${raw ? 'application/octet-stream' : 'audio/wav'}\r\n\r\n`,
    ),
    raw ? sound : pcm16ToWav(sound, audio.sampleRate),
    text.encode(`\r\n--${boundary}--\r\n`),
  ];
  const body = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const bytes of parts) {
    body.set(bytes, at);
    at += bytes.length;
  }
  return {
    url,
    headers: { ...access.headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body,
  };
}

/** What was said, or an error in the person's words; the service's own never come out. */
export function recordingText(protocol: HearingProtocol, status: number, body: string): string {
  if (status !== 200)
    throw protocol.recording.refused?.(status, body.slice(0, 2_000)) ?? protocol.ended({ status });
  const { text } = parsed(body);
  if (typeof text !== 'string') throw brokeOff(protocol.service);
  return text.trim();
}

export interface HostedTranscriberOptions<V extends SpeechVendor> {
  /** `null`: this device. */
  readonly chosen: () => V | null;
  /** Whether the person knows that `vendor` writes down what they dictate, and that they said so. */
  readonly agreed: (vendor: V) => boolean;
  readonly agree: (vendor: V) => void;
  readonly protocol: (vendor: V) => HearingProtocol;
  readonly access: SpeechAccessSource<V>;
  readonly send: SendRecording;
  readonly language?: () => string | undefined;
  readonly now?: () => number;
  readonly answerMs?: number;
}

/** `local` with a service in front of it for one chat (`bind`); unbound it is `local` itself. */
export function hostedTranscriber<V extends SpeechVendor>(
  local: Transcriber,
  options: HostedTranscriberOptions<V>,
): Transcriber {
  const { chosen, agreed, agree, protocol, access, send, language } = options;
  const { now = Date.now, answerMs = ANSWER_MS } = options;
  return {
    ...local,
    bind: ({ voice, onNotice, onChange, onStuck }) => {
      /** This device writes until then: the service failed just now. */
      let restsUntil = 0;
      /** Who works on a recording; `undefined`: nobody does. */
      let at: V | null | undefined;
      const wanted = (): V | null => (voice === null || voice === 'any' ? chosen() : null);
      const remote = (): V | null => {
        const vendor = wanted();
        return vendor !== null && agreed(vendor) ? vendor : null;
      };
      const next = (): V | null => (now() < restsUntil ? null : remote());
      const busy = (who: V | null | undefined): void => {
        at = who;
        onChange?.();
      };

      /** `null`: the choice changed before anything was sent. */
      const ask = async (vendor: V, audio: PcmAudio, signal?: AbortSignal): Promise<string | null> => {
        const service = protocol(vendor);
        const headers = await access(vendor);
        if (signal?.aborted || remote() !== vendor) return null;
        const controller = new AbortController();
        const stop = (): void => controller.abort();
        signal?.addEventListener('abort', stop, { once: true });
        const seconds = audio.samples.length / audio.sampleRate;
        let late = false;
        const timer = setTimeout(
          () => {
            late = true;
            stop();
          },
          answerMs + seconds * PER_SECOND_MS,
        );
        try {
          const request = recordingRequest(service, audio, headers, language?.());
          const answer = await send(request, controller.signal).catch(() => {
            // Whatever went wrong has words of its own, which are not for the screen.
            throw late ? noAnswer(service.service) : notReached(service.service);
          });
          return recordingText(service, answer.status, answer.body);
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', stop);
        }
      };

      return {
        ...local,
        get service(): string | undefined {
          const who = at === undefined ? next() : at;
          return who === null ? undefined : VENDOR_NAMES[who];
        },
        firstUse: () => {
          const vendor = wanted();
          if (vendor === null || agreed(vendor)) return null;
          return { service: VENDOR_NAMES[vendor], agree: () => agree(vendor) };
        },
        availability: async () =>
          wanted() === null ? local.availability() : { kind: 'ready', local: false },
        prepare: async () => {
          if (next() === null) await local.prepare?.();
        },
        async transcribe(input, how = {}) {
          const { signal } = how;
          try {
            for (;;) {
              const vendor = typeof input === 'string' ? null : next();
              busy(vendor);
              if (vendor === null) return await local.transcribe(input, how);
              let reason: string;
              try {
                const text = await ask(vendor, input as PcmAudio, signal);
                if (text !== null) return { text, language: how.lang ?? '', engine: VENDOR_NAMES[vendor] };
                if (signal?.aborted) throw aborted();
                continue;
              } catch (error) {
                if (signal?.aborted) throw error;
                reason = error instanceof Error ? error.message : String(error);
              }
              busy(null);
              if ((await local.availability()).kind === 'ready') {
                restsUntil = now() + RETRY_AFTER_MS;
                onNotice?.(fmt(_('This device writes it down now: {reason}.'), { reason }));
              } else if (!(await onStuck(reason, signal))) throw new Error(reason);
              if (signal?.aborted) throw aborted();
            }
          } finally {
            busy(undefined);
          }
        },
      };
    },
  };
}

/** Never shown: core drops the answer of a cancelled recording. */
const aborted = (): Error => Object.assign(new Error('transcription aborted'), { name: 'AbortError' });
