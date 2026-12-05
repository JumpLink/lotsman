/**
 * What `LOTSMAN_APP_SPEECH` stands in for — a `speechSynthesis`-shaped object that **never makes a
 * sound**.
 *
 * `LotsmanChat` takes an optional `speech` engine from its host (`packages/widget/src/chat.ts`), and
 * lotsman's own window passes none: the app ships no speech engine, so the Conversation toggle is not
 * offered there. Without a stand-in, the toggle and the sentences it would speak are the only part
 * of the composer that is written, tested on both runtimes, and never once seen — the same reason
 * `model-policy-hook.ts` exists next door.
 *
 * **Silent on purpose, and the only engine any test or screenshot run may use.** It records what it
 * was asked to say and prints each line, so a headless run shows the sentence boundaries the
 * chunker found, in order. A real engine in a test run would talk out loud on the workstation.
 */

import type {
  SpeechEngine,
  SpeechSynthesisLike,
  SpeechUtteranceLike,
  VoiceAvailability,
  VoiceProgress,
  VoiceSetup,
} from '@lotsman/widget';

import type { AppSpeech } from './speech-engine.ts';

/** What a run asked for, in the order it asked. Readable after the run, for a smoke check. */
export class SilentSynthesis implements SpeechSynthesisLike {
  readonly spoken: string[] = [];
  #speaking = false;

  get speaking(): boolean {
    return this.#speaking;
  }

  speak(utterance: SpeechUtteranceLike): void {
    this.spoken.push(utterance.text);
    this.#speaking = true;
    console.log(`lotsman: would speak — ${utterance.text}`);
  }

  cancel(): void {
    this.#speaking = false;
    console.log('lotsman: would stop speaking');
  }
}

/** The hook's flag as an engine, or `undefined` for a window with no speech at all. */
export function speechFromHook(on: boolean): SpeechEngine | undefined {
  if (!on) return undefined;
  const synthesis = new SilentSynthesis();
  return { synthesis, utterance: (text: string) => ({ text }) };
}

/** A voice setup that downloads nothing: 67 MB announced, a few ticks of progress, cancelable. */
export class FakeVoiceSetup implements VoiceSetup {
  #ready = false;
  readonly tickMs: number;
  constructor(tickMs = 400) {
    this.tickMs = tickMs;
  }
  async availability(): Promise<VoiceAvailability> {
    return this.#ready
      ? { kind: 'ready' }
      : { kind: 'needs-voice', voice: 'thorsten-medium', bytes: 67_000_000 };
  }
  async install(onProgress: (progress: VoiceProgress) => void, signal?: AbortSignal): Promise<void> {
    const total = 67_000_000;
    for (let step = 1; step <= 10; step++) {
      if (signal?.aborted) throw new Error('aborted');
      await new Promise<void>((resolve) => setTimeout(resolve, this.tickMs));
      onProgress({ done: (total / 10) * step, total });
    }
    this.#ready = true;
  }
}

/** The hook as the app's speech: silent engine, plus the fake setup or the unavailable reason. */
export function appSpeechFromHook(
  on: boolean,
  voice: 'download' | 'unavailable' | undefined,
): AppSpeech | undefined {
  if (voice === 'unavailable') return { unavailable: 'The voice is not installed (stand-in).' };
  const engine = speechFromHook(on || voice === 'download');
  if (!engine) return undefined;
  return voice === 'download' ? { engine, setup: new FakeVoiceSetup() } : { engine };
}
