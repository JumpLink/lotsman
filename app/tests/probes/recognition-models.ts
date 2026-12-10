/**
 * Which recognition model hears German best on this host, and what does it cost? One sherpa-onnx
 * transducer per run (its own process, so the memory figure is that model's alone): load time, the
 * memory it takes, and per recording the text, the word error and the decode time, on the samples as
 * they are and made worse the way a phone on a table hears them (`farField`).
 *
 * Two sets are heard. `--set file.json` (`[{ "file": "a.wav", "text": "what is said", "set": "name" }]`)
 * is recordings of people; keep those outside the repository (ADR 0010 measured MInDS-14 de-DE and
 * MLS German). `--hard` adds sixteen synthetic sentences a developer says, with English loanwords
 * and the project names, spoken by the local TTS, and counts how many of the terms survive. A
 * synthetic voice is easy to hear, so the hard set says more about the vocabulary than about the ear.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/recognition-models.ts --app gjs --outfile /tmp/rec-models.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/rec-models.gjs.mjs --model ~/.cache/gjsify/models/speech/parakeet-tdt-0.6b-v3-int8 --set recordings.json --hard
 * ./node_modules/.bin/gjsify run /tmp/rec-models.gjs.mjs --model ~/.cache/gjsify/models/speech/zipformer-de-kroko --streaming --set recordings.json
 * ```
 *
 * `--threads n` (default 2, what the app uses), `--decoding m` (sherpa-onnx `decoding_method`), `--type t` (sherpa-onnx `model_type`, default
 * `nemo_transducer`; ignored with `--streaming`), `--no-far` skips the far-field pass. Measures
 * only; it always exits 0 unless the model does not load.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { DICTATION_SAMPLE_RATE } from '../../src/frontends/gui/dictation-engine.ts';

import { farField, readWav, rssMb, synthesize, wordErrors, words } from './speech-kit.ts';

/** Everyday developer German; synthetic, nobody's real words. The terms are what must survive. */
const HARD: ReadonlyArray<{ readonly text: string; readonly terms: readonly string[] }> = [
  { text: 'Lotsman soll die Sitzung im Hintergrund weiterlaufen lassen.', terms: ['Lotsman'] },
  {
    text: 'Der Composer in Priel braucht noch einen Reftest für den Button.',
    terms: ['Composer', 'Priel', 'Button'],
  },
  {
    text: 'Mach bitte einen Commit und öffne danach einen Pull Request auf GitHub.',
    terms: ['Commit', 'Pull Request', 'GitHub'],
  },
  { text: 'Das Flatpak-Manifest zeigt noch auf den alten Pin im Submodul.', terms: ['Flatpak', 'Submodul'] },
  { text: 'Starte den Build und prüfe, ob der Bundler die Typelibs findet.', terms: ['Build', 'Bundler'] },
  {
    text: 'Im Push-to-talk-Modus soll das Offline-Modell geladen bleiben.',
    terms: ['Push to talk', 'Offline'],
  },
  { text: 'Der Merge-Konflikt liegt in der Datei im Workspace.', terms: ['Merge', 'Workspace'] },
  { text: 'Schick mir den Screenshot vom Fenster der Session.', terms: ['Screenshot', 'Session'] },
  {
    text: 'Okay, merkwürdig, der Konversationsmodus, also der freihändige Modus, scheint anders zu sein.',
    terms: ['Konversationsmodus'],
  },
  {
    text: 'Wenn ich den Push-to-talk-Modus zum Sprechen verwende, dann funktioniert das deutlich besser.',
    terms: ['Push to talk'],
  },
  { text: 'Bitte fasse mir die letzten drei Änderungen im Repository kurz zusammen.', terms: ['Repository'] },
  { text: 'Starte den Build noch einmal und sag mir, ob die Tests grün sind.', terms: ['Build', 'Tests'] },
  { text: 'Öffne die Datei mit den Einstellungen und ändere den Wert auf zwanzig Sekunden.', terms: [] },
  {
    text: 'Ich möchte, dass du den Fehler im Composer suchst und einen Commit dafür machst.',
    terms: ['Composer', 'Commit'],
  },
  { text: 'Welche Sitzungen laufen gerade, und wartet eine davon auf eine Antwort von mir?', terms: [] },
  { text: 'Das Mikrofon soll sofort aufnehmen, auch wenn das Modell noch geladen wird.', terms: [] },
];

const arg = (name: string): string | undefined =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const modelDir = arg('--model');
const setFile = arg('--set');
const threads = Number(arg('--threads') ?? 2);
const modelType = arg('--type') ?? 'nemo_transducer';
const decoding = arg('--decoding');
const streaming = process.argv.includes('--streaming');
const hard = process.argv.includes('--hard');
const noFar = process.argv.includes('--no-far');

interface SherpaStream {
  accept(rate: number, samples: number[]): void;
  decode(): void;
  is_ready?(): boolean;
  input_finished?(): void;
  get_text(): string;
  close(): void;
}
interface SherpaRecognizer {
  create_stream(hotwords: string | null): SherpaStream;
  close(): void;
}
interface Sherpa {
  OfflineRecognizer: new (props: Record<string, unknown>) => SherpaRecognizer;
  OnlineRecognizer: new (props: Record<string, unknown>) => SherpaRecognizer;
}

const now = (): number => Date.now();

/** The first of `names` that exists in the model directory: sherpa-onnx ships int8 and float names. */
function file(dir: string, ...names: string[]): string {
  for (const name of names) if (existsSync(join(dir, name))) return join(dir, name);
  throw new Error(`none of ${names.join(', ')} in ${dir}`);
}

function decode(recognizer: SherpaRecognizer, samples: Float32Array): string {
  const stream = recognizer.create_stream(null);
  try {
    if (!streaming) {
      stream.accept(DICTATION_SAMPLE_RATE, samples as unknown as number[]);
      stream.decode();
      return stream.get_text().trim();
    }
    // A streaming model wants its audio in pieces and a tail of silence to give up its last words.
    const padded = new Float32Array(samples.length + DICTATION_SAMPLE_RATE * 1.5);
    padded.set(samples);
    for (let at = 0; at < padded.length; at += 1600) {
      stream.accept(DICTATION_SAMPLE_RATE, padded.subarray(at, at + 1600) as unknown as number[]);
      while (stream.is_ready?.()) stream.decode();
    }
    stream.input_finished?.();
    while (stream.is_ready?.()) stream.decode();
    return stream.get_text().trim();
  } finally {
    stream.close();
  }
}

interface Row {
  errors: number;
  total: number;
  ms: number;
  seconds: number;
}
const table = new Map<string, Row>();
function score(name: string, said: string, heard: string, ms: number, seconds: number): void {
  const { errors, total } = wordErrors(said, heard);
  const row = table.get(name) ?? { errors: 0, total: 0, ms: 0, seconds: 0 };
  table.set(name, {
    errors: row.errors + errors,
    total: row.total + total,
    ms: row.ms + ms,
    seconds: row.seconds + seconds,
  });
  console.log(
    `     ${name.padEnd(10)} ${String(errors).padStart(2)}/${total}  ${String(ms).padStart(5)} ms  "${heard}"`,
  );
}

async function main(): Promise<number> {
  if (!modelDir) {
    console.log('FAIL --model <directory> is required');
    return 1;
  }
  const native = await import('@gjsify/sherpa-native');
  const sherpa = native.loadNativeSherpa() as unknown as Sherpa | null;
  if (sherpa === null) {
    console.log('FAIL no sherpa-onnx backend on this host');
    return 1;
  }
  const props = {
    encoder: file(modelDir, 'encoder.int8.onnx', 'encoder.onnx'),
    decoder: file(modelDir, 'decoder.int8.onnx', 'decoder.onnx'),
    joiner: file(modelDir, 'joiner.int8.onnx', 'joiner.onnx'),
    tokens: file(modelDir, 'tokens.txt'),
    sample_rate: DICTATION_SAMPLE_RATE,
    num_threads: threads,
    ...(decoding ? { decoding_method: decoding } : {}),
  };
  const base = rssMb();
  const loading = now();
  const recognizer = streaming
    ? new sherpa.OnlineRecognizer(props)
    : new sherpa.OfflineRecognizer({ ...props, model_type: modelType });
  // The model opens off the main loop in this binding (`open_async`), never synchronously.
  await native.openAsync(recognizer as unknown as Parameters<typeof native.openAsync>[0]);
  const loadMs = now() - loading;
  // The first decode pays for the session's warm-up and its arenas; it is not a sentence's cost.
  decode(recognizer, new Float32Array(DICTATION_SAMPLE_RATE));
  console.log(
    `ok   ${modelDir.split('/').pop()}: loaded in ${loadMs} ms, +${rssMb() - base} MB, ${threads} threads`,
  );

  const hear = (group: string, said: string, clean: Float32Array): string => {
    const seconds = clean.length / DICTATION_SAMPLE_RATE;
    let start = now();
    const heard = decode(recognizer, clean);
    score(`${group} file`, said, heard, now() - start, seconds);
    if (!noFar) {
      const far = farField(clean);
      start = now();
      score(`${group} far`, said, decode(recognizer, far), now() - start, seconds);
    }
    return heard;
  };

  const recordings = setFile
    ? (JSON.parse(readFileSync(setFile, 'utf8')) as Array<{ file: string; text: string; set?: string }>)
    : [];
  for (const [index, recording] of recordings.entries()) {
    console.log(`\n${index + 1}. [${recording.set ?? 'rec'}] "${recording.text}"`);
    hear(recording.set ?? 'rec', recording.text, await readWav(recording.file));
  }

  let termsSaid = 0;
  let termsHeard = 0;
  const lost: string[] = [];
  for (const [index, sentence] of (hard ? HARD : []).entries()) {
    const wav = await synthesize(sentence.text, `hard-${index}`);
    if (!wav) {
      console.log('FAIL no local voice to speak the hard sentences');
      break;
    }
    console.log(`\n${index + 1}. [hard] "${sentence.text}"`);
    const heard = words(hear('hard', sentence.text, await readWav(wav))).join(' ');
    for (const term of sentence.terms) {
      termsSaid++;
      // Written apart or together is the same word to a reader: "Pull Request", "pullrequest".
      if (heard.replace(/ /g, '').includes(words(term).join(''))) termsHeard++;
      else lost.push(term);
    }
  }

  console.log('\nword error, decode time per sentence, per second of audio:');
  for (const [name, row] of table) {
    const count = recordings.filter((r) => name.startsWith(`${r.set ?? 'rec'} `)).length || HARD.length;
    console.log(
      `  ${name.padEnd(12)} ${((100 * row.errors) / Math.max(1, row.total)).toFixed(1).padStart(5)} %   ` +
        `${Math.round(row.ms / count)} ms   ${Math.round(row.ms / Math.max(1, row.seconds))} ms/s`,
    );
  }
  if (hard)
    console.log(`  terms heard ${termsHeard}/${termsSaid}${lost.length ? `, lost: ${lost.join(', ')}` : ''}`);
  console.log(`  resident ${rssMb()} MB (+${rssMb() - base} MB over the process without a model)`);
  recognizer.close();
  return 0;
}

process.exit(await main());
