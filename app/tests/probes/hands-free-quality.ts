/**
 * Is a conversation heard as well as push to talk? The same German speech through the streaming
 * model (all a conversation had until 2026-12-09) and through the offline model (push to talk's),
 * with the word error of each against what was said, on this host and with no sound played.
 *
 * Eight sentences come from the local TTS. **A synthetic voice does not tell the two models apart**
 * (both hear it nearly perfectly), so the number that matters needs recordings of people:
 * `--set file.json` with `[{ "file": "a.wav", "text": "what is said", "set": "name" }]`. Keep those
 * outside the repository; public corpora (MLS German, MInDS-14 de-DE) are what ADR 0010 measured.
 *
 * Each recording is heard:
 *
 * - `file`: the samples straight into each model;
 * - `far`: the same made worse the way a phone on a table hears them (a third of the level, a short
 *   room echo, noise 15 dB under the voice);
 * - `capture` (`--capture`): played into a null sink and captured from its monitor through
 *   `pipewiresrc`, the element the microphone uses;
 * - `talk streaming`: the far audio at real-time pace through core's `HandsFree` over the app's own
 *   engine, and the time from the last sample to the text being sent.
 *
 * It measures and decides nothing. What it decided once (2026-12-10, ADR 0010): hearing each
 * utterance of a conversation a second time with the offline model was no better on clean speech,
 * clearly worse far from the microphone, and cost 4 to 6 s per turn and a second model in memory.
 *
 * The echo canceller is deliberately not in here: loading it with its capture pointed at the null
 * sink's monitor stopped the PipeWire daemon answering on the OnePlus 6T (2026-12-09).
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/hands-free-quality.ts --app gjs --outfile /tmp/hf-quality.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/hf-quality.gjs.mjs --set recordings.json
 * ./node_modules/.bin/gjsify run /tmp/hf-quality.gjs.mjs --recordings-only --no-talk --set recordings.json
 * ```
 *
 * Exits 1 only when a model or a voice is missing.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { handsFree, type PcmSource } from '@lotsman/core';

import {
  DICTATION_SAMPLE_RATE,
  gjsifyConversation,
  gjsifyTranscriber,
  loadGjsify,
  type GjsifyApis,
  type MicrophoneSession,
} from '../../src/frontends/gui/dictation-engine.ts';

import { farField, floats, join32, level, readWav, rssMb, synthesize, wordErrors } from './speech-kit.ts';

/** Everyday German with the English terms a developer says; synthetic, nobody's real words. */
const SENTENCES = [
  'Okay, merkwürdig, der Konversationsmodus, also der freihändige Modus, scheint anders zu sein.',
  'Wenn ich den Push-to-talk-Modus zum Sprechen verwende, dann funktioniert das deutlich besser.',
  'Bitte fasse mir die letzten drei Änderungen im Repository kurz zusammen.',
  'Starte den Build noch einmal und sag mir, ob die Tests grün sind.',
  'Öffne die Datei mit den Einstellungen und ändere den Wert auf zwanzig Sekunden.',
  'Ich möchte, dass du den Fehler im Composer suchst und einen Commit dafür machst.',
  'Welche Sitzungen laufen gerade, und wartet eine davon auf eine Antwort von mir?',
  'Das Mikrofon soll sofort aufnehmen, auch wenn das Modell noch geladen wird.',
];
const SINK = `lotsman-hf-probe-${process.pid}`;
const withCapture = process.argv.includes('--capture');
const recordingsOnly = process.argv.includes('--recordings-only');
/** `--set file.json`: recordings of people, `[{ file, text, set? }]`; never in the repository. */
const setFile = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : undefined;
interface Recording {
  readonly file: string;
  readonly text: string;
  readonly set?: string;
}
const recordings: Recording[] = setFile ? (JSON.parse(readFileSync(setFile, 'utf8')) as Recording[]) : [];
let count = 0;
const noTalk = process.argv.includes('--no-talk');
const END_OF_TURN_MS = 1200;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const now = (): number => Date.now();
let failed = false;

/** The streaming model alone, as a conversation used it: every endpoint's text, then the tail. */
async function streamed(apis: GjsifyApis, samples: Float32Array): Promise<string> {
  const recognizer = await apis.streaming!.open({ endOfTurnMs: END_OF_TURN_MS });
  const parts: string[] = [];
  const padded = join32([samples, new Float32Array(DICTATION_SAMPLE_RATE * 2)]);
  for (let at = 0; at < padded.length; at += 1600) {
    const frame = recognizer.accept(padded.subarray(at, at + 1600));
    if (frame.endpoint) {
      if (frame.text.trim()) parts.push(frame.text.trim());
      recognizer.reset?.();
    }
    // Decoding holds the main loop; give the capture and the timers a turn.
    if (at % 16000 === 0) await sleep(0);
  }
  const tail = recognizer.finish().text.trim();
  if (tail) parts.push(tail);
  recognizer.close();
  return parts.join(' ');
}

/** A node that exists while the returned `pw-cli` child does. */
async function pwCli(command: string): Promise<ChildProcess> {
  const child = spawn('sh', ['-c', '{ cat; echo quit; } | pw-cli'], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin?.write(`${command}\n`);
  await sleep(1500);
  return child;
}

interface GstLike {
  init(argv: null): void;
  ElementFactory: {
    make(factory: string, name: null): { target_object: string; stream_properties: unknown } | null;
  };
  Structure: { from_string(text: string): [unknown, unknown] };
}

/** The null sink's monitor as a capture, through the element the microphone uses. */
async function monitorSession(): Promise<() => MicrophoneSession> {
  const capture = await import('@gjsify/media-capture');
  const gst = 'gi://Gst?version=1.0';
  const Gst = ((await import(gst)) as { default: GstLike }).default;
  return () => {
    Gst.init(null);
    const source = Gst.ElementFactory.make('pipewiresrc', null);
    if (!source) throw new Error('no pipewiresrc');
    source.target_object = SINK;
    source.stream_properties = Gst.Structure.from_string('props,stream.capture.sink=true')[0];
    return capture.openPcmSource({
      sampleRate: DICTATION_SAMPLE_RATE,
      format: 'F32LE',
      source: source as never,
    });
  };
}

/** Play `wav` into the sink and return what `open()` captured meanwhile, plus a second of quiet. */
async function captured(open: () => MicrophoneSession, wav: string, seconds: number): Promise<Float32Array> {
  const session = open();
  session.start();
  const chunks: Float32Array[] = [];
  let reading = true;
  const pump = (async () => {
    while (reading) {
      const chunk = await session.read();
      if (chunk === null) break;
      chunks.push(floats(chunk));
    }
  })();
  await sleep(500);
  const player = spawn('pw-play', ['--target', SINK, wav], { stdio: 'ignore' });
  await sleep(seconds * 1000 + 1200);
  player.kill('SIGTERM');
  reading = false;
  session.stop();
  await Promise.race([pump, sleep(500)]);
  return join32(chunks);
}

interface Row {
  count: number;
  errors: number;
  total: number;
  ms: number;
}
const table = new Map<string, Row>();
function score(name: string, said: string, heard: string, ms: number): void {
  const { errors, total } = wordErrors(said, heard);
  const row = table.get(name) ?? { count: 0, errors: 0, total: 0, ms: 0 };
  table.set(name, {
    count: row.count + 1,
    errors: row.errors + errors,
    total: row.total + total,
    ms: row.ms + ms,
  });
  console.log(
    `     ${name.padEnd(22)} ${String(errors).padStart(2)}/${total}  ${String(ms).padStart(5)} ms  "${heard}"`,
  );
}
const wer = (name: string): number => {
  const row = table.get(name);
  return row && row.total > 0 ? (100 * row.errors) / row.total : NaN;
};

/**
 * The conversation as the app runs it: core's `HandsFree` over the real engine, its microphone
 * replaced by the recorded audio at real-time pace. Answers what was sent and how long after the
 * last sample of speech.
 */
async function conversation(
  apis: GjsifyApis,
  samples: Float32Array,
  speechEnd: number,
): Promise<{ text: string; ms: number }> {
  let at = 0;
  let stopped = false;
  let speechEndedAt = 0;
  const source: PcmSource = {
    start() {},
    async read() {
      if (stopped) return null;
      // Real-time pace: the end of a turn is a matter of wall-clock silence.
      await sleep(100);
      const chunk = at < samples.length ? samples.subarray(at, at + 1600) : new Float32Array(1600);
      at += 1600;
      if (speechEndedAt === 0 && at >= speechEnd) speechEndedAt = now();
      return chunk;
    },
    stop() {
      stopped = true;
    },
  };
  const engine = {
    // The app's own engine; only the microphone is the recording.
    ...gjsifyConversation(apis.streaming!, apis.microphone, null),
    openSource: () => source,
  };
  return new Promise((resolve) => {
    const hf = handsFree({
      engine,
      voice: null,
      silenceSeconds: 600,
      endOfTurnMs: END_OF_TURN_MS,
      onSend: (text) => {
        const ms = now() - speechEndedAt;
        hf.stop('cancelled');
        resolve({ text, ms });
      },
    });
    void hf.start();
    void sleep(samples.length / 16 + 20_000).then(() => {
      hf.stop('cancelled');
      resolve({ text: '', ms: -1 });
    });
  });
}

async function main(): Promise<void> {
  const apis = await loadGjsify();
  if (!apis.streaming || !apis.recognition.session) {
    console.log('FAIL no streaming model or no offline session on this host');
    failed = true;
    return;
  }
  const base = rssMb();
  const loadingOffline = now();
  // The app's own adapter, so the model stays loaded exactly as it does behind the microphone button.
  const offline = gjsifyTranscriber(apis.recognition, () => Promise.resolve());
  await offline.prepare?.();
  const withOffline = rssMb();
  console.log(
    `ok   offline model ${apis.recognition.model().id}: loaded in ${now() - loadingOffline} ms, +${withOffline - base} MB`,
  );
  const warm = await apis.streaming.open({ endOfTurnMs: END_OF_TURN_MS });
  console.log(
    `ok   streaming model ${apis.streaming.model().id}: +${rssMb() - withOffline} MB, both ${rssMb()} MB RSS`,
  );
  warm.close();

  const sink = withCapture
    ? await pwCli(
        `create-node adapter { factory.name = support.null-audio-sink node.name = "${SINK}" ` +
          `media.class = "Audio/Sink" audio.position = [ MONO ] priority.session = 1 priority.driver = 1 }`,
      )
    : null;
  const monitor = withCapture ? await monitorSession() : null;

  const offlineText = async (samples: Float32Array): Promise<{ text: string; ms: number }> => {
    const start = now();
    const heard = await offline.transcribe({ samples, sampleRate: DICTATION_SAMPLE_RATE });
    return { text: heard.text.trim(), ms: now() - start };
  };
  const both = async (name: string, said: string, samples: Float32Array): Promise<void> => {
    const start = now();
    const stream = await streamed(apis, samples);
    score(`${name} streaming`, said, stream, now() - start);
    const heard = await offlineText(samples);
    score(`${name} offline`, said, heard.text, heard.ms);
    await sleep(0);
  };

  const heardAs = async (
    group: string,
    said: string,
    clean: Float32Array,
    wav: string | null,
  ): Promise<void> => {
    const seconds = clean.length / DICTATION_SAMPLE_RATE;
    console.log(`\n${++count}. [${group}] "${said}" (${seconds.toFixed(1)} s)`);
    await both(`${group} file`, said, clean);
    const far = farField(clean);
    await both(`${group} far`, said, far);
    if (monitor && wav) {
      const viaCapture = await captured(monitor, wav, seconds);
      console.log(
        `     capture: ${(viaCapture.length / 16000).toFixed(1)} s, level ${level(viaCapture).toFixed(4)} (file ${level(clean).toFixed(4)})`,
      );
      await both(`${group} capture`, said, viaCapture);
    }
    if (noTalk) return;
    // The conversation itself on the far-field audio (the hard case).
    const turn = join32([new Float32Array(8000), far]);
    const alone = await conversation(apis, turn, turn.length);
    score(`${group} talk streaming`, said, alone.text, alone.ms);
  };

  for (const [index, said] of (recordingsOnly ? [] : SENTENCES).entries()) {
    const wav = await synthesize(said, index);
    if (!wav) {
      console.log('FAIL no local voice to speak the sentences');
      failed = true;
      break;
    }
    await heardAs('tts', said, await readWav(wav), wav);
  }
  for (const recording of recordings) {
    await heardAs(recording.set ?? 'rec', recording.text, await readWav(recording.file), null);
  }

  console.log('\nword error and mean time per sentence:');
  for (const [name, row] of table) {
    console.log(
      `  ${name.padEnd(22)} ${wer(name).toFixed(1).padStart(5)} %   ${Math.round(row.ms / Math.max(1, row.count))} ms`,
    );
  }
  offline.unload?.();
  sink?.stdin?.end();
  await sleep(300);
}

await main();
process.exit(failed ? 1 : 0);
