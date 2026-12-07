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

export async function loadSynthesis(): Promise<SynthesisModule> {
  const pkg = await import('@gjsify/speech-synthesis');
  return {
    speechSynthesis: pkg.speechSynthesis,
    SpeechSynthesisUtterance: pkg.SpeechSynthesisUtterance,
    voiceSetup: gjsifyVoiceSetup(pkg),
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
  };
  if (mod.voiceSetup) return { engine, setup: mod.voiceSetup };
  try {
    if (mod.speechSynthesis.getVoices().length > 0) return { engine };
  } catch {
    /* fall through to unavailable */
  }
  return { unavailable: _('No voice is installed on this computer.') };
}
