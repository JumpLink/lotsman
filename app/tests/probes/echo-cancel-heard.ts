/**
 * Does a voice in the room survive the echo canceller? One synthetic German sentence is played from
 * the speaker and captured twice at once: from the default microphone (what push to talk hears) and
 * from PipeWire's echo-cancelled source (what a conversation hears). Each capture goes through the
 * streaming model; the level and the text of both are printed side by side.
 *
 * **The canceller is loaded with `monitor.mode = false` here**, unlike the app's. Its reference is
 * then its own, unused sink, so the speaker is no longer "Lotsman's voice" to it: the sentence is a
 * voice in the room, which is the one thing this probe needs. The WebRTC processing after the
 * canceller (noise suppression, high pass, gain control) is the same in both modes.
 *
 * **It makes a sound**: one sentence from the speaker, at the volume the sink has. It touches the
 * session's PipeWire only the way the app does (a module in a `pw-cli` child, gone when it exits);
 * the null-sink set-up that stopped the daemon on the OnePlus 6T (ADR 0010) is not used.
 *
 * `--props 'webrtc.gain_control = true'` adds module arguments, to try a setting before it is built.
 *
 * `--talk` runs the app's own conversation three times in one process instead (the canceller as the
 * app loads it) and plays the sentence into each: a second conversation that hears nothing shows as
 * "1 chunks heard, loudest 0.00000".
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/echo-cancel-heard.ts --app gjs --outfile /tmp/ec-heard.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/ec-heard.gjs.mjs
 * ```
 *
 * It measures and decides nothing. Exits 1 when a model, a voice or the canceller is missing.
 */
import { spawn } from 'node:child_process';
import process from 'node:process';

import { spawnPwCli } from '../../src/frontends/gui/echo-cancel.ts';
import { handsFree } from '@lotsman/core';

import {
  loadGjsify,
  realDictation,
  type MicrophoneSession,
} from '../../src/frontends/gui/dictation-engine.ts';

import { floats, join32, level, synthesize, wordErrors } from './speech-kit.ts';

const SENTENCE = 'Bitte fasse mir die letzten drei Änderungen im Repository kurz zusammen.';
const SOURCE = `lotsman-echo-probe-${process.pid}`;
const END_OF_TURN_MS = 1800;
const SAMPLE_RATE = 16_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function argument(name: string): string | null {
  const at = process.argv.indexOf(name);
  return at >= 0 ? (process.argv[at + 1] ?? null) : null;
}

function moduleCommand(extra: string | null): string {
  return [
    'load-module libpipewire-module-echo-cancel {',
    'library.name = aec/libspa-aec-webrtc',
    'monitor.mode = false',
    'audio.channels = 1',
    `audio.rate = ${SAMPLE_RATE}`,
    ...(extra ? [`aec.args = { ${extra} }`] : []),
    `capture.props = { node.name = "${SOURCE}-capture" }`,
    `source.props = { node.name = "${SOURCE}" priority.session = 1 priority.driver = 1 }`,
    `sink.props = { node.name = "${SOURCE}-sink" priority.session = 1 priority.driver = 1 }`,
    `playback.props = { node.name = "${SOURCE}-playback" }`,
    '}',
  ].join(' ');
}

function drain(session: MicrophoneSession): Promise<Float32Array> {
  return (async () => {
    const chunks: Float32Array[] = [];
    for (;;) {
      const chunk = await session.read();
      if (chunk === null) return join32(chunks);
      chunks.push(floats(chunk));
    }
  })();
}

function play(file: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn('pw-play', [file], { stdio: 'ignore' });
    child.on('exit', () => resolve());
    child.on('error', () => resolve());
  });
}

/** The loudest 100 ms window: the level of the voice, not of the silence around it. */
function peakLevel(samples: Float32Array): number {
  const window = SAMPLE_RATE / 10;
  let best = 0;
  for (let at = 0; at + window <= samples.length; at += window) {
    best = Math.max(best, level(samples.subarray(at, at + window)));
  }
  return best;
}

/**
 * `--talk`: the app's own conversation (core's `HandsFree` over `realDictation()`, canceller
 * included) hears the sentence twice from the speaker: once at the tap, while the model still loads,
 * and once when it listens. Every state and everything sent is printed with its time.
 */
async function talk(): Promise<number> {
  const wav = await synthesize(SENTENCE, 'echo');
  if (!wav) {
    console.log('no local voice');
    return 1;
  }
  const engine = (await realDictation()).conversation;
  if (!engine) {
    console.log('no conversation engine');
    return 1;
  }
  const began = Date.now();
  const at = (): string => `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s`;
  let last = '';
  let chunks = 0;
  let loudest = 0;
  const mode = handsFree({
    engine,
    voice: null,
    onSend: (text) => console.log(`${at()}  SENT "${text}"`),
    onLevel: (heard) => {
      chunks++;
      loudest = Math.max(loudest, heard);
    },
    onState: (state) => {
      const line =
        state.kind === 'listening'
          ? `listening "${state.partial}"`
          : state.kind === 'error'
            ? `error ${state.message}`
            : state.kind;
      if (line !== last) console.log(`${at()}  ${line}`);
      last = line;
    },
  });
  // A second and third conversation in the same process: the app reuses its recogniser.
  for (let round = 1; round <= 3; round++) {
    console.log(`${at()}  conversation ${round}`);
    chunks = 0;
    loudest = 0;
    void mode.start();
    if (round === 1) {
      console.log(`${at()}  plays (at the tap)`);
      await play(wav);
    }
    for (let waited = 0; mode.state.kind !== 'listening' && waited < 20_000; waited += 100) await sleep(100);
    await sleep(round === 1 ? 6000 : 2000);
    console.log(`${at()}  plays (listening), full duplex ${mode.fullDuplex}`);
    await play(wav);
    await sleep(5000);
    console.log(`${at()}  ${chunks} chunks heard, loudest ${loudest.toFixed(5)}`);
    mode.stop('tap');
    await sleep(1500);
  }
  return 0;
}

async function main(): Promise<number> {
  if (process.argv.includes('--talk')) return talk();
  const apis = await loadGjsify();
  if (!apis.streaming) {
    console.log('no streaming model');
    return 1;
  }
  const wav = await synthesize(SENTENCE, 'echo');
  if (!wav) {
    console.log('no local voice');
    return 1;
  }
  const pwCli = spawnPwCli();
  if (!pwCli) {
    console.log('no pw-cli');
    return 1;
  }
  let loaded = false;
  let failed = '';
  pwCli.onLine((line) => {
    if (line.includes(`"${SOURCE}:`)) loaded = true;
    if (/^\s*Error:\s*"(Could not load module|.*aec)/i.test(line)) failed = line.trim();
  });
  pwCli.write(moduleCommand(argument('--props')));
  for (let waited = 0; !loaded && failed === '' && waited < 4000; waited += 100) await sleep(100);
  if (!loaded) {
    console.log(`no echo canceller ${failed}`);
    pwCli.end();
    return 1;
  }
  try {
    const raw = apis.microphone.open();
    const cancelled = apis.microphone.open(SOURCE);
    raw.start();
    cancelled.start();
    const heardRaw = drain(raw);
    const heardCancelled = drain(cancelled);
    // A second of the room alone first: the noise floor of each path.
    await sleep(1000);
    await play(wav);
    await sleep(END_OF_TURN_MS + 700);
    raw.stop();
    cancelled.stop();
    const recognizer = await apis.streaming.open({ endOfTurnMs: END_OF_TURN_MS });
    for (const [name, samples] of [
      ['microphone', await heardRaw],
      ['echo-cancelled', await heardCancelled],
    ] as const) {
      const floor = level(samples.subarray(0, SAMPLE_RATE / 2));
      let text = '';
      let endpoints = 0;
      for (let at = 0; at < samples.length; at += 1600) {
        const frame = recognizer.accept(samples.subarray(at, at + 1600));
        if (frame.text.trim() !== '') text = frame.text.trim();
        if (frame.endpoint) endpoints++;
      }
      const tail = recognizer.finish().text.trim();
      if (tail !== '') text = tail;
      recognizer.reset?.();
      const { errors, total } = wordErrors(SENTENCE, text);
      console.log(
        `${name.padEnd(15)} ${(samples.length / SAMPLE_RATE).toFixed(1)} s  floor ${floor.toFixed(5)}  ` +
          `voice ${peakLevel(samples).toFixed(5)}  endpoints ${endpoints}  errors ${errors}/${total}  "${text}"`,
      );
    }
    recognizer.close();
  } finally {
    pwCli.end();
  }
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (error) {
  console.log(`failed: ${error instanceof Error ? error.message : String(error)}`);
}
process.exit(code);
