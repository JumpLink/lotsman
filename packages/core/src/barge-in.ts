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
  /** Words the recogniser must have made of it. Default 1. */
  readonly words?: number;
}

/** One chunk heard while Lotsman speaks: its level, its length, and the recogniser's text so far. */
export interface BargeInChunk {
  readonly level: number;
  readonly ms: number;
  readonly text: string;
}

/** A voice this long, in ms, is enough for a command word: "Stopp" lasts under 300 ms (ADR 0061). */
export const COMMAND_SPEECH_MS = 100;
/**
 * How long after a voice its words may still arrive: the recogniser's text trails the sound by about a
 * second, so "Stopp den Testlauf" is over before the first of its words is there.
 */
export const SPEECH_TEXT_MS = 2000;

export class BargeInDetector {
  readonly #level: number;
  #speechMs: number;
  #words: number;
  #voicedMs = 0;
  #gapMs = 0;
  /** Audio time since the last voiced stretch of `COMMAND_SPEECH_MS`, and of `speechMs`. */
  #sinceShortMs = Number.POSITIVE_INFINITY;
  #sinceSpeechMs = Number.POSITIVE_INFINITY;

  constructor(options: BargeInOptions = {}) {
    this.#level = options.level ?? BARGE_IN_LEVEL;
    this.#speechMs = options.speechMs ?? BARGE_IN_SPEECH_MS;
    this.#words = options.words ?? 1;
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
    this.#sinceShortMs = this.#voicedMs >= COMMAND_SPEECH_MS ? 0 : this.#sinceShortMs + chunk.ms;
    this.#sinceSpeechMs = this.#voicedMs >= this.#speechMs ? 0 : this.#sinceSpeechMs + chunk.ms;
    return this.#sinceSpeechMs <= SPEECH_TEXT_MS && words(chunk.text) >= this.#words;
  }

  /** Somebody made a short sound just now, long enough for a command word and not for a sentence. */
  get briefly(): boolean {
    return this.#sinceShortMs <= SPEECH_TEXT_MS;
  }

  /** A new voice starts: nothing heard before it counts. `rule`: how long and how many words from now on. */
  reset(rule?: Pick<BargeInOptions, 'speechMs' | 'words'>): void {
    if (rule) {
      this.#speechMs = rule.speechMs ?? BARGE_IN_SPEECH_MS;
      this.#words = rule.words ?? 1;
    }
    this.#sinceShortMs = Number.POSITIVE_INFINITY;
    this.#sinceSpeechMs = Number.POSITIVE_INFINITY;
    this.#voicedMs = 0;
    this.#gapMs = 0;
  }
}

function words(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

export function bargeInDetector(options?: BargeInOptions): BargeInDetector {
  return new BargeInDetector(options);
}
