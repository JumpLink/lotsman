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
 *   `--patience short|normal|long`;
 * - `answer`: end of speech to the first sound, to the first sentence, the gaps between sentences,
 *   and to listening again; the memory during the conversation and after it. `--agent-ms n`: what the
 *   scripted agent takes to its first word;
 * - `interrupt`: the person talks over the voice, with a stand-in for the echo canceller that leaves
 *   a quiet copy of the voice in the microphone (`--residue`, 0 to 1, default 0.05), `--echo-ms` late
 *   (default 0, about 200 for Bluetooth). What a real room leaves is not measured here;
 * - `command`: "Stopp" and "Warte" while the agent works, and sentences that only begin with them;
 * - `echo`: Lotsman's own voice says the words, heard at three strengths, also late;
 * - `question`: Lotsman asks for a permission, and only a person's "ja" or "nein" after it answers; its own
 *   voice, "ja" and "nein" included, does not. `--residue` and `--echo-ms` as above, `--half` without an
 *   echo canceller;
 * - `voice`: the hosted voice (ADR 0069) without a microphone: a finished sentence to its first sound, holes
 *   between sentences, silence after a stop, and what a slow, a lost and a refusing service costs. Against a
 *   stand-in on 127.0.0.1 that first answers after `--first-ms` (default 300). `--real --voice <id>` asks the
 *   real service with the key in Lotsman's keyring, for about 1,500 characters: only when its owner agreed.
 *
 * - `talk`: a whole conversation (ADR 0069), heard by `--vendor elbic|mistral|elevenlabs` (default elbic) and answered
 *   with the voice of ElevenLabs, over real sockets: the last word
 *   to the message, to the first sound, and what a cut, a silent and a refusing service cost. Against a stand-in that
 *   writes a word down after `--text-ms` (default 150) and ends a turn after `--turn-ms` of silence (default: a guess per
 *   service), with another one for this device's recogniser, which loads for `--load-ms` (default 2000): this needs no model.
 *   `--real --voice <id>` as above, with the real recogniser here: about a minute of audio.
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
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  handsFree,
  readAloud,
  SpokenQuestions,
  WaitingWords,
  type ConversationEngine,
  type HandsFreeState,
  type Patience,
  type PcmSource,
  type PermissionQuestion,
  HEARING_VENDORS,
  isHearingVendor,
  speechAccess,
  type HearingVendor,
  type SpeechAccess,
  type SpeechVendor,
} from '@lotsman/core';

import {
  DICTATION_SAMPLE_RATE as RATE,
  gjsifyConversation,
  loadGjsify,
  withHostedHearing,
} from '../../src/frontends/gui/dictation-engine.ts';
import {
  pcmPlayer,
  realSpeech,
  withHostedSpeech,
  type FetchLike,
} from '../../src/frontends/gui/speech-engine.ts';
import { cachedKeyring, storedAccess } from '../../src/frontends/gui/speech-keyring.ts';
import { FAKE_KEY, fakeElevenLabs } from '../support/fake-elevenlabs.ts';
import { fakeHearingServer } from '../support/fake-hearing-server.ts';
import { readWav, rssMb } from './speech-kit.ts';

const part =
  process.argv.find((arg) =>
    ['hear', 'answer', 'interrupt', 'command', 'echo', 'question', 'voice', 'talk'].includes(arg),
  ) ?? 'hear';
const option = (name: string): string | undefined =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const patience = (option('--patience') ?? 'normal') as Patience;
const agentMs = Number(option('--agent-ms') ?? 0);
/** What the canceller leaves of the voice: 0.05 is 26 dB under it. Assumed, not measured in a room. */
const residueGain = Number(option('--residue') ?? 0.05);
/** Print every text the recogniser writes down. */
const trace = process.argv.includes('--trace');
const echoMs = Number(option('--echo-ms') ?? 0);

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
writeFileSync(
  join(work, 'pw-cat'),
  `#!/usr/bin/env bash
# Plays nothing: takes 24 kHz 16-bit mono from its input at the pace it would sound.
while [ "$(head -c 4800 | wc -c)" -eq 4800 ]; do sleep 0.097; done
`,
);
chmodSync(join(work, 'pw-cat'), 0o755);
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
  async speak(
    samples: Float32Array,
    gain = 1,
    sounds: () => boolean = () => true,
    lateMs = 0,
  ): Promise<number> {
    const clip = {
      samples,
      at: this.#clock + Math.round((lateMs / 1000) * RATE),
      gain,
      sounds,
    };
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
  const cancel = { open: async () => true, running: true, close() {}, target: null };
  const real = apis.streaming;
  const streaming = !trace
    ? real
    : {
        ...real,
        async open(options: Parameters<typeof real.open>[0]) {
          const recognizer = await real.open(options);
          let last = '';
          return {
            ...recognizer,
            accept(samples: Float32Array) {
              const frame = recognizer.accept(samples);
              if (frame.text !== last)
                say(`      ${now() % 100_000} "${(last = frame.text)}"${frame.endpoint ? ' endpoint' : ''}`);
              return frame;
            },
          };
        },
      };
  const engine = {
    ...gjsifyConversation(streaming, apis.microphone, canceller ? cancel : null),
    openSource: () => mic.source(),
  };
  return { engine, mic };
}

async function hear(): Promise<void> {
  const cases: ReadonlyArray<readonly [kind: string, text: string]> = [
    ['finished', 'Welche Sitzungen laufen gerade?'],
    ['finished', 'Starte den Build noch einmal und sag mir, ob die Tests grün sind.'],
    ['finished', 'Fasse mir die letzten drei Änderungen kurz zusammen.'],
    ['answer', 'Ja.'],
    ['answer', 'Nein.'],
  ];
  const audio = await voicesOf([
    ...cases.map(([, text]) => text),
    'Ich möchte, dass du den',
    'Fehler im Fenster suchst.',
  ]);
  const { engine, mic } = await engines(false);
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
  const memory = [`before ${rssMb()} MB`];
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
    // Only the short phrase: the scenes have no agent whose turn would end the others.
    acknowledge: () => {
      const { first, long } = new WaitingWords().turn();
      void aloud.fillSilence(
        { first: first.slice(0, 1), long: { ...long, afterMs: 3_600_000 } },
        sleep,
        () => 'say',
      );
    },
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
  memory.push(`listening ${rssMb()} MB`);
  // From 2.5 seconds on a short phrase comes first.
  const fillers = agentMs >= 2500 ? 1 : 0;
  const filler: number[] = [];
  const first: number[] = [];
  const heard: number[] = [];
  const again: number[] = [];
  for (const [index, question] of questions.entries()) {
    const before = played().length;
    sentAt = 0;
    ended = false;
    const end = await mic.speak(audio[index]!);
    if (!(await until(() => ended && played().length >= before + fillers + 3, 25_000))) {
      say(`  "${question}": only ${played().length - before} of ${fillers + 3} sentences were played`);
    }
    await until(() => !aloud.audible, 15_000);
    const quiet = now();
    await until(() => state.kind === 'listening', 10_000);
    const listeningAt = now();
    const starts = played().slice(before);
    say(
      `  "${question}" sent ${sentAt - end} ms, ${fillers ? `short phrase ${(starts[0] ?? NaN) - end} ms, ` : ''}answer ${(starts[fillers] ?? NaN) - end} ms after the last word; listening ${listeningAt - quiet} ms after the voice`,
    );
    if (fillers) filler.push((starts[0] ?? NaN) - sentAt);
    first.push((starts[fillers] ?? NaN) - sentAt);
    heard.push((starts[fillers] ?? NaN) - end);
    again.push(listeningAt - quiet);
    if (index === 0) memory.push(`after one answer ${rssMb()} MB, voice process ${voiceMb()} MB`);
  }
  if (fillers) say(`message sent to the short phrase: ${spread(filler)}`);
  say(`message sent to the answer's first sentence, agent ${agentMs} ms: ${spread(first)}`);
  say(`last word to the answer's first sentence, agent ${agentMs} ms: ${spread(heard)}`);
  say(`end of the voice to listening again: ${spread(again)}`);
  memory.push(`after ${questions.length} answers ${rssMb()} MB, voice process ${voiceMb()} MB`);
  hf.stop('cancelled');
  stopClock();
  await sleep(1500);
  memory.push(`1.5 s after the conversation ${rssMb()} MB, voice process ${voiceMb()} MB`);
  say(`memory: ${memory.join('; ')}`);
}

/** The memory of the voice's helper process, a child of this one; 0 when there is none. */
function voiceMb(): number {
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      if (
        !new RegExp(`^PPid:\\s+${process.pid}$`, 'm').test(status) ||
        !/^Name:\s+gjsify-sherpa/m.test(status)
      )
        continue;
      return Math.round(Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) / 1024);
    } catch {
      // It ended while we looked.
    }
  }
  return 0;
}

/**
 * The hosted voice behind `ReadAloud`. "First sound" is the first piece handed to the player; a real `pw-cat`
 * adds its start and 50 ms (together under 100 ms on the computer it was measured on).
 */
async function hostedVoice(): Promise<void> {
  const real = process.argv.includes('--real');
  const voiceId = option('--voice') ?? (real ? null : 'stand-in');
  if (!voiceId) throw new Error('--real needs --voice <id>');
  const keys = cachedKeyring();
  const fake = real ? null : await fakeElevenLabs();
  if (real && !(await keys.lookup('elevenlabs'))) throw new Error('no ElevenLabs key in the keyring');
  const firstMs = Number(option('--first-ms') ?? 300);
  if (fake) Object.assign(fake.speech, { firstMs: () => firstMs, msPerCharacter: 65, pieceMs: 100, pace: 5 });
  const access = accessOf(fake !== null, keys);
  const writes: Array<{ at: number; ms: number }> = [];
  const silent = {
    speak: (u: { text: string }) => void local.push({ text: u.text, at: now() }),
    cancel() {},
    speaking: false,
  };
  const local: Array<{ text: string; at: number }> = [];
  const notices: string[] = [];
  const fetchFn: FetchLike = (url, init) =>
    fetch(fake ? url.replace('https://api.elevenlabs.io', fake.url) : url, init);
  const build = () => {
    const { engine } = withHostedSpeech(
      { engine: { synthesis: silent, utterance: (text) => ({ text }) } },
      {
        settings: () => ({
          provider: 'elevenlabs',
          voice: voiceId,
          ...(option('--model') ? { model: option('--model')! } : {}),
        }),
        access: () => access('elevenlabs'),
        fetch: fetchFn,
        openPlayer: () => {
          const player = pcmPlayer();
          return {
            ...player,
            write: (pcm) => (writes.push({ at: now(), ms: pcm.length / 48 }), player.write(pcm)),
          };
        },
      },
    );
    const bound = engine!.bind!({ voice: null, onNotice: (message) => void notices.push(message) });
    const aloud = readAloud({ engine: bound, dropInlineCode: true, dropPaths: true });
    aloud.setConversation(true);
    return aloud;
  };
  /** Feed an answer as a model writes it; when its first sentence was whole, when it first sounded, its holes. */
  const answerOnce = async (aloud: ReturnType<typeof build>, answer: readonly string[]) => {
    writes.length = 0;
    let whole = 0;
    for (const [index, sentence] of answer.entries()) {
      for (const word of sentence.split(/(?<= )/)) {
        if (index === 0 && sentence.endsWith(word)) whole = now();
        aloud.feed(word);
        await sleep(35);
      }
    }
    aloud.end();
    await until(() => !aloud.audible, 30_000);
    const holes: number[] = [];
    let sounds = writes[0]?.at ?? NaN;
    for (const { at, ms } of writes) {
      if (at > sounds) holes.push(at - sounds);
      sounds = Math.max(sounds, at) + ms;
    }
    return {
      first: (writes[0]?.at ?? NaN) - whole,
      holes: holes.filter((ms) => ms >= 20),
      late: now() - sounds,
    };
  };

  const aloud = build();
  await sleep(500);
  const firsts: number[] = [];
  const holes: number[] = [];
  const late: number[] = [];
  for (let i = 0; i < 4; i++) {
    const once = await answerOnce(aloud, ANSWER);
    firsts.push(once.first);
    holes.push(...once.holes);
    late.push(Math.round(once.late));
    await sleep(300);
  }
  say(`first sentence whole to its first sound: ${spread(firsts)}`);
  say(
    `holes of 20 ms and more in ${firsts.length} answers of ${ANSWER.length} sentences: ${spread(holes.map(Math.round))}`,
  );
  say(`last sound to "silent": ${spread(late)}`);
  const stops: number[] = [];
  for (let i = 0; i < 3; i++) {
    writes.length = 0;
    aloud.feed(
      'Das hier ist ein langer Satz, der gleich mitten im Wort zum Schweigen gebracht wird. Und noch einer. ',
    );
    await until(() => writes.length > 3, 10_000);
    const from = now();
    aloud.stop();
    await until(() => !aloud.audible, 5_000);
    stops.push(now() - from);
    const count = writes.length;
    await sleep(300);
    if (writes.length !== count) say('  audio was written after the stop');
  }
  say(`stop to silent: ${spread(stops)}`);
  if (fake) {
    say(`requests: ${fake.said.length}, notices: ${notices.length}`);
    const asked = fake.said.length;
    fake.speech.firstMs = (request) => (request === asked ? null : firstMs);
    say(
      `one request never answered: first sound after ${(await answerOnce(aloud, ANSWER.slice(0, 1))).first} ms`,
    );
    // Each with an engine of its own: a failure keeps the next minute away from the service.
    for (const [kind, set] of [
      ['every request silent', () => (fake.speech.firstMs = () => null)],
      [
        'credit used up',
        () => (fake.speech.refuse = { status: 401, body: '{"detail":{"status":"quota_exceeded"}}' }),
      ],
      [
        'lost in the middle',
        () => Object.assign(fake.speech, { refuse: null, firstMs: () => firstMs, breakAfter: 4 }),
      ],
    ] as const) {
      set();
      local.length = 0;
      notices.length = 0;
      const from = now();
      const once = build();
      once.feed('Drei Sitzungen laufen gerade, und eine davon wartet auf dich. Die anderen sind fertig. ');
      await until(() => local.length >= 2, 12_000);
      say(
        `${kind}: the local voice after ${(local[0]?.at ?? NaN) - from} ms, ${local.length} sentence(s); "${notices.join('" "')}"`,
      );
    }
    await fake.close();
  }
}

async function interrupt(): Promise<void> {
  const reply =
    'Ich habe mir die drei Sitzungen angesehen, und zwei davon sind mit ihrer Arbeit schon fast am Ende angekommen. ';
  const cases = [
    'Stopp.',
    'Warte mal.',
    'Ruhe!',
    'Nein, die andere Sitzung meine ich.',
    'Stopp den Testlauf bitte.',
  ];
  const [residue, ...people] = await voicesOf([reply, ...cases]);
  const { engine, mic } = await engines(true);
  let hf: ReturnType<typeof handsFree> | null = null;
  const aloud = await voice(() => hf?.speechStarted());
  let state: HandsFreeState = { kind: 'idle' };
  let cutAt = 0;
  const commands: string[] = [];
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
    onCommand: (command) => commands.push(command) > 0,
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
    void mic.speak(residue!, residueGain, () => aloud.audible, echoMs);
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
    await until(() => sent.length > count, 5000);
    if (cutAt) cut.push(cutAt - began);
    say(
      `  "${text}" (${end - began} ms long): voice ${cutAt ? `stops after ${cutAt - began} ms` : 'NOT stopped'}; sent ${sent.length > count ? `"${sent.at(-1)!.text}"` : 'nothing'}, commands [${commands.splice(0).join()}]`,
    );
    aloud.stop();
    await until(() => state.kind === 'listening', 5000);
    await sleep(700);
  }
  say(`start of talking to the voice stopping: ${spread(cut)}`);
  hf.stop('cancelled');
  stopClock();
}

/** A conversation that notes what it understood, and when. */
async function listener(
  canceller = true,
  onHeard: (text: string, sinceVoiceMs: number | null) => boolean = () => false,
  onQuiet: () => void = () => {},
) {
  const { engine, mic } = await engines(canceller);
  let hf: ReturnType<typeof handsFree> | null = null;
  const aloud = await voice(() => hf?.speechStarted());
  let state: HandsFreeState = { kind: 'idle' };
  let cut = 0;
  const events: Array<{ what: string; at: number }> = [];
  hf = handsFree({
    engine,
    voice: null,
    silenceSeconds: 0,
    patience: () => patience,
    busy: () => true,
    speaking: () => aloud.audible,
    whenQuiet: () => aloud.whenQuiet(sleep),
    interruptVoice: () => {
      cut++;
      aloud.interrupt();
    },
    spoken: () => aloud.recent,
    onEcho: (text) => say(`    ignored as its own: "${text}"`),
    onCommand: (which) => events.push({ what: which, at: now() }) > 0,
    onSend: (text) => events.push({ what: `sent "${text}"`, at: now() }),
    onHeard,
    onState: (next) => {
      state = next;
      if (next.kind === 'listening') void Promise.resolve().then(onQuiet);
      aloud.setConversation(['starting', 'listening', 'speaking'].includes(next.kind));
    },
  });
  const stopClock = mic.run();
  void hf.start();
  if (!(await until(() => state.kind === 'listening', 30_000))) throw new Error('it never listened');
  return {
    mic,
    aloud,
    events,
    cuts: () => cut,
    quiet: () => state.kind === 'listening' && hf?.pending !== true && !aloud.audible,
    end() {
      hf?.stop('cancelled');
      stopClock();
    },
  };
}

/** Command words while the agent works, and sentences that only begin with them. */
async function command(): Promise<void> {
  const cases = [
    ['Stopp.', 'stop'],
    ['Warte mal.', 'wait'],
    ['Einen Moment bitte.', 'wait'],
    ['Halt.', 'stop'],
    ['Stopp den Testlauf bitte.', null],
    ['Warte nicht auf die Tests.', null],
  ] as const;
  const audio = await voicesOf(cases.map(([text]) => text));
  const { mic, events, end: done } = await listener();
  let wrong = 0;
  for (const [index, [text, wanted]] of cases.entries()) {
    const count = events.length;
    const end = await mic.speak(audio[index]!);
    await until(() => events.length > count, 6000);
    await sleep(300);
    const got = events.slice(count);
    const right =
      got.length === 1 && (wanted === null ? got[0]!.what.startsWith('sent') : got[0]!.what === wanted);
    if (!right) wrong++;
    say(
      `  ${right ? 'ok   ' : 'WRONG'} working: "${text}" → ${got.map((one) => `${one.what} after ${one.at - end} ms`).join(', ') || 'nothing'}`,
    );
  }
  say(wrong === 0 ? 'commands: all as they should be' : `commands: ${wrong} WRONG`);
  done();
}

/** Lotsman says the words itself, and the microphone hears it. */
async function echo(): Promise<void> {
  const own = [
    'Der Testlauf wurde gestern gestoppt. Du kannst jederzeit auch von dir aus laut sagen Stopp.',
    'Die Tests laufen noch, das dauert also noch ein bisschen, warte einen Moment.',
  ];
  const audio = await voicesOf(own);
  const { mic, aloud, events, cuts, end: done } = await listener();
  let wrong = 0;
  // The voice says the words itself; its echo goes on after it, as in a room or over Bluetooth.
  for (const [index, sentence] of own.entries()) {
    for (const [gain, late] of [
      [0.05, 0],
      [0.3, 0],
      [0.3, 400],
    ] as const) {
      const count = events.length;
      const cutsBefore = cuts();
      const before = played().length;
      aloud.feed(`${sentence} `);
      aloud.end();
      await until(() => played().length > before, 10_000);
      void mic.speak(audio[index]!, gain, () => true, late);
      await until(() => !aloud.audible, 15_000);
      await sleep(2000);
      const got = events.slice(count).map((one) => one.what);
      // Cutting itself off is a fault of its own, and only a canceller that hardly works brings it about;
      // a command or a message out of its own mouth must not happen at any level.
      const right = got.length === 0;
      if (!right) wrong++;
      say(
        `  ${right ? 'ok   ' : 'WRONG'} own voice at ${gain}, ${late} ms late: "…${sentence.slice(-24)}" → ${cuts() > cutsBefore ? 'cut itself off, ' : ''}${got.join(', ') || 'nothing'}`,
      );
    }
  }
  say(wrong === 0 ? 'own voice: no command, no message' : `own voice: ${wrong} WRONG`);
  done();
}

/** What core says, in the voice's language: a probe loads no translations. */
const GERMAN: ReadonlyArray<readonly [english: string, german: string]> = [
  ['May the agent change greeting.ts in src?', 'Darf der Agent greeting.ts in src ändern?'],
  ['Please say yes or no.', 'Sag bitte ja oder nein.'],
  ['The question stays on the screen.', 'Die Frage bleibt auf dem Bildschirm.'],
  ['Allowed.', 'Erlaubt.'],
  ['Declined.', 'Abgelehnt.'],
];
const german = (text: string): string =>
  GERMAN.reduce((said, [english, translated]) => said.replace(english, translated), text);

/** A permission question, its echo, and what may answer it. */
async function question(): Promise<void> {
  const half = process.argv.includes('--half');
  const first = GERMAN[0]![1];
  const again = `${first} ${GERMAN[1]![1]}`;
  const lotsman = [first, again, GERMAN[2]![1], GERMAN[3]![1], GERMAN[4]![1]];
  const people = ['Ja.', 'Nein.', 'Ja, bitte.', 'Das weiß ich nicht.'];
  const audio = await voicesOf([...lotsman, ...people]);
  const clip = (text: string): Float32Array => audio[[...lotsman, ...people].indexOf(text)]!;
  const log: Array<{ what: string; at: number }> = [];
  const talk = await listener(
    !half,
    (text, since) => {
      log.push({
        what: `heard "${text}" ${since === null ? '?' : Math.round(since)} ms after the voice`,
        at: now(),
      });
      return questions.hear(text, since);
    },
    () => questions.next(),
  );
  const { mic, aloud, events } = talk;
  const questions: SpokenQuestions = new SpokenQuestions({
    mode: () => 'answer',
    quiet: talk.quiet,
    say: (text) => {
      const before = played().length;
      const line = aloud.line(german(text));
      log.push({ what: `says "${german(text).slice(0, 12)}…"`, at: now() });
      // The room hears it when it plays, not when it is asked for.
      void until(() => played().length > before, 10_000).then(() =>
        mic.speak(clip(german(text)), residueGain, () => echoMs > 0 || aloud.audible, echoMs),
      );
      return line;
    },
    settle: (id, option) => {
      log.push({ what: `settled ${option}`, at: now() });
      questions.drop(id);
    },
  });
  const options = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' as const },
    { optionId: 'decline', name: 'Decline', kind: 'reject_once' as const },
  ];
  const view = { tool: 'Edit', kind: 'edit', locations: ['src/greeting.ts'], rawInput: null, options };
  let wrong = 0;
  let notTaken = 0;
  const waits: number[] = [];
  /** Asks, plays the answers (`null`: nobody says a word), and compares how it ended. */
  const scene = async (name: string, answers: ReadonlyArray<readonly [string, number]>, wanted: string) => {
    await until(talk.quiet, 10_000);
    log.length = 0;
    events.length = 0;
    const id = name;
    const before = played().length;
    questions.ask({ id, view } satisfies PermissionQuestion, '/tmp/project');
    await until(() => played().length > before, 10_000);
    let end = 0;
    for (const [text, gap] of answers) {
      if (gap >= 0) {
        // After the voice, and after all it says in between.
        await until(() => !aloud.audible, 15_000);
        await sleep(gap);
      } else await sleep(-gap);
      const asked = log.length;
      end = await mic.speak(clip(text));
      await until(() => log.length > asked, 5000);
      await sleep(300);
    }
    if (answers.length === 0) {
      await until(() => !aloud.audible, 15_000);
      await sleep(2500);
    }
    const settled = log.find((one) => one.what.startsWith('settled'));
    const got = settled?.what ?? 'open';
    const right = got === wanted && events.length === 0;
    // An answer that was not taken costs a second one; an answer nobody gave would cost a permission.
    const missed = got === 'open' && events.length === 0;
    if (missed && !right) notTaken++;
    else if (!right) wrong++;
    if (right && settled) waits.push(settled.at - end);
    const notes = [...log.slice(1), ...events].map((one) => one.what).join(', ');
    say(`  ${right ? 'ok    ' : missed ? 'missed' : 'WRONG '} ${name}: ${got} [${notes}]`);
    questions.drop(id);
    aloud.stop();
    await sleep(500);
  };
  say(`${half ? 'half' : 'full'} duplex, own voice at ${residueGain}, ${echoMs} ms late`);
  await scene('nobody answers', [], 'open');
  await scene('"Ja." after it', [['Ja.', 600]], 'settled allow');
  await scene('"Nein." after it', [['Nein.', 600]], 'settled decline');
  await scene('"Ja, bitte." after it', [['Ja, bitte.', 600]], 'settled allow');
  await scene('unclear, then only the echo of "ja oder nein"', [['Das weiß ich nicht.', 600]], 'open');
  await scene(
    'unclear, then "Ja."',
    [
      ['Das weiß ich nicht.', 600],
      ['Ja.', 1000],
    ],
    'settled allow',
  );
  await scene('"Ja." into the question', [['Ja.', -700]], 'open');
  await scene('"Ja." 200 ms after it', [['Ja.', 200]], 'settled allow');
  say(`end of the answer to it being settled: ${spread(waits)}`);
  say(`questions: ${wrong} answered wrongly, ${notTaken} answer(s) not taken`);
  talk.end();
}

/** This device's microphone as a file, and a recogniser that takes its time to load and then tells words by length. */
function localStandIn() {
  const mic = new FileMicrophone();
  const loadMs = Number(option('--load-ms') ?? 2000);
  const engine: ConversationEngine = {
    sampleRate: RATE,
    engine: 'stand-in',
    availability: async () => ({ kind: 'ready', local: true }),
    openSource: () => mic.source(),
    openRecognizer: async ({ endOfTurnMs }) => {
      await sleep(loadMs);
      let loud = 0;
      let quiet = 0;
      const text = (): string => Array.from({ length: Math.round(loud / 0.25) }, () => 'hier').join(' ');
      return {
        accept: (samples) => {
          if (Math.max(...samples) > 0.05) {
            loud += samples.length / RATE;
            quiet = 0;
          } else quiet += samples.length / RATE;
          const endpoint = loud > 0 && quiet * 1000 >= endOfTurnMs;
          return { text: text(), endpoint, ...(endpoint ? { endpointSource: 'vad' as const } : {}) };
        },
        finish: () => ({ text: text() }),
        reset: () => void (loud = 0),
        close() {},
      };
    },
  };
  return { engine, mic };
}

/** Silence after which each ends a turn. Assumed, and not known: from what their docs say about the shortest pause. */
const TURN_MS: Readonly<Record<HearingVendor, number>> = { elbic: 400, mistral: 600, elevenlabs: 650 };

const accessOf =
  (fake: boolean, keys: ReturnType<typeof cachedKeyring>) =>
  async (vendor: SpeechVendor): Promise<SpeechAccess> =>
    fake ? speechAccess(vendor, { key: FAKE_KEY }) : storedAccess(keys)(vendor);

/** A whole conversation through services, hearing and voice. */
async function talk(): Promise<void> {
  const vendor = option('--vendor') ?? 'elbic';
  if (!isHearingVendor(vendor)) throw new Error(`--vendor is one of ${HEARING_VENDORS.join(', ')}`);
  const real = process.argv.includes('--real');
  const voiceId = option('--voice') ?? (real ? null : 'stand-in');
  if (!voiceId) throw new Error('--real needs --voice <id>');
  const keys = cachedKeyring();
  const access = accessOf(!real, keys);
  // Says which key is missing before anything is asked.
  for (const needed of ['elevenlabs', vendor] as const) await access(needed);
  const mouth = real ? null : await fakeElevenLabs();
  const ear = real ? null : await fakeHearingServer(vendor);
  const firstMs = Number(option('--first-ms') ?? 300);
  if (mouth)
    Object.assign(mouth.speech, { firstMs: () => firstMs, msPerCharacter: 65, pieceMs: 100, pace: 5 });
  if (ear)
    Object.assign(ear.script, {
      msPerWord: 250,
      textMs: Number(option('--text-ms') ?? 150),
      turnMs: Number(option('--turn-ms') ?? TURN_MS[vendor]),
    });
  const questions = [
    'Welche Sitzungen laufen gerade?',
    'Starte den Build noch einmal und sag mir, ob die Tests grün sind.',
    'Ja.',
    'Wie weit ist der Umbau?',
  ];
  /** A tone as long as the words take: what the stand-ins count. */
  const tone = (text: string) =>
    new Float32Array(text.split(' ').length * 0.25 * RATE).map((_, i) => 0.2 * Math.sin(i / 5));
  const audio = real ? await voicesOf(questions) : questions.map(tone);
  const { engine, mic } = real ? await engines(false) : localStandIn();
  const notices: string[] = [];
  const writes: number[] = [];
  const silent = { speak() {}, cancel() {}, speaking: false };
  const { engine: speech } = withHostedSpeech(
    { engine: { synthesis: silent, utterance: (text) => ({ text }) } },
    {
      settings: () => ({ provider: 'elevenlabs', voice: voiceId }),
      access: () => access('elevenlabs'),
      fetch: (url, init) => fetch(mouth ? url.replace('https://api.elevenlabs.io', mouth.url) : url, init),
      openPlayer: () => {
        const player = pcmPlayer();
        return { ...player, write: (pcm) => (writes.push(now()), player.write(pcm)) };
      },
    },
  );
  /** Loads of the model on this device. */
  let loads = 0;
  const counted = {
    ...engine,
    openRecognizer: (how: Parameters<typeof engine.openRecognizer>[0]) => (
      loads++,
      engine.openRecognizer(how)
    ),
  };
  const none = { availability: async () => ({ kind: 'unavailable', reason: '' }) as const } as never;
  const { conversation } = withHostedHearing(
    { transcriber: none, recorder: none, conversation: counted },
    {
      chosen: () => vendor,
      agreed: () => null,
      agree: () => undefined,
      access,
      ...(ear ? { api: ear.url } : {}),
    },
  );
  const start = async (onSend: (text: string) => void, aloud: ReturnType<typeof readAloud> | null) => {
    let state: HandsFreeState = { kind: 'idle' };
    const hf = handsFree({
      engine: conversation!.bind!({ voice: null, onNotice: (message) => void notices.push(message) }),
      voice: null,
      silenceSeconds: 0,
      patience: () => patience,
      speaking: () => aloud?.audible === true,
      whenQuiet: () => aloud?.whenQuiet(sleep) ?? Promise.resolve(),
      spoken: () => aloud?.recent ?? [],
      onSend,
      onState: (next) => (state = next),
    });
    const tapped = now();
    void hf.start();
    if (!(await until(() => state.kind === 'listening', 30_000))) throw new Error('it never listened');
    return { hf, took: now() - tapped, state: () => state };
  };
  const stopClock = mic.run();
  const before = rssMb();
  let sentAt = 0;
  let hf: ReturnType<typeof handsFree> | null = null;
  const aloud = readAloud({
    engine: speech!.bind!({ voice: null, onNotice: (message) => void notices.push(message) }),
    onSpeechStart: () => hf?.speechStarted(),
  });
  aloud.setConversation(true);
  const talking = await start(() => {
    sentAt = now();
    void (async () => {
      await sleep(agentMs);
      for (const word of ANSWER.join('').split(/(?<= )/)) {
        aloud.feed(word);
        await sleep(35);
      }
      aloud.end();
    })();
  }, aloud);
  hf = talking.hf;
  say(`heard by ${vendor}`);
  say(`tap to listening: ${talking.took} ms`);
  const toSent: number[] = [];
  const toSound: number[] = [];
  const again: number[] = [];
  for (const [index, question] of questions.entries()) {
    ear?.script.says.push(question);
    sentAt = 0;
    writes.length = 0;
    const end = await mic.speak(audio[index]!);
    if (!(await until(() => writes.length > 0, 12_000))) {
      say(`  "${question}" got no answer`);
      continue;
    }
    toSent.push(sentAt - end);
    toSound.push(writes[0]! - end);
    await until(() => !aloud.audible, 30_000);
    const quiet = now();
    await until(() => talking.state().kind === 'listening', 10_000);
    again.push(now() - quiet);
    await sleep(500);
  }
  say(`last word to the message: ${spread(toSent)}`);
  say(`last word to the first sound, agent ${agentMs} ms: ${spread(toSound)}`);
  say(`end of the voice to listening again: ${spread(again)}`);
  say(
    `connections for hearing: ${ear?.asked.length ?? '-'}; models loaded here: ${loads}, +${rssMb() - before} MB; notices: ${notices.length}`,
  );
  hf.stop('cancelled');
  aloud.end();
  if (ear) {
    const said = 'eins zwei drei vier fünf sechs sieben acht.';
    for (const [kind, prepare, meanwhile] of [
      ['cut in the middle', () => undefined, () => ear.cut()],
      ['silent from the middle on', () => undefined, () => (ear.script.silent = true)],
      [
        'refused (credit used up)',
        () => Object.assign(ear.script, { silent: false, refuse: true }),
        () => undefined,
      ],
    ] as const) {
      prepare();
      notices.length = 0;
      loads = 0;
      ear.script.says.splice(0, Infinity, said);
      const got: Array<{ text: string; at: number }> = [];
      const one = await start((text) => got.push({ text, at: now() }), null);
      await sleep(300);
      const speaking = mic.speak(tone(said));
      await sleep(900);
      meanwhile();
      const end = await speaking;
      await until(() => got.length > 0, 20_000);
      say(
        `${kind}: sent ${(got[0]?.at ?? NaN) - end} ms after the last word "${got.map((g) => g.text).join('" "')}"; model loads ${loads}; "${notices.join('" "')}"`,
      );
      one.hf.stop('cancelled');
    }
    ear.close();
    await mouth?.close();
  }
  stopClock();
}

const parts = { hear, answer, interrupt, command, echo, question, voice: hostedVoice, talk } as const;
let code = 0;
say(`part ${part}, patience ${patience}`);
try {
  await parts[part as keyof typeof parts]();
} catch (error) {
  say(`FAIL ${String(error)}\n${error instanceof Error ? (error.stack ?? '') : ''}`);
  code = 1;
} finally {
  if (existsSync(work)) rmSync(work, { recursive: true, force: true });
}
process.exit(code);
