/**
 * Where elbic, Mistral and ElevenLabs take a whole recording, as the vendors document it, on 127.0.0.1: it reads the
 * form, refuses what the real one would refuse, and answers with a sentence of its own. Silence is all it ever gets.
 */
import { createServer } from 'node:http';

import type { HearingVendor } from '@lotsman/core';

import { FAKE_KEY } from './fake-elevenlabs.ts';

export interface FakeRecording {
  readonly path: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly file: { readonly name: string; readonly bytes: Uint8Array };
}

const latin = (bytes: Uint8Array): string => {
  let text = '';
  for (let from = 0; from < bytes.length; from += 0x2000)
    text += String.fromCharCode(...bytes.subarray(from, from + 0x2000));
  return text;
};

/** The parts of a form; `null` when it is not one. */
export function readForm(type: string, body: Uint8Array): Omit<FakeRecording, 'path'> | null {
  const boundary = /^multipart\/form-data; boundary=([\w-]{1,70})$/.exec(type)?.[1];
  const text = latin(body);
  if (!boundary || !text.endsWith(`\r\n--${boundary}--\r\n`)) return null;
  const fields: Record<string, string> = {};
  let file: FakeRecording['file'] | null = null;
  for (const part of text.split(`--${boundary}`).slice(1, -1)) {
    const split = part.indexOf('\r\n\r\n');
    const head = part.slice(0, split);
    const value = part.slice(split + 4, -2);
    const name = / name="([^"]+)"/.exec(head)?.[1];
    if (!name) return null;
    const filename = / filename="([^"]+)"/.exec(head)?.[1];
    if (filename) file = { name: filename, bytes: Uint8Array.from(value, (one) => one.charCodeAt(0)) };
    else fields[name] = value;
  }
  return file && { fields, file };
}

/** What each of them wants, and answers when it is missing. */
function wrong(vendor: HearingVendor, { path, fields, file }: FakeRecording): boolean {
  const wav = latin(file.bytes.subarray(0, 4)) === 'RIFF';
  if (vendor === 'elevenlabs')
    return (
      path !== '/v1/speech-to-text' ||
      fields['model_id'] !== 'scribe_v3' ||
      (fields['file_format'] === 'pcm_s16le_16') === wav
    );
  const model = vendor === 'elbic' ? 'kugel-ear-1' : 'voxtral-mini-transcribe-3';
  return path !== '/v1/audio/transcriptions' || fields['model'] !== model || !wav;
}

export async function fakeRecordingServer(vendor: HearingVendor) {
  const taken: FakeRecording[] = [];
  const state = {
    says: 'Das ist diktiert.',
    /** Answer with this instead. */
    refuse: null as { status: number; body: string; location?: string } | null,
    /** Never answer. */
    silent: false,
    /** Every request, also those that were refused. */
    asked: 0,
  };
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = [];
    request.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    request.on('end', () => {
      state.asked++;
      const answer = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
        response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        response.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (state.silent) return;
      const key =
        vendor === 'elevenlabs' ? request.headers['xi-api-key'] : request.headers['authorization']?.slice(7);
      if (key !== FAKE_KEY) return answer(401, { error: 'Invalid API key', error_code: 'UNAUTHORIZED' });
      if (state.refuse) {
        const { status, body, location } = state.refuse;
        return answer(status, body, location ? { Location: location } : {});
      }
      const body = new Uint8Array(chunks.reduce((sum, { length }) => sum + length, 0));
      let at = 0;
      for (const chunk of chunks) {
        body.set(chunk, at);
        at += chunk.length;
      }
      const form = readForm(request.headers['content-type'] ?? '', body);
      const recording = form && { path: request.url ?? '', ...form };
      if (request.method !== 'POST' || !recording || wrong(vendor, recording))
        return answer(422, { error: 'Invalid transcription request', error_code: 'VALIDATION_ERROR' });
      taken.push(recording);
      answer(200, { text: ` ${state.says} `, language: 'de', words: [] });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    taken,
    close: () => {
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}
