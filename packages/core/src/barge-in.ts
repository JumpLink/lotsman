/**
 * Barge-in: the person talks over Lotsman's voice, and the voice stops for them.
 *
 * **Only on an echo-cancelled microphone.** Without echo cancellation the microphone hears Lotsman's
 * own voice as loud as the person, so hands-free shuts it while speaking (the 6T echo, half duplex).
 * With a cancelled source (PipeWire's WebRTC echo-cancel) the voice is mostly gone from the signal,
 * but not all of it: a residue stays, louder on a phone whose speaker sits next to the microphone.
 *
 * **So one cue is never enough.** A barge-in needs both: the level above a floor for a stretch of
 * audio (a cough, a click or the residue's peaks are short), and words the recogniser made of it
 * (a loud noise without speech is not a turn). Counted in audio time, so the rule runs against fakes
 * with no clock. The defaults are a first guess for a phone at arm's length; a host may tune them.
 */

/** RMS (0..1) of the echo-cancelled signal above which a chunk counts as voiced. */
export const BARGE_IN_LEVEL = 0.015;
/** Voiced audio, in ms, before the person counts as talking. */
export const BARGE_IN_SPEECH_MS = 300;
/** A quieter stretch longer than this starts the count over: the voiced audio must hang together. */
export const BARGE_IN_GAP_MS = 250;

export interface BargeInOptions {
  /** Default `BARGE_IN_LEVEL`. */
  readonly level?: number;
  /** Default `BARGE_IN_SPEECH_MS`. */
  readonly speechMs?: number;
}

/** One chunk heard while Lotsman speaks: its level, its length, and the recogniser's text so far. */
export interface BargeInChunk {
  readonly level: number;
  readonly ms: number;
  readonly text: string;
}

export class BargeInDetector {
  readonly #level: number;
  readonly #speechMs: number;
  #voicedMs = 0;
  #gapMs = 0;

  constructor(options: BargeInOptions = {}) {
    this.#level = options.level ?? BARGE_IN_LEVEL;
    this.#speechMs = options.speechMs ?? BARGE_IN_SPEECH_MS;
  }

  /** `true` once the person is talking: loud enough, long enough, and with words. */
  hear(chunk: BargeInChunk): boolean {
    if (chunk.level >= this.#level) {
      this.#voicedMs += chunk.ms;
      this.#gapMs = 0;
    } else {
      this.#gapMs += chunk.ms;
      if (this.#gapMs > BARGE_IN_GAP_MS) this.#voicedMs = 0;
    }
    return this.#voicedMs >= this.#speechMs && chunk.text.trim() !== '';
  }

  /** A new voice starts: nothing heard before it counts. */
  reset(): void {
    this.#voicedMs = 0;
    this.#gapMs = 0;
  }
}

export function bargeInDetector(options?: BargeInOptions): BargeInDetector {
  return new BargeInDetector(options);
}
