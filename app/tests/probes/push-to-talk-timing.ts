/**
 * How long does push to talk take on this host? The real engine (`dictation-engine.ts`) behind core's
 * `PushToTalk`, with real audio through the real capture path and no sound played.
 *
 * A `pw-cli` child creates a null sink (it lives exactly as long as that child, nothing is written to
 * the person's PipeWire config and the default devices do not change). A German sentence from the
 * local TTS is played **into that sink** with `pw-play --target`, and the recorder captures the sink's
 * monitor through `pipewiresrc`, the element the microphone uses. So the path is the one a press
 * takes, minus the hardware; `--mic` opens the default microphone instead, for the device's own
 * start-up time (measured on the OnePlus 6T: a `Audio/Source/Virtual` node takes no `pw-play`, and a
 * duplex node does not loop back, hence the monitor).
 *
 * Three presses: the first loads the model beside the recording, the second finds it loaded, the
 * third is released early. Per press it prints: press → capture running (`Recorder.start` resolved), press → first PCM chunk,
 * audio captured against the time held, release → text, the text, and the longest stall of the main
 * loop (a 20 ms ticker), which is what a frozen window is.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/push-to-talk-timing.ts --app gjs --outfile /tmp/ptt-timing.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/ptt-timing.gjs.mjs            # first press, second press, early release
 * ./node_modules/.bin/gjsify run /tmp/ptt-timing.gjs.mjs --mic      # the default microphone instead (no text check)
 * ```
 *
 * The sentence starts at the "speak now" cue (`onCapturing`), as a person does who waits for the tick;
 * `--at-press` starts it at the press, into the capture's start-up gap. Exits 1 when a press yields no
 * text, or (from the cue) the first word of the sentence is missing from it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { pushToTalk, type PushToTalkState } from '@lotsman/core';

import {
  DICTATION_SAMPLE_RATE,
  loadGjsify,
  realDictation,
  type GjsifyApis,
  type MicrophoneSession,
} from '../../src/frontends/gui/dictation-engine.ts';

const SENTENCE = 'Hallo Lotsman, bitte fasse mir die letzten drei Änderungen kurz zusammen.';
const SOURCE = `lotsman-ptt-probe-${process.pid}`;
const useMic = process.argv.includes('--mic');
/** Play from the press itself instead of from the "speak now" cue: the worst case, a first syllable lost. */
const atPress = process.argv.includes('--at-press');
let failed = false;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const now = (): number => Date.now();

function line(name: string, detail: string, ok = true): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed = true;
}

/** Seconds of audio in a WAV, from its header. */
function wavSeconds(path: string): number {
  const bytes = readFileSync(path);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteRate = view.getUint32(28, true);
  return byteRate > 0 ? (bytes.byteLength - 44) / byteRate : 0;
}

async function synthesize(): Promise<string | null> {
  const tts = await import('@gjsify/speech-synthesis');
  const target = join(tmpdir(), `lotsman-ptt-probe-${process.pid}.wav`);
  // Silent: the engine hands us its WAV and we keep a copy instead of playing it.
  const engine = new tts.SherpaEngine({
    player: async (file) => {
      copyFileSync(file, target);
    },
  });
  if (!engine.available) return null;
  const done = await new Promise<string | null>((resolve) => {
    engine.speak(SENTENCE, 1, {
      onStart: () => {},
      onEnd: () => resolve(target),
      onError: () => resolve(null),
    });
  });
  engine.close();
  return done;
}

/** A null sink that exists while the returned child does. */
async function virtualSource(): Promise<ChildProcess> {
  const child = spawn('sh', ['-c', '{ cat; echo quit; } | pw-cli'], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin?.write(
    `create-node adapter { factory.name = support.null-audio-sink node.name = "${SOURCE}" ` +
      `media.class = "Audio/Sink" audio.position = [ MONO ] ` +
      `priority.session = 1 priority.driver = 1 }\n`,
  );
  await sleep(1500);
  return child;
}

/** The three GStreamer calls the monitor capture needs. */
interface GstLike {
  init(argv: null): void;
  ElementFactory: {
    make(factory: string, name: null): { target_object: string; stream_properties: unknown } | null;
  };
  Structure: { from_string(text: string): [unknown, unknown] };
}

interface Tap {
  /** How long `open()` and `start()` held the main thread, in ms. */
  openMs: number;
  startMs: number;
  firstChunk: number;
  bytes: number;
}

/** The app's engine with the capture pointed at the null sink's monitor, and its first chunk timed. */
function instrumented(tap: Tap): () => Promise<GjsifyApis> {
  return async () => {
    const apis = await loadGjsify();
    const capture = await import('@gjsify/media-capture');
    // The app has no Gst types of its own (the capture package hides GStreamer), and a probe is no
    // reason to add them: the specifier in a variable keeps the import a runtime one.
    const gst = 'gi://Gst?version=1.0';
    const Gst = ((await import(gst)) as { default: GstLike }).default;
    const monitor = (): MicrophoneSession => {
      Gst.init(null);
      const source = Gst.ElementFactory.make('pipewiresrc', null);
      if (!source) throw new Error('no pipewiresrc');
      source.target_object = SOURCE;
      source.stream_properties = Gst.Structure.from_string('props,stream.capture.sink=true')[0];
      return capture.openPcmSource({
        sampleRate: DICTATION_SAMPLE_RATE,
        format: 'F32LE',
        source: source as never,
      });
    };
    return {
      ...apis,
      microphone: {
        open: (deviceId) => {
          const opening = now();
          const session = useMic ? apis.microphone.open(deviceId) : monitor();
          tap.openMs = now() - opening;
          tap.firstChunk = 0;
          tap.bytes = 0;
          return {
            synthetic: session.synthetic,
            start: () => {
              const starting = now();
              session.start();
              tap.startMs = now() - starting;
            },
            stop: () => session.stop(),
            read: async () => {
              const chunk = await session.read();
              if (chunk) {
                if (tap.firstChunk === 0) tap.firstChunk = now();
                tap.bytes += chunk.byteLength;
              }
              return chunk;
            },
          };
        },
      },
    };
  };
}

async function main(): Promise<void> {
  const wav = useMic ? null : await synthesize();
  if (!useMic && !wav) {
    line('tts', 'no local voice, nothing to play; try --mic', false);
    return;
  }
  const speechMs = wav ? Math.round(wavSeconds(wav) * 1000) : 3000;
  const source = useMic ? null : await virtualSource();

  const tap: Tap = { openMs: 0, startMs: 0, firstChunk: 0, bytes: 0 };
  const loadStart = now();
  const dictation = await realDictation(instrumented(tap), () => null);
  line('engine', `loaded in ${now() - loadStart} ms`);

  let worstStall = 0;
  let lastTick = now();
  const ticker = setInterval(() => {
    const t = now();
    worstStall = Math.max(worstStall, t - lastTick - 20);
    lastTick = t;
  }, 20);

  const states: Array<{ kind: string; at: number }> = [];
  let text: string | null = null;
  let textAt = 0;
  let cueAt = 0;
  let onCue: () => void = () => {};
  const ptt = pushToTalk({
    onCapturing: () => {
      cueAt = now();
      onCue();
    },
    recorder: dictation.recorder,
    transcriber: dictation.transcriber,
    voice: null,
    lang: 'de',
    onState: (state: PushToTalkState) => states.push({ kind: state.kind, at: now() }),
    onText: (heard) => {
      text = heard;
      textAt = now();
    },
  });
  const availability = await ptt.refresh();
  line('availability', availability.kind, availability.kind === 'ready');
  if (availability.kind !== 'ready') return;
  const press = async (name: string, holdMs: number, expectText: boolean): Promise<void> => {
    text = null;
    states.length = 0;
    worstStall = 0;
    lastTick = now();
    // A person speaks at the tick, not at the press; `--at-press` plays into the start-up gap instead.
    let player: ChildProcess | null = null;
    const play = (): void => {
      if (wav && !player) player = spawn('pw-play', ['--target', SOURCE, wav], { stdio: 'ignore' });
    };
    cueAt = 0;
    onCue = atPress ? () => {} : play;
    if (atPress) play();
    const pressedAt = now();
    ptt.press();
    const startedAt = now();
    await sleep(holdMs);
    const releasedAt = now();
    const captured = tap.bytes / 4 / 16; // ms of 16 kHz F32 audio when the finger came up
    const done = ptt.release();
    for (let waited = 0; text === null && waited < 120_000; waited += 50) {
      await sleep(50);
      const kind = ptt.state.kind;
      if (kind === 'idle' || kind === 'error' || kind === 'cancelled') break;
    }
    await done;
    (player as ChildProcess | null)?.kill('SIGTERM');
    const state = ptt.state;
    const heard: string | null = text;
    // From the cue on nothing may be lost, the first word included; into the gap, some text at least.
    const ok = !expectText || (heard !== null && (atPress || /hallo/i.test(heard)));
    line(
      name,
      [
        `press() returned in ${startedAt - pressedAt} ms (capture open ${tap.openMs} ms, start ${tap.startMs} ms)`,
        `"speak now" cue ${cueAt ? cueAt - pressedAt : -1} ms and first chunk ${tap.firstChunk ? tap.firstChunk - pressedAt : -1} ms after the press`,
        `${Math.round(captured)} ms of audio for ${releasedAt - pressedAt} ms held`,
        heard !== null
          ? `release → text ${textAt - releasedAt} ms`
          : `no text (${state.kind}${state.kind === 'error' ? `: ${state.message}` : ''})`,
        `worst main-loop stall ${worstStall} ms`,
        `states ${states.map((s) => `${s.kind}@${s.at - pressedAt}`).join(' ')}`,
        heard !== null ? `"${heard}"` : '',
      ]
        .filter(Boolean)
        .join('; '),
      ok,
    );
  };

  await press('first press', speechMs + 400, !useMic);
  await sleep(500);
  await press('second press', speechMs + 400, !useMic);
  await sleep(500);
  // A hold shorter than the sentence: whatever was said until the release must still arrive.
  await press('early release', 2000, !useMic);

  clearInterval(ticker);
  ptt.unload();
  source?.stdin?.end();
  await sleep(300);
}

await main();
process.exit(failed ? 1 : 0);
