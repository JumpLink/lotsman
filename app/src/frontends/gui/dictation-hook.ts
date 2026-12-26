/**
 * `frontends/gui/dictation-hook.ts` — the app's push-to-talk engine, and what `LOTSMAN_APP_DICTATION`
 * stands in for.
 *
 * `LotsmanChat` takes an optional `dictation` (a `Transcriber` and a `Recorder`, ports from core).
 * The real adapter is `dictation-engine.ts` (`@gjsify/speech-recognition` plus `@gjsify/media-capture`);
 * this file holds the fake that `LOTSMAN_APP_DICTATION` selects and the "unavailable" shape both share.
 *
 * **The fake never touches a microphone or a speaker.** It "records" a quarter second of synthetic
 * silence and "transcribes" it to a fixed line, so the whole flow — hold, release, text in the entry,
 * not sent — can be exercised and photographed headless. It is the only engine a test or screenshot run
 * may use.
 */

import type { ConversationEngine, PcmAudio, Recorder, Transcriber } from '@lotsman/core';

import { _ } from '../../i18n.ts';

export interface AppDictation {
  readonly transcriber: Transcriber;
  readonly recorder: Recorder;
  /** The haptic tick of a live microphone, on a host with a motor (`feedbackd`); absent elsewhere. */
  readonly onCapturing?: () => void;
  /** Hands-free (stage 3): absent when the streaming model's backend is. */
  readonly conversation?: ConversationEngine;
}

/** The text the fake answers with, so a run and a test can look for it. */
export const FAKE_DICTATION_TEXT = 'Dies ist ein Diktat.';

const SAMPLE_RATE = 16_000;

/** Quarter of a second of zeros: long enough to pass the tap threshold, and silent by construction. */
export function syntheticAudio(seconds = 0.25): PcmAudio {
  return { samples: new Float32Array(Math.round(SAMPLE_RATE * seconds)), sampleRate: SAMPLE_RATE };
}

export class FakeRecorder implements Recorder {
  recording = false;
  async start(): Promise<void> {
    this.recording = true;
    console.log('lotsman: would record');
  }
  async stop(): Promise<PcmAudio> {
    this.recording = false;
    console.log('lotsman: would stop recording');
    return syntheticAudio();
  }
  cancel(): void {
    this.recording = false;
  }
}

export class FakeTranscriber implements Transcriber {
  readonly heard: Array<{ phrases: number; lang?: string }> = [];
  async availability() {
    return { kind: 'ready', local: true } as const;
  }
  async transcribe(_input: PcmAudio | string, options?: { lang?: string; phrases?: readonly unknown[] }) {
    this.heard.push({
      phrases: options?.phrases?.length ?? 0,
      ...(options?.lang ? { lang: options.lang } : {}),
    });
    return { text: FAKE_DICTATION_TEXT, language: options?.lang ?? 'de-DE', engine: 'fake' };
  }
}

/** No engine: `availability()` says why, and the button shows it. */
export function unavailableDictation(reason: string): AppDictation {
  return {
    transcriber: {
      availability: async () => ({ kind: 'unavailable', reason }),
      transcribe: async () => {
        throw new Error(reason);
      },
    },
    recorder: {
      start: async () => {
        throw new Error(reason);
      },
      stop: async () => syntheticAudio(0),
      cancel: () => {},
    },
  };
}

/** For the main session's page where nothing can hear: it says so, and is for writing. */
export function noConversation(): ConversationEngine {
  const reason = _('Speech recognition is not available here.');
  const none = (): never => {
    throw new Error(reason);
  };
  return {
    availability: async () => ({ kind: 'unavailable', reason }),
    openSource: none,
    openRecognizer: async () => none(),
    sampleRate: 16_000,
    engine: 'none',
  };
}

/** Says it can hear, so that a page for talking looks as it does after setup. It opens nothing: a tap fails. */
function fakeConversation(): ConversationEngine {
  return { ...noConversation(), availability: async () => ({ kind: 'ready', local: true }), engine: 'fake' };
}

/** The hook's flag as an engine: the fake when on, an engine that says it is off otherwise. */
export function dictationFromHook(on: boolean): AppDictation {
  return on
    ? { transcriber: new FakeTranscriber(), recorder: new FakeRecorder(), conversation: fakeConversation() }
    : unavailableDictation(_('Dictation is switched off.'));
}
