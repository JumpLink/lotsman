/**
 * How long does each step of a spoken turn take, with the engines the app really uses? (ADR 0061)
 *
 * Core's `HandsFree` and `ReadAloud`, the app's streaming recogniser and local voice, a microphone
 * that is a file at real-time pace, and an agent that is a script. **Nothing sounds and nothing is
 * recorded**: `PATH` starts with a `pw-play` of the probe's own that only waits as long as the file
 * lasts, the audio servers' addresses point nowhere, and the probe stops when any other voice than
 * the local one would be picked. The sentences are synthetic.
 *
 * One part per run, each about a minute:
 *
 * - `hear`: end of speech to the message being sent, per kind of sentence, and a pause for thought.
 *   `--refine` adds the second hearing the app wires, `--patience short|normal|long`;
 * - `answer`: end of speech to the first sound, to the first sentence, the gaps between sentences,
 *   and to listening again. `--agent-ms n`: what the scripted agent takes to its first word;
 * - `interrupt`: the person talks over the voice, with a stand-in for the echo canceller that leaves
 *   a quiet copy of the voice in the microphone (`--residue`, 0 to 1, default 0.05). What a real room
 *   leaves is not measured here.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/voice-turn-timing.ts --app gjs --outfile /tmp/voice-timing.gjs.mjs
 * XDG_DATA_DIRS=/usr/share dbus-run-session -- ./node_modules/.bin/gjsify run /tmp/voice-timing.gjs.mjs hear
 * ```
 *
 * Needs the models in the cache (`~/.cache/gjsify/models`); it downloads nothing. Measures and decides
 * nothing: it exits 1 only when it could not measure.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handsFree, readAloud, type HandsFreeState, type Patience, type PcmSource } from '@lotsman/core';

import {
  DICTATION_SAMPLE_RATE as RATE,
  gjsifyConversation,
  gjsifyTranscriber,
  loadGjsify,
  utteranceRefiner,
} from '../../src/frontends/gui/dictation-engine.ts';
import { realSpeech } from '../../src/frontends/gui/speech-engine.ts';
import { readWav, rssMb } from './speech-kit.ts';

const part = process.argv.find((arg) => ['hear', 'answer', 'interrupt'].includes(arg)) ?? 'hear';
const option = (name: string): string | undefined =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const patience = (option('--patience') ?? 'normal') as Patience;
const agentMs = Number(option('--agent-ms') ?? 0);
/** What the canceller leaves of the voice: 0.05 is 26 dB under it. Assumed, not measured in a room. */
const residueGain = Number(option('--residue') ?? 0.05);
const refine = process.argv.includes('--refine');

// ─── silence, before any engine loads ────────────────────────────────────────────────────────────
const work = mkdtempSync(join(tmpdir(), 'lotsman-voice-timing-'));
const playLog = join(work, 'played');
writeFileSync(playLog, '');
writeFileSync(
  join(work, 'pw-play'),
  `#!/usr/bin/env bash
# Plays nothing: notes when it would have started and takes as long as the 22.05 kHz mono file.
bytes=$(stat -c %s "$1")
echo "$(date +%s%3N) $bytes" >> ${playLog}
exec sleep "$(awk "BEGIN { print ($bytes - 44) / 44100 }")"
`,
);
chmodSync(join(work, 'pw-play'), 0o755);
process.env.PATH = `${work}:${process.env.PATH ?? ''}`;
process.env.PIPEWIRE_REMOTE = join(work, 'nowhere');
process.env.PULSE_SERVER = `unix:${join(work, 'nowhere')}`;

const now = (): number => Date.now();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(holds: () => boolean, ms: number): Promise<boolean> {
  for (const end = now() + ms; now() < end; await sleep(5)) if (holds()) return true;
  return false;
}
const played = (): number[] =>
  readFileSync(playLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => Number(line.split(' ')[0]));
const say = (line: string): void => console.log(line);

/** A microphone that hears a quiet room, and what `speak` puts into it, at real-time pace. */
class FileMicrophone {
  readonly #clips: Array<{ samples: Float32Array; at: number; gain: number; sounds: () => boolean }> = [];
  #clock = 0;
  open = 0;
  /**
   * Mixes `samples` in from now on, for as long as `sounds` holds; resolves with the time its last
   * sample was heard.
   */
  async speak(samples: Float32Array, gain = 1, sounds: () => boolean = () => true): Promise<number> {
    const clip = { samples, at: this.#clock, gain, sounds };
    this.#clips.push(clip);
    const end = clip.at + samples.length;
    while (this.#clock < end) await sleep(5);
    return Math.round(now() - ((this.#clock - end) / RATE) * 1000);
  }
  /** Time runs on whether or not a capture is open, as it does in a room. */
  run(): () => void {
    const started = now();
    const timer = setInterval(() => (this.#clock = Math.round(((now() - started) / 1000) * RATE)), 10);
    return () => clearInterval(timer);
  }
  source(): PcmSource {
    let at = this.#clock;
    let stopped = false;
    this.open++;
    return {
      start() {},
      read: async () => {
        const length = RATE / 20;
        while (!stopped && this.#clock < at + length) await sleep(5);
        if (stopped) return null;
        const chunk = new Float32Array(length);
        for (let i = 0; i < length; i++) chunk[i] = ((((at + i) * 7919) % 1000) / 1000 - 0.5) * 0.0006;
        for (const clip of this.#clips) {
          if (!clip.sounds()) continue;
          const from = Math.max(0, clip.at - at);
          const to = Math.min(length, clip.at + clip.samples.length - at);
          for (let i = from; i < to; i++)
            chunk[i] = (chunk[i] ?? 0) + clip.gain * (clip.samples[at + i - clip.at] ?? 0);
        }
        at += length;
        return chunk;
      },
      stop: () => {
        if (!stopped) this.open--;
        stopped = true;
      },
    };
  }
}

/** Without the silence the voice adds at both ends: "end of speech" is the last audible sample. */
function trimmed(samples: Float32Array): Float32Array {
  let from = 0;
  let to = samples.length;
  while (from < to && Math.abs(samples[from] ?? 0) < 0.01) from++;
  while (to > from && Math.abs(samples[to - 1] ?? 0) < 0.01) to--;
  return samples.slice(from, to);
}

/** The test sentences, one after the other through one voice process: many at once do not finish. */
async function voicesOf(texts: readonly string[]): Promise<Float32Array[]> {
  const tts = await import('@gjsify/speech-synthesis');
  const wav = join(work, 'sentence.wav');
  const speaker = new tts.SherpaEngine({ player: async (file) => copyFileSync(file, wav) });
  if (!speaker.available) throw new Error(`no local voice: ${speaker.reason}`);
  const spoken: Float32Array[] = [];
  for (const text of texts) {
    const from = now();
    await new Promise<void>((resolve, reject) => {
      speaker.speak(text, 1, { onStart() {}, onEnd: resolve, onError: reject });
    });
    const took = now() - from;
    const samples = trimmed(await readWav(wav));
    if (spoken.length < 2)
      say(
        `voice, ${spoken.length === 0 ? 'cold' : 'warm'}: ${took} ms for ${((1000 * samples.length) / RATE).toFixed(0)} ms of speech`,
      );
    spoken.push(samples);
  }
  speaker.close();
  return spoken;
}

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const spread = (values: number[]): string =>
  values.length === 0
    ? 'none'
    : `median ${median(values)} ms (${Math.min(...values)} to ${Math.max(...values)}, n=${values.length})`;

async function engines(canceller: boolean) {
  const apis = await loadGjsify();
  if (!apis.streaming || (await apis.streaming.state()) !== 'available')
    throw new Error('no streaming model in the cache');
  const mic = new FileMicrophone();
  const offline = refine ? gjsifyTranscriber(apis.recognition, () => Promise.resolve()) : null;
  const refiner = offline ? utteranceRefiner(offline) : null;
  const cancel = { open: async () => true, running: true, close() {}, target: null };
  const engine = {
    ...gjsifyConversation(apis.streaming, apis.microphone, canceller ? cancel : null, refiner),
    openSource: () => mic.source(),
  };
  return { engine, mic, offline };
}

async function hear(): Promise<void> {
  const cases: ReadonlyArray<readonly [kind: string, text: string]> = [
    ['finished', 'Welche Sitzungen laufen gerade?'],
    ['finished', 'Starte den Build noch einmal und sag mir, ob die Tests grün sind.'],
    ['finished', 'Fasse mir die letzten drei Änderungen kurz zusammen.'],
    ['answer', 'Ja.'],
    ['answer', 'Nein.'],
    ['answer', 'Stopp.'],
  ];
  const audio = await voicesOf([
    ...cases.map(([, text]) => text),
    'Ich möchte, dass du den',
    'Fehler im Fenster suchst.',
  ]);
  const { engine, mic, offline } = await engines(false);
  const before = rssMb();
  const sent: Array<{ text: string; at: number }> = [];
  let state: HandsFreeState = { kind: 'idle' };
  let endpointAt = 0;
  const hf = handsFree({
    engine,
    voice: null,
    silenceSeconds: 0,
    patience: () => patience,
    onSend: (text) => sent.push({ text, at: now() }),
    onState: (next) => {
      state = next;
      if (next.kind === 'listening' && next.waiting) endpointAt = now();
    },
  });
  const stopClock = mic.run();
  const tapped = now();
  void hf.start();
  if (!(await until(() => state.kind === 'listening', 30_000))) throw new Error('it never listened');
  say(`tap to listening: ${now() - tapped} ms, streaming model +${rssMb() - before} MB`);
  if (offline) {
    await offline.prepare?.();
    await sleep(100);
    say(`second model loaded ${now() - tapped} ms after the tap, together +${rssMb() - before} MB`);
  }
  await sleep(500);
  const waits = new Map<string, number[]>();
  for (const [index, [kind, text]] of cases.entries()) {
    const count = sent.length;
    endpointAt = 0;
    const end = await mic.speak(audio[index]!);
    if (!(await until(() => sent.length > count, 12_000))) {
      say(`  ${kind.padEnd(9)} "${text}" was never sent`);
      continue;
    }
    const message = sent.at(-1)!;
    waits.set(kind, [...(waits.get(kind) ?? []), message.at - end]);
    say(
      `  ${kind.padEnd(9)} endpoint ${endpointAt ? `${endpointAt - end} ms` : '-'}, sent ${message.at - end} ms  "${text}" → "${message.text}"`,
    );
    await sleep(300);
  }
  const count = sent.length;
  await mic.speak(audio.at(-2)!);
  await sleep(2500);
  const end = await mic.speak(audio.at(-1)!);
  await until(() => sent.length > count, 12_000);
  await sleep(1500);
  const parts = sent.slice(count);
  say(
    `  a pause of 2.5 s mid-sentence: ${parts.length} message(s) ${JSON.stringify(parts.map((one) => one.text))}, ${(parts.at(-1)?.at ?? NaN) - end} ms after the end`,
  );
  for (const [kind, values] of waits) say(`${kind}: end of speech to sent, ${spread(values)}`);
  hf.stop('cancelled');
  stopClock();
  offline?.unload?.();
}

/** `ReadAloud` over the app's own voice; refuses anything that could be another engine. */
async function voice(onSpeechStart: () => void) {
  const pkg = await import('@gjsify/speech-synthesis');
  const backend = await pkg.describeSpeechSynthesisBackend();
  if (await pkg.hasSpeechSynthesisBackend()) {
    const voices = pkg.speechSynthesis.getVoices().length;
    say(`voice: ${backend} (${voices} voice(s))`);
  }
  if (!/sherpa/i.test(backend)) throw new Error(`refusing to speak through "${backend}": it could sound`);
  const speech = await realSpeech();
  if (!speech.engine) throw new Error(speech.unavailable ?? 'no voice');
  const aloud = readAloud({ engine: speech.engine, dropInlineCode: true, dropPaths: true, onSpeechStart });
  return aloud;
}

const ANSWER = [
  'Drei Sitzungen laufen. ',
  'Eine davon wartet auf deine Antwort. ',
  'Die anderen sind bald fertig.',
];

async function answer(): Promise<void> {
  const questions = [
    'Welche Sitzungen laufen gerade?',
    'Was macht der Test?',
    'Wie weit ist der Umbau?',
    'Was hast du heute geschafft?',
  ];
  const audio = await voicesOf(questions);
  const { engine, mic } = await engines(false);
  let hf: ReturnType<typeof handsFree> | null = null;
  const aloud = await voice(() => hf?.speechStarted());
  let state: HandsFreeState = { kind: 'idle' };
  let sentAt = 0;
  let ended = true;
  hf = handsFree({
    engine,
    voice: null,
    silenceSeconds: 0,
    patience: () => patience,
    speaking: () => aloud.audible,
    whenQuiet: () => aloud.whenQuiet(sleep),
    interruptVoice: () => aloud.interrupt(),
    spoken: () => aloud.recent,
    acknowledge: (text) => aloud.acknowledge(text),
    onSend: () => {
      sentAt = now();
      void (async () => {
        await sleep(agentMs);
        // A model that writes about 40 tokens a second, in pieces of a word.
        for (const sentence of ANSWER) {
          for (const word of sentence.split(/(?<= )/)) {
            aloud.feed(word);
            await sleep(35);
          }
        }
        aloud.end();
        ended = true;
      })();
    },
    onState: (next) => {
      state = next;
      aloud.setConversation(['starting', 'listening', 'speaking'].includes(next.kind));
    },
  });
  const stopClock = mic.run();
  void hf.start();
  if (!(await until(() => state.kind === 'listening', 30_000))) throw new Error('it never listened');
  await sleep(300);
  const filler: number[] = [];
  const first: number[] = [];
  const heard: number[] = [];
  const again: number[] = [];
  for (const [index, question] of questions.entries()) {
    const before = played().length;
    sentAt = 0;
    ended = false;
    const end = await mic.speak(audio[index]!);
    // The short word at the end of the turn, then the three sentences of the answer.
    if (!(await until(() => ended && played().length >= before + 4, 25_000))) {
      say(`  "${question}": only ${played().length - before} of 4 sentences were played`);
    }
    await until(() => !aloud.audible, 15_000);
    const quiet = now();
    await until(() => state.kind === 'listening', 10_000);
    const starts = played().slice(before);
    say(
      `  "${question}" sent ${sentAt - end} ms, "Mmh…" ${(starts[0] ?? NaN) - end} ms, answer ${(starts[1] ?? NaN) - end} ms after the last word; listening ${now() - quiet} ms after the voice`,
    );
    if (index === 0) say('  (the first turn also starts the voice, so it is left out below)');
    else {
      filler.push((starts[0] ?? NaN) - sentAt);
      first.push((starts[1] ?? NaN) - sentAt);
      heard.push((starts[1] ?? NaN) - end);
      again.push(now() - quiet);
    }
  }
  say(`message sent to the first sound ("Mmh…"): ${spread(filler)}`);
  say(`message sent to the answer's first sentence, agent ${agentMs} ms: ${spread(first)}`);
  say(`last word to the answer's first sentence, agent ${agentMs} ms: ${spread(heard)}`);
  say(`end of the voice to listening again: ${spread(again)}`);
  hf.stop('cancelled');
  aloud.stop();
  stopClock();
}

async function interrupt(): Promise<void> {
  const reply =
    'Ich habe mir die drei Sitzungen angesehen, und zwei davon sind mit ihrer Arbeit schon fast am Ende angekommen. ';
  const cases = [
    'Stopp.',
    'Warte mal.',
    'Nein, die andere Sitzung meine ich.',
    'Halt, was ist mit dem Test?',
  ];
  const [residue, ...people] = await voicesOf([reply, ...cases]);
  const { engine, mic } = await engines(true);
  let hf: ReturnType<typeof handsFree> | null = null;
  const aloud = await voice(() => hf?.speechStarted());
  let state: HandsFreeState = { kind: 'idle' };
  let cutAt = 0;
  const sent: Array<{ text: string; at: number }> = [];
  hf = handsFree({
    engine,
    voice: null,
    silenceSeconds: 0,
    patience: () => patience,
    speaking: () => aloud.audible,
    whenQuiet: () => aloud.whenQuiet(sleep),
    interruptVoice: () => {
      cutAt = now();
      aloud.interrupt();
    },
    spoken: () => aloud.recent,
    onSend: (text) => sent.push({ text, at: now() }),
    onState: (next) => {
      state = next;
      aloud.setConversation(['starting', 'listening', 'speaking'].includes(next.kind));
    },
  });
  const stopClock = mic.run();
  void hf.start();
  if (!(await until(() => state.kind === 'listening', 30_000))) throw new Error('it never listened');
  const speakReply = async (): Promise<void> => {
    const before = played().length;
    cutAt = 0;
    aloud.feed(reply);
    aloud.end();
    await until(() => played().length > before, 10_000);
    void mic.speak(residue!, residueGain, () => aloud.audible);
  };
  await speakReply();
  await until(() => !aloud.audible, 15_000);
  await sleep(1500);
  say(`the voice alone: ${cutAt ? 'INTERRUPTED ITSELF' : 'not interrupted'}, ${sent.length} message(s) sent`);
  const cut: number[] = [];
  for (const [index, text] of cases.entries()) {
    const count = sent.length;
    await speakReply();
    await sleep(1500);
    const began = now();
    const end = await mic.speak(people[index]!);
    await until(() => sent.length > count, 9000);
    if (cutAt) cut.push(cutAt - began);
    say(
      `  "${text}" (${end - began} ms long): voice ${cutAt ? `stops after ${cutAt - began} ms` : 'NOT stopped'}; sent ${sent.length > count ? `"${sent.at(-1)!.text}"` : 'nothing'}`,
    );
    aloud.stop();
    await until(() => state.kind === 'listening', 5000);
    await sleep(700);
  }
  say(`start of talking to the voice stopping: ${spread(cut)}`);
  hf.stop('cancelled');
  stopClock();
}

const parts = { hear, answer, interrupt } as const;
let code = 0;
say(`part ${part}, patience ${patience}${refine ? ', second hearing' : ''}`);
try {
  await parts[part as keyof typeof parts]();
} catch (error) {
  say(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  code = 1;
} finally {
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
}
process.exit(code);
