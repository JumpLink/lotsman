/**
 * `frontends/gui/speech-engine.ts` — which engine reads the answers aloud (ADR 0010 stage 1).
 *
 * **Pluggable, and the real one is preferred.** `@gjsify/speech-synthesis` (sherpa-onnx + Piper, run as a
 * separate helper process) is loaded lazily; it is not released yet, so a host without it gets
 * "unavailable" with a reason and the Conversation toggle is shown insensitive. The module is named
 * through a variable so the bundler does not try to resolve a package that may not be installed.
 *
 * The module's shape is the W3C one plus an optional `voiceSetup` (availability and first-use install),
 * which is `VoiceSetup` from core. Without `voiceSetup`, a usable engine is one that lists a voice.
 */

import type { SpeechEngine, SpeechSynthesisLike, SpeechUtteranceLike, VoiceSetup } from '@lotsman/core';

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

const MODULE = '@gjsify/speech-synthesis';

export async function loadSynthesis(): Promise<SynthesisModule> {
  const name = MODULE;
  return (await import(name)) as SynthesisModule;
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
