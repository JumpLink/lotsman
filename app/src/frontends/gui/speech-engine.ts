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

import { hostedSpeechEngine, speechAudio, speechRequest, type SpeechProviderSettings } from '@lotsman/core';
import type {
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
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** A server that has not answered by then is treated as offline: the local voice takes over. */
export const SPEECH_TIMEOUT_MS = 10_000;

/**
 * One sentence to WAV: the key from the keyring, `speechRequest`, the HTTP call with a timeout, and
 * `speechAudio`. The key is only ever put into the request header.
 */
export function hostedSynthesize(
  fetchFn: FetchLike,
  key: (settings: SpeechProviderSettings) => Promise<string | null>,
  timeoutMs = SPEECH_TIMEOUT_MS,
): (settings: SpeechProviderSettings, text: string, signal: AbortSignal) => Promise<Uint8Array> {
  return async (settings, text, signal) => {
    const request = speechRequest(settings, text, await key(settings));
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

/** Plays a WAV through the first of pw-play, paplay, aplay; `null` when none is on `PATH`. */
export function wavPlayer(): ((wav: Uint8Array, signal: AbortSignal) => Promise<void>) | null {
  const paths = (process.env['PATH'] ?? '').split(':');
  const found = ['pw-play', 'paplay', 'aplay'].find((bin) => paths.some((dir) => existsSync(join(dir, bin))));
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
  readonly key: (settings: SpeechProviderSettings) => Promise<string | null>;
  readonly fetch?: FetchLike;
  readonly play?: ((wav: Uint8Array, signal: AbortSignal) => Promise<void>) | null;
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
      synthesize: hostedSynthesize(fetchFn, deps.key),
      play,
    }),
  };
}
