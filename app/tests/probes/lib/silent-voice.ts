/**
 * A conversation without a sound, for probes of the real chat: a scripted microphone and a voice that only
 * notes its sentences. Nothing is recorded and nothing is played.
 */
import GLib from '@girs/glib-2.0';

import type { ConversationEngine, SpeechEngine } from '@lotsman/core';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE));
  });

/** Says what is put into `say`, one utterance after the other, each ended by the detector. */
export function scriptedEar(say: string[]): ConversationEngine {
  return {
    sampleRate: 16000,
    engine: 'probe',
    availability: async () => ({ kind: 'ready', local: true }),
    openSource() {
      let stopped = false;
      return {
        start() {},
        read: async () => (await sleep(20), stopped ? null : new Float32Array(1600)),
        stop: () => void (stopped = true),
      };
    },
    async openRecognizer() {
      let saying: string | null = null;
      let chunks = 0;
      return {
        accept() {
          if (saying === null) [saying, chunks] = [say.shift() ?? null, 0];
          if (saying === null) return { text: '', endpoint: false };
          return { text: saying, endpoint: ++chunks > 6, endpointSource: 'vad' as const };
        },
        finish: () => ({ text: saying ?? '' }),
        reset: () => void (saying = null),
        close() {},
      };
    },
  };
}

/** Each sentence "sounds" for 100 ms. */
export function notingVoice(said: string[]): SpeechEngine {
  let until = 0;
  return {
    synthesis: {
      speak(utterance) {
        said.push(utterance.text);
        until = Math.max(until, Date.now()) + 100;
      },
      cancel: () => void (until = 0),
      get speaking() {
        return Date.now() < until;
      },
    },
    utterance: (text) => ({ text }),
  };
}
