/**
 * ElevenLabs' protocol as plain functions (ADR 0069): what to ask, and what an answer means. No `fetch`, no
 * socket, no key store; the app carries the messages.
 *
 * **A model decides the address.** The v3 and v4 models are spoken by the "text to dialogue" endpoint, here
 * with one voice; the older ones, `eleven_flash_v2_5` among them, by "text to speech".
 *
 * **Nothing the service writes is shown.** An error becomes one of the sentences below, chosen by status and
 * by the code in the body: a body may repeat what was sent.
 */

import { _, fmt } from './i18n.ts';

export const ELEVENLABS_API = 'https://api.elevenlabs.io';
export const ELEVENLABS_SPEECH_MODEL = 'eleven_v4_turbo';
/** Raw 16-bit mono PCM. */
export const ELEVENLABS_SAMPLE_RATE = 24_000;
/** Enough for the melody; the dialogue endpoint allows no more. */
const PREVIOUS_TEXT_MAX = 100;

/** The service said no: asking once more changes nothing. */
export class SpeechRefused extends Error {
  override readonly name = 'SpeechRefused';
}

/** The account's key as a header. Throws in words of our own: an HTTP client may quote a value it rejects. */
export function elevenLabsHeaders(key: string | null): Record<string, string> {
  if (!key) throw new SpeechRefused(_('no API key is stored for ElevenLabs'));
  if (!/^[\x21-\x7e]+$/.test(key)) throw new SpeechRefused(_('the stored API key is not valid'));
  return { 'xi-api-key': key };
}

export interface ElevenLabsSentence {
  readonly text: string;
  readonly voice: string;
  readonly model?: string | undefined;
  /** ISO 639-1, `de`. */
  readonly language?: string | undefined;
  /** The sentence said before this one, so that both join. */
  readonly previous?: string | undefined;
}

/** v3 and v4: "text to dialogue". */
function speaksDialogue(model: string): boolean {
  return /^eleven_v[34]/.test(model);
}

export function elevenLabsSpeechRequest(
  sentence: ElevenLabsSentence,
  key: string | null,
  api = ELEVENLABS_API,
): {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'error';
} {
  const model = sentence.model?.trim() || ELEVENLABS_SPEECH_MODEL;
  const language = sentence.language ? { language_code: sentence.language } : {};
  const format = `output_format=pcm_${ELEVENLABS_SAMPLE_RATE}`;
  const dialogue = speaksDialogue(model);
  // "Not supported by every model", says the vendor about the dialogue endpoint, without a list: left out there.
  const previous = sentence.previous?.trim().slice(-PREVIOUS_TEXT_MAX);
  return {
    url: dialogue
      ? `${api}/v1/text-to-dialogue/stream?${format}`
      : `${api}/v1/text-to-speech/${encodeURIComponent(sentence.voice)}/stream?${format}`,
    method: 'POST',
    // Kept open: the next sentence then needs no new connection.
    headers: { 'Content-Type': 'application/json', Connection: 'keep-alive', ...elevenLabsHeaders(key) },
    body: JSON.stringify(
      dialogue
        ? { inputs: [{ text: sentence.text, voice_id: sentence.voice }], model_id: model, ...language }
        : {
            text: sentence.text,
            model_id: model,
            ...language,
            ...(previous ? { previous_text: previous } : {}),
          },
    ),
    // The key must not follow a redirect to another host.
    redirect: 'error',
  };
}

/** What a status other than 200 means, in the person's words. `body` is only searched for known codes. */
export function elevenLabsProblem(status: number, body = ''): Error {
  if (/quota_exceeded|insufficient_credits/.test(body) || status === 402)
    return new SpeechRefused(_('the credit of the ElevenLabs account is used up'));
  if (/missing_permissions/.test(body))
    return new SpeechRefused(_('the API key does not allow this at ElevenLabs'));
  if (status === 401 || status === 403) return new SpeechRefused(_('ElevenLabs does not accept the API key'));
  if (status === 404 || /voice_not_found/.test(body))
    return new SpeechRefused(_('ElevenLabs does not know this voice any more'));
  if (status === 429) return new SpeechRefused(_('too many requests to ElevenLabs at once'));
  const text = fmt(_('ElevenLabs answered with error {status}'), { status });
  return status >= 400 && status < 500 ? new SpeechRefused(text) : new Error(text);
}

/** A voice of the account, as the preferences list it. */
export interface SpeechVoice {
  readonly id: string;
  readonly name: string;
  /** What tells it from the others: "female, calm". Words of the service, in English. */
  readonly about: string;
  /** Made or cloned by the person. */
  readonly own: boolean;
  /** The service checked it for `language`. */
  readonly fits: boolean;
}

/** `GET /v1/voices`, own voices first, then those checked for `language`, then by name. Odd entries are skipped. */
export function parseElevenLabsVoices(body: unknown, language: string): SpeechVoice[] {
  const list = record(body)?.['voices'];
  const voices: SpeechVoice[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const voice = record(entry);
    const id = text(voice?.['voice_id']);
    if (!voice || !id) continue;
    const labels = record(voice['labels']) ?? {};
    const checked = Array.isArray(voice['verified_languages']) ? voice['verified_languages'] : [];
    voices.push({
      id,
      name: text(voice['name']) ?? id,
      about: [
        labels['gender'],
        labels['age'],
        labels['accent'],
        labels['descriptive'] ?? labels['description'],
      ]
        .map((label) => text(label)?.replace(/_/g, ' '))
        .filter((label) => label !== undefined)
        .join(', '),
      own:
        voice['category'] === 'cloned' ||
        voice['category'] === 'generated' ||
        voice['category'] === 'professional',
      fits:
        text(labels['language']) === language ||
        checked.some((one) => text(record(one)?.['language']) === language),
    });
  }
  const rank = (voice: SpeechVoice): number => (voice.own ? 0 : voice.fits ? 1 : 2);
  return voices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}
