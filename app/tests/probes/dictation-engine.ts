/**
 * Does dictation work on this host? The app's own engine (`dictation-engine.ts`) end to end, with no
 * sound played and the microphone open for about one second.
 *
 * 1. The backend and both models (offline transcribe, streaming) as the app sees them.
 * 2. A German sentence rendered by the local TTS into a WAV. The "player" copies the file instead of
 *    playing it, so nothing is heard.
 * 3. That WAV through `gjsifyTranscriber`, the path push to talk takes.
 * 4. The same speech through the streaming pipeline, the path hands-free takes.
 * 5. The microphone: open, read for ~1 s, stop. Only the chunk count and byte total are printed.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/dictation-engine.ts --app gjs --outfile /tmp/dictation-engine.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/dictation-engine.gjs.mjs
 * ```
 *
 * Exits 1 when a step that should work here fails. `--no-mic` skips step 5. `--wav <file>` (16-bit PCM)
 * replaces step 2 on a host without the voice model; any text heard then counts.
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DICTATION_SAMPLE_RATE,
  gjsifyTranscriber,
  joinFloat32,
  loadGjsify,
} from '../../src/frontends/gui/dictation-engine.ts';

const SENTENCE = 'Hallo Welt, das ist ein kurzer Test.';
const MIC_MS = 1000;
const WAV_ARG = process.argv.indexOf('--wav');
const GIVEN_WAV = WAV_ARG >= 0 ? process.argv[WAV_ARG + 1] : undefined;
/** The synthesized sentence is known; a given recording only has to be heard at all. */
const HEARD = GIVEN_WAV ? /\S/ : /hallo/i;
let failed = false;

function step(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed = true;
}

/** 16-bit PCM WAV → mono Float32 at 16 kHz (linear resample; good enough for a probe). */
function wavTo16k(path: string): Float32Array {
  const bytes = readFileSync(path);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let rate = 0;
  let channels = 1;
  let bits = 16;
  let data: DataView | null = null;
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      data = new DataView(
        bytes.buffer,
        bytes.byteOffset + offset + 8,
        Math.min(size, view.byteLength - offset - 8),
      );
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!data || bits !== 16 || rate === 0) throw new Error(`unexpected WAV (rate ${rate}, bits ${bits})`);
  const frames = Math.floor(data.byteLength / (2 * channels));
  const ratio = rate / DICTATION_SAMPLE_RATE;
  const out = new Float32Array(Math.floor(frames / ratio));
  for (let i = 0; i < out.length; i++) {
    out[i] = data.getInt16(Math.floor(i * ratio) * 2 * channels, true) / 32768;
  }
  return out;
}

async function synthesize(): Promise<string | null> {
  const tts = await import('@gjsify/speech-synthesis');
  const target = join(tmpdir(), `lotsman-dictation-probe-${process.pid}.wav`);
  // Silent: the engine hands us its WAV and we keep a copy instead of playing it.
  const engine = new tts.SherpaEngine({
    player: async (file) => {
      copyFileSync(file, target);
    },
  });
  if (!engine.available) {
    step('tts', false, engine.reason ?? 'not available');
    return null;
  }
  const done = await new Promise<string | null>((resolve) => {
    engine.speak(SENTENCE, 1, {
      onStart: () => {},
      onEnd: () => resolve(target),
      onError: (error) => {
        step('tts', false, error.message);
        resolve(null);
      },
    });
  });
  engine.close();
  if (done) step('tts', true, `rendered to ${target}`);
  return done;
}

async function main(): Promise<void> {
  const started = Date.now();
  let apis;
  try {
    apis = await loadGjsify();
  } catch (error) {
    step('load', false, error instanceof Error ? error.message : String(error));
    return;
  }
  const backend = apis.recognition.backend();
  step('backend', backend.ok, backend.detail);
  step(
    'offline model',
    (await apis.recognition.state()) === 'available',
    `${apis.recognition.model().id}: ${await apis.recognition.state()}`,
  );
  if (apis.streaming) {
    const state = await apis.streaming.state();
    step('streaming model', state === 'available', `${apis.streaming.model().id}: ${state}`);
  } else {
    step('streaming model', false, 'no streaming entry in the manifest');
  }

  const wav = GIVEN_WAV ?? (await synthesize());
  if (wav) {
    const samples = wavTo16k(wav);
    const t0 = Date.now();
    try {
      const result = await gjsifyTranscriber(apis.recognition).transcribe(
        { samples, sampleRate: DICTATION_SAMPLE_RATE },
        { lang: 'de' },
      );
      step(
        'transcribe',
        HEARD.test(result.text),
        `"${result.text}" (${result.engine}, ${Date.now() - t0} ms)`,
      );
    } catch (error) {
      step('transcribe', false, error instanceof Error ? error.message : String(error));
    }

    if (apis.streaming) {
      const t1 = Date.now();
      try {
        const recognizer = await apis.streaming.open({ endOfTurnMs: 800 });
        const opened = Date.now() - t1;
        const texts: string[] = [];
        const collect = (frames: unknown): void => {
          for (const frame of (Array.isArray(frames) ? frames : [frames]) as Array<
            { text?: string } | undefined
          >) {
            if (frame?.text) texts.push(frame.text);
          }
        };
        const chunk = DICTATION_SAMPLE_RATE / 10;
        for (let i = 0; i < samples.length; i += chunk)
          collect(await recognizer.accept(samples.subarray(i, i + chunk)));
        collect(await recognizer.finish());
        recognizer.close();
        const text = texts.at(-1) ?? '';
        step(
          'streaming',
          HEARD.test(texts.join(' ')),
          `"${text}" (load ${opened} ms, total ${Date.now() - t1} ms)`,
        );
      } catch (error) {
        step('streaming', false, error instanceof Error ? error.message : String(error));
      }
    }
  }

  if (!process.argv.includes('--no-mic')) {
    try {
      const session = apis.microphone.open();
      session.start();
      const chunks: Uint8Array[] = [];
      const until = Date.now() + MIC_MS;
      while (Date.now() < until) {
        const chunk = await session.read();
        if (!chunk) break;
        chunks.push(chunk);
      }
      session.stop();
      const samples = joinFloat32(chunks);
      step(
        'microphone',
        !session.synthetic && samples.length > 0,
        `${chunks.length} chunks, ${samples.length} samples, synthetic=${session.synthetic}`,
      );
    } catch (error) {
      step('microphone', false, error instanceof Error ? error.message : String(error));
    }
  }
  console.log(`done in ${Date.now() - started} ms`);
}

await main();
process.exit(failed ? 1 : 0);
