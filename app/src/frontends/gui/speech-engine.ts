/**
 * `frontends/gui/speech-engine.ts` — which engine reads the answers aloud (ADR 0010 stage 1).
 *
 * **Pluggable, and the real one is preferred.** `@gjsify/speech-synthesis` speaks through libspiel when
 * the host has a Spiel provider, else through its `sherpa` route: Piper's German voice (Thorsten) in a
 * helper process from `@gjsify/sherpa-tts-linux-<arch>`, played with `pw-play`. It is imported by a
 * literal specifier like `@gjsify/speech-recognition` in `dictation-engine.ts`: GJS cannot resolve a
 * bare specifier at run time, so a name hidden in a variable never loaded and the toggle stayed off.
 *
 * The module's shape is the W3C one plus an optional `voiceSetup` (availability and first-use install),
 * which is `VoiceSetup` from core. Without `voiceSetup`, a usable engine is one that lists a voice.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

import {
  ELEVENLABS_API,
  ELEVENLABS_SAMPLE_RATE,
  elevenLabsProblem,
  firstToSpeak,
  hostedSpeechEngine,
  KEY_CHECKS,
  keyVerdict,
  parseElevenLabsVoices,
  PieceBuffer,
  speechAudio,
  speechRequest,
  SpeechRefused,
  type KeyUse,
  type KeyVerdict,
  type SpeechAccess,
  type SpeechAccessSource,
  type SpeechProviderSettings,
  type SpeechVendor,
  type SpeechVoice,
} from '@lotsman/core';
import type {
  PcmPlayer,
  SpeechContext,
  SpeechEngine,
  SpeechSynthesisLike,
  SpeechUtteranceLike,
  VoiceAvailability,
  VoiceProgress,
  VoiceSetup,
} from '@lotsman/core';

import { _ } from '../../i18n.ts';

export interface SynthesisModule {
  readonly speechSynthesis: SpeechSynthesisLike & { getVoices(): ReadonlyArray<unknown> };
  readonly SpeechSynthesisUtterance: new (text: string) => SpeechUtteranceLike;
  readonly voiceSetup?: VoiceSetup;
  readonly warmth?: VoiceWarmth;
}

/** `SpeechEngine`'s `prepare` and `release`. */
export interface VoiceWarmth {
  prepare(): void;
  release(): void;
}

export interface AppSpeech {
  readonly engine?: SpeechEngine;
  readonly setup?: VoiceSetup;
  /** Why there is no usable engine; the toggle is then offered insensitive with this tooltip. */
  readonly unavailable?: string;
}

/** The part of `@gjsify/speech-synthesis` the voice setup reads; a fake in the tests. */
export interface SynthesisPackage {
  findSherpaHelper(): string | null;
  /** `available` | `downloadable` | `downloading` | `unavailable`; never downloads. */
  synthesisModelAvailability(): string;
  installSynthesisModel(options: {
    onProgress?: (progress: { received: number; total: number }) => void;
    signal?: AbortSignal;
  }): Promise<boolean>;
  hasSpeechSynthesisBackend(): Promise<boolean>;
  describeSpeechSynthesisBackend(): Promise<string>;
  readonly DEFAULT_SYNTHESIS_MODEL: string;
  readonly SYNTHESIS_MODELS: ReadonlyArray<{
    readonly id: string;
    readonly voiceName: string;
    readonly files: ReadonlyArray<{ readonly bytes: number }>;
  }>;
}

/**
 * Ready when the local voice is there, or when Spiel can speak; else the one download the `sherpa`
 * route needs. The local voice is asked first because it costs a few file checks, while the Spiel
 * probe is a D-Bus round trip whose answer the package caches for the process.
 */
export function gjsifyVoiceSetup(pkg: SynthesisPackage): VoiceSetup {
  const model = pkg.SYNTHESIS_MODELS.find((m) => m.id === pkg.DEFAULT_SYNTHESIS_MODEL);
  return {
    async availability(): Promise<VoiceAvailability> {
      const helper = pkg.findSherpaHelper() !== null;
      const local = pkg.synthesisModelAvailability();
      if (helper && local === 'available') return { kind: 'ready' };
      if (await pkg.hasSpeechSynthesisBackend()) return { kind: 'ready' };
      if (helper && model && (local === 'downloadable' || local === 'downloading')) {
        const bytes = model.files.reduce((sum, file) => sum + file.bytes, 0);
        return { kind: 'needs-voice', voice: model.voiceName, bytes };
      }
      return { kind: 'unavailable', reason: await pkg.describeSpeechSynthesisBackend() };
    },
    async install(onProgress: (progress: VoiceProgress) => void, signal?: AbortSignal): Promise<void> {
      const ok = await pkg.installSynthesisModel({
        onProgress: ({ received, total }) => onProgress({ done: received, total: total > 0 ? total : null }),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted)
        throw Object.assign(new Error('The voice download was cancelled.'), { name: 'AbortError' });
      if (!ok) throw new Error(_('The download failed or its checksum did not match.'));
    },
  };
}

/** The part of `@gjsify/speech-synthesis` that keeps the local voice loaded; a fake in the tests. */
export interface WarmablePackage {
  describeSpeechSynthesisBackend(): Promise<string>;
  readonly speechSynthesis: SpeechSynthesisLike;
  readonly SpeechSynthesis: new () => SpeechSynthesisLike;
  readonly SpeechSynthesisUtterance: new (text: string) => SpeechUtteranceLike;
}

/**
 * The local voice loaded before its first sentence, and its process (127 MB) ended after a
 * conversation. The package has no call for either, but all its `SpeechSynthesis` objects share one
 * helper process: it loads the model for any text, answers an empty one with "nothing to speak" and
 * plays nothing, and a cancelled utterance ends it. An object of its own, so that `speaking` of the
 * one the chats use stays false. Spiel's providers keep their own voices loaded and are left alone.
 */
export function voiceWarmth(pkg: WarmablePackage): VoiceWarmth {
  let warm: SpeechSynthesisLike | null = null;
  let wanted = false;
  const empty = async (): Promise<SpeechSynthesisLike | null> => {
    if (!(await pkg.describeSpeechSynthesisBackend()).startsWith('sherpa')) return null;
    return (warm ??= new pkg.SpeechSynthesis());
  };
  const busy = (): boolean => pkg.speechSynthesis.speaking || pkg.speechSynthesis.pending === true;
  return {
    prepare(): void {
      wanted = true;
      empty()
        .then((synthesis) => {
          if (wanted && !busy()) synthesis?.speak(new pkg.SpeechSynthesisUtterance(''));
        })
        // The first sentence loads it then, as without this.
        .catch(() => undefined);
    },
    release(): void {
      wanted = false;
      empty()
        .then(async (synthesis) => {
          if (!synthesis || wanted || busy()) return;
          synthesis.cancel();
          synthesis.speak(new pkg.SpeechSynthesisUtterance(''));
          // Only cancelling what the helper has in hand ends it, and that is some promise turns away
          // (backend, queue, start); its answer needs a turn of the main loop, so it cannot come first.
          for (let turn = 0; turn < 20; turn++) await Promise.resolve();
          // Another chat may have begun to speak through the same helper meanwhile.
          if (!wanted && !busy()) synthesis.cancel();
        })
        .catch(() => undefined);
    },
  };
}

/**
 * Point the engine at the helper a package ships beside the bundle (`lib/lotsman-app/sherpa-tts/`).
 * Its own lookup walks up to a `node_modules`, which an installed package does not have.
 */
export function useShippedSherpaHelper(
  env: NodeJS.ProcessEnv = process.env,
  bundleUrl = import.meta.url,
): void {
  if (env.GJSIFY_SHERPA_TTS) return;
  const helper = join(dirname(fileURLToPath(bundleUrl)), 'sherpa-tts', 'gjsify-sherpa-tts');
  if (existsSync(helper)) env.GJSIFY_SHERPA_TTS = helper;
}

export async function loadSynthesis(): Promise<SynthesisModule> {
  useShippedSherpaHelper();
  const pkg = await import('@gjsify/speech-synthesis');
  return {
    speechSynthesis: pkg.speechSynthesis,
    SpeechSynthesisUtterance: pkg.SpeechSynthesisUtterance,
    voiceSetup: gjsifyVoiceSetup(pkg),
    warmth: voiceWarmth(pkg),
  };
}

export async function realSpeech(load: () => Promise<SynthesisModule> = loadSynthesis): Promise<AppSpeech> {
  let mod: SynthesisModule;
  try {
    mod = await load();
  } catch {
    return { unavailable: _('The speech engine is not installed.') };
  }
  const engine: SpeechEngine = {
    synthesis: mod.speechSynthesis,
    utterance: (text) => new mod.SpeechSynthesisUtterance(text),
    ...(mod.warmth ? { prepare: mod.warmth.prepare, release: mod.warmth.release } : {}),
  };
  if (mod.voiceSetup) return { engine, setup: mod.voiceSetup };
  try {
    if (mod.speechSynthesis.getVoices().length > 0) return { engine };
  } catch {
    /* fall through to unavailable */
  }
  return { unavailable: _('No voice is installed on this computer.') };
}

// ── Speaking through a server (ADR 0022) ────────────────────────────────────────────────────────

/** The part of `fetch` a request needs; a fake in the tests. */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
    redirect?: 'error';
  },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  /** The answer as it arrives. Absent in a fake that has none: read whole then. */
  body?: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> };
  } | null;
}>;

/** What lets a request in, asked for anew each time; `null` where the server asks for nothing. */
export type SpeechAccessFor = (settings: SpeechProviderSettings) => Promise<SpeechAccess | null>;

/** A server that has not answered by then is treated as offline: the local voice takes over. */
export const SPEECH_TIMEOUT_MS = 10_000;

/**
 * One sentence to WAV: the access from the keyring, `speechRequest`, the HTTP call with a timeout, and
 * `speechAudio`. It is only ever put into the request header.
 */
export function hostedSynthesize(
  fetchFn: FetchLike,
  access: SpeechAccessFor,
  timeoutMs = SPEECH_TIMEOUT_MS,
): (settings: SpeechProviderSettings, text: string, signal: AbortSignal) => Promise<Uint8Array> {
  return async (settings, text, signal) => {
    const request = speechRequest(settings, text, await access(settings));
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      const response = await fetchFn(request.url, {
        method: request.method,
        headers: { ...request.headers },
        body: request.body,
        signal: controller.signal,
        ...(request.redirect ? { redirect: request.redirect } : {}),
      });
      const body = new Uint8Array(await response.arrayBuffer());
      return speechAudio(settings.provider, {
        status: response.status,
        contentType: response.headers.get('content-type'),
        sampleRate: response.headers.get('x-sample-rate'),
        body,
      });
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted)
        throw new Error(_('the speech server did not answer in time'));
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  };
}

/** No sound by then: the same request once more, and the first to answer wins (ADR 0069). */
export const SECOND_REQUEST_MS = 1_500;
/** No sound from either by then: the local voice takes over. */
export const SOUND_WITHIN_MS = 4_000;
/** A sentence arrives several times faster than it sounds: a hole this long is a lost connection. */
export const SOUND_HOLE_MS = 2_000;

export interface StreamLimits {
  readonly secondAfterMs: number;
  readonly firstWithinMs: number;
  readonly nextWithinMs: number;
}

const STREAM_LIMITS: StreamLimits = {
  secondAfterMs: SECOND_REQUEST_MS,
  firstWithinMs: SOUND_WITHIN_MS,
  nextWithinMs: SOUND_HOLE_MS,
};

/** The person's language as the service wants it, `de`; `undefined` for a locale without one. */
export function spokenLanguage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const locale = [env['LANGUAGE']?.split(':')[0], env['LC_ALL'], env['LC_MESSAGES'], env['LANG']].find(
    Boolean,
  );
  return /^([a-z]{2})(?:[_.@-]|$)/.exec(locale ?? '')?.[1];
}

/** What a failed request means, never in the words of the HTTP client: those may hold what was sent. */
function unreachable(error: unknown): Error {
  return error instanceof SpeechRefused || error instanceof ServiceProblem
    ? error
    : new ServiceProblem(_('ElevenLabs cannot be reached'));
}
class ServiceProblem extends Error {}

/** One sentence as raw audio, as it arrives; a second request when the first stays silent. */
export function hostedStream(
  fetchFn: FetchLike,
  access: SpeechAccessFor,
  limits: StreamLimits = STREAM_LIMITS,
  language = spokenLanguage(),
): (
  settings: SpeechProviderSettings,
  text: string,
  context: SpeechContext,
  signal: AbortSignal,
) => AsyncIterable<Uint8Array> {
  async function* ask(
    settings: SpeechProviderSettings,
    text: string,
    context: SpeechContext,
    signal: AbortSignal,
  ): AsyncGenerator<Uint8Array> {
    try {
      const { url, ...init } = speechRequest(settings, text, await access(settings), {
        language,
        ...context,
      });
      const response = await fetchFn(url, { ...init, headers: { ...init.headers }, signal });
      const type = response.headers.get('content-type') ?? '';
      if (response.status !== 200 || /json|text/.test(type)) {
        const body = new TextDecoder().decode(await response.arrayBuffer()).slice(0, 2_000);
        const problem = elevenLabsProblem(response.status, body);
        throw problem instanceof SpeechRefused ? problem : new ServiceProblem(problem.message);
      }
      if (!response.body) {
        yield new Uint8Array(await response.arrayBuffer());
        return;
      }
      const reader = response.body.getReader();
      try {
        for (let next = await reader.read(); !next.done; next = await reader.read())
          if (next.value) yield next.value;
      } finally {
        reader.cancel().catch(() => undefined);
      }
    } catch (error) {
      throw unreachable(error);
    }
  }
  return (settings, text, context, signal) =>
    firstToSpeak((attempt) => ask(settings, text, context, attempt), { ...limits, signal });
}

/** The voices of the person's account. Rejects with a sentence for the person. */
export async function elevenLabsVoices(
  access: () => Promise<SpeechAccess>,
  fetchFn: FetchLike = (url, init) => fetch(url, init),
  language = spokenLanguage() ?? 'en',
  signal: AbortSignal = AbortSignal.timeout(SPEECH_TIMEOUT_MS),
): Promise<SpeechVoice[]> {
  try {
    const response = await fetchFn(`${ELEVENLABS_API}/v1/voices`, {
      method: 'GET',
      headers: { ...(await access()).headers },
      signal,
      redirect: 'error',
    });
    const body = new TextDecoder().decode(await response.arrayBuffer());
    if (response.status !== 200) {
      const problem = elevenLabsProblem(response.status, body.slice(0, 2_000));
      throw problem instanceof SpeechRefused ? problem : new ServiceProblem(problem.message);
    }
    return parseElevenLabsVoices(JSON.parse(body), language);
  } catch (error) {
    throw unreachable(error);
  }
}

/** Whether the service accepts the stored key. One free request; never rejects. */
export async function checkSpeechKey(
  vendor: SpeechVendor,
  use: KeyUse,
  access: SpeechAccessSource,
  fetchFn: FetchLike = (url, init) => fetch(url, init),
  signal: AbortSignal = AbortSignal.timeout(SPEECH_TIMEOUT_MS),
): Promise<KeyVerdict> {
  try {
    const response = await fetchFn(KEY_CHECKS[vendor], {
      method: 'GET',
      headers: { ...(await access(vendor)).headers },
      signal,
      redirect: 'error',
    });
    const body = new TextDecoder().decode(await response.arrayBuffer());
    return keyVerdict(vendor, use, response.status, body.slice(0, 2_000));
  } catch (error) {
    return error instanceof SpeechRefused ? 'refused' : 'unreachable';
  }
}

/** Have a voice say one short sentence, until `signal` aborts. Rejects with a sentence for the person. */
export async function sayOnce(
  settings: SpeechProviderSettings,
  text: string,
  access: SpeechAccessFor,
  signal: AbortSignal,
  fetchFn: FetchLike = (url, init) => fetch(url, init),
  openPlayer: () => PcmPlayer = pcmPlayer,
): Promise<void> {
  let player: PcmPlayer | null = null;
  const stop = (): void => player?.kill();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const pieces = new PieceBuffer(hostedStream(fetchFn, access)(settings, text, {}, signal));
    for (let piece = await pieces.next(); piece !== null && !signal.aborted; piece = await pieces.next()) {
      player ??= openPlayer();
      await player.write(piece);
    }
    await player?.end();
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

/** The first of `names` on `PATH`. */
function onPath(names: readonly string[]): string | undefined {
  const paths = (process.env['PATH'] ?? '').split(':');
  return names.find((bin) => paths.some((dir) => existsSync(join(dir, bin))));
}

const RATE = String(ELEVENLABS_SAMPLE_RATE);
/** How each player takes raw 16-bit mono audio from its input. */
const PCM_PLAYERS: Readonly<Record<string, readonly string[]>> = {
  'pw-cat': ['-p', '-a', '--rate', RATE, '--format', 's16', '--channels', '1', '--latency', '50ms', '-'],
  paplay: ['--raw', `--rate=${RATE}`, '--format=s16le', '--channels=1'],
  aplay: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', RATE, '-c', '1', '-'],
};

/**
 * A player that takes raw audio as it arrives. Measured on PipeWire 1.6.12: it takes about 1.4 s ahead and then
 * keeps the pace of the sound, a hole in the audio does no harm, and it is gone 2 ms after it is killed.
 */
export function pcmPlayer(): PcmPlayer {
  const found = onPath(Object.keys(PCM_PLAYERS));
  if (!found) throw new ServiceProblem(_('the sound cannot be played'));
  const child = spawn(found, [...PCM_PLAYERS[found]!], { stdio: ['pipe', 'ignore', 'ignore'] });
  const { stdin } = child;
  const gone = new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code));
  });
  // A player that ends early closes the pipe; `gone` is what says so.
  stdin?.on('error', () => undefined);
  const failed = (): Error => new ServiceProblem(_('the sound cannot be played'));
  let killed = false;
  return {
    write: (pcm) =>
      new Promise<void>((resolve, reject) => {
        void gone.then(() => reject(failed()));
        stdin?.write(pcm, (error) => (error ? reject(failed()) : resolve()));
      }),
    async end() {
      stdin?.end();
      if ((await gone) !== 0 && !killed) throw failed();
    },
    kill() {
      if (killed) return;
      killed = true;
      child.kill('SIGTERM');
    },
  };
}

/** Plays a WAV through the first of pw-play, paplay, aplay; `null` when none is on `PATH`. */
export function wavPlayer(): ((wav: Uint8Array, signal: AbortSignal) => Promise<void>) | null {
  const found = onPath(['pw-play', 'paplay', 'aplay']);
  if (!found) return null;
  return (wav, signal) =>
    new Promise<void>((resolve, reject) => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-tts-'));
      const file = join(dir, 'sentence.wav');
      writeFileSync(file, wav);
      const child = spawn(found, [file], { stdio: 'ignore' });
      const abort = () => child.kill('SIGTERM');
      signal.addEventListener('abort', abort, { once: true });
      const done = (error?: Error) => {
        signal.removeEventListener('abort', abort);
        rmSync(dir, { recursive: true, force: true });
        if (error) reject(error);
        else resolve();
      };
      child.on('error', (error) => done(error));
      child.on('exit', (code) =>
        done(code === 0 || signal.aborted ? undefined : new Error(`${found} exited with ${code}`)),
      );
    });
}

export interface HostedDeps {
  readonly settings: () => SpeechProviderSettings;
  /** `null` where none is needed. */
  readonly access: SpeechAccessFor;
  readonly fetch?: FetchLike;
  readonly play?: ((wav: Uint8Array, signal: AbortSignal) => Promise<void>) | null;
  readonly openPlayer?: () => PcmPlayer;
}

/**
 * The app's speech with a server in front of the local voice. Without a local engine there is nothing
 * to fall back to, and without a player nothing to play a server's audio with: both leave it as it is.
 */
export function withHostedSpeech(speech: AppSpeech, deps: HostedDeps): AppSpeech {
  const play = deps.play === undefined ? wavPlayer() : deps.play;
  if (!speech.engine || !play) return speech;
  // A bare `fetch`, not `globalThis.fetch`: gjsify's bundler injects the GJS fetch where it sees the identifier.
  const fetchFn = deps.fetch ?? ((url, init) => fetch(url, init));
  return {
    ...speech,
    engine: hostedSpeechEngine(speech.engine, {
      settings: deps.settings,
      setup: speech.setup,
      synthesize: hostedSynthesize(fetchFn, deps.access),
      play,
      stream: hostedStream(fetchFn, deps.access),
      openPlayer: deps.openPlayer ?? pcmPlayer,
      connect: (settings) => {
        if (settings.provider !== 'elevenlabs') return;
        // The access from the keyring, and a connection the first sentence finds open. Without the access: nothing
        // is asked, only the handshake is wanted.
        void deps.access(settings).catch(() => null);
        fetchFn(ELEVENLABS_API, {
          method: 'HEAD',
          headers: { Connection: 'keep-alive' },
          signal: AbortSignal.timeout(SOUND_WITHIN_MS),
          redirect: 'error',
        }).then(
          (response) => response.arrayBuffer().catch(() => undefined),
          () => undefined,
        );
      },
    }),
  };
}
