/**
 * What the speech probes share: audio in, audio made worse, and the word error of what was heard.
 * Not a probe itself; `hands-free-quality.ts` and `recognition-models.ts` import it.
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DICTATION_SAMPLE_RATE } from '../../src/frontends/gui/dictation-engine.ts';

export function rssMb(): number {
  const match = /VmRSS:\s+(\d+) kB/.exec(readFileSync('/proc/self/status', 'utf8'));
  return match ? Math.round(Number(match[1]) / 1024) : 0;
}

/** Words as a listener would compare them: lower case, no punctuation, hyphens as spaces. */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[-–]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** Word errors (substitutions, insertions, deletions) of `heard` against `said`. */
export function wordErrors(said: string, heard: string): { errors: number; total: number } {
  const a = words(said);
  const b = words(heard);
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return { errors: row[b.length] ?? 0, total: a.length };
}

export function join32(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function floats(bytes: Uint8Array): Float32Array {
  const out = new Float32Array(bytes.byteLength >> 2);
  new Uint8Array(out.buffer).set(bytes.subarray(0, out.length * 4));
  return out;
}

/** A WAV as 16 kHz mono floats, through the package's own reader (it resamples). */
export async function readWav(path: string): Promise<Float32Array> {
  const capture = await import('@gjsify/media-capture');
  const source = capture.openPcmSource({ file: path, sampleRate: DICTATION_SAMPLE_RATE, format: 'F32LE' });
  const chunks: Float32Array[] = [];
  try {
    for (;;) {
      const chunk = await source.read();
      if (chunk === null) break;
      chunks.push(floats(chunk));
    }
  } finally {
    source.stop();
  }
  return join32(chunks);
}

/** A phone on a table: a third of the level, two early reflections, and noise about 15 dB under the voice. */
export function farField(samples: Float32Array): Float32Array {
  const out = new Float32Array(samples.length);
  let power = 0;
  for (let i = 0; i < samples.length; i++) {
    const dry = samples[i] ?? 0;
    const wet = 0.45 * (samples[i - 480] ?? 0) + 0.3 * (samples[i - 1120] ?? 0);
    out[i] = 0.33 * (dry + wet);
    power += (out[i] ?? 0) ** 2;
  }
  const noise = Math.sqrt(power / Math.max(1, samples.length)) * 10 ** (-15 / 20);
  // A fixed sequence, so two runs hear the same noise.
  let seed = 12345;
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    out[i] = (out[i] ?? 0) + noise * 1.73 * (seed / 0x3fffffff - 1);
  }
  return out;
}

export function level(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

/** `text` spoken by the local TTS into a WAV (no sound played), or `null` without a voice. */
export async function synthesize(text: string, index: number | string): Promise<string | null> {
  const tts = await import('@gjsify/speech-synthesis');
  const target = join(tmpdir(), `lotsman-hf-probe-${process.pid}-${index}.wav`);
  const engine = new tts.SherpaEngine({
    // Silent: the engine hands over its WAV and the probe keeps a copy instead of playing it.
    player: async (file) => {
      copyFileSync(file, target);
    },
  });
  if (!engine.available) return null;
  const done = await new Promise<string | null>((resolve) => {
    engine.speak(text, 1, { onStart: () => {}, onEnd: () => resolve(target), onError: () => resolve(null) });
  });
  engine.close();
  return done;
}
