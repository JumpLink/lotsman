/**
 * What the recogniser gets to hear while Lotsman speaks (full duplex, ADR 0061 point 3).
 *
 * An echo canceller leaves a quiet copy of the voice in the microphone. The recogniser writes it down
 * and mixes it with what the person says over it: measured with a copy 26 dB down, a short "Stopp." came
 * out as "angestaubt". So it hears only what is loud enough to be a person, with a little before and
 * after, and silence in between.
 *
 * And it hears silence **early**: the streaming model writes in steps of about 1.3 s, so a word that is
 * over would show up to a step later. Once the person is quiet, that step is filled up at once.
 *
 * A copy louder than the level passes; behind this stands the comparison of the words
 * (`isEchoWhileSpeaking`). Pure: audio in, audio out, time counted in samples.
 */

import { BARGE_IN_LEVEL, COMMAND_SPEECH_MS } from './barge-in.ts';

/** Kept back, so that the soft start of a word is let through with its loud part. */
export const GATE_LEAD_MS = 200;
/** Let through after the last loud chunk: the soft end of a word. */
export const GATE_TAIL_MS = 300;
/** Quiet after which the model is made to write down what it has. */
export const GATE_QUIET_MS = 300;
/** The silence that does it: one step of the model and what it looks ahead. */
const STEP_MS = 1500;

export class ResidueGate {
  readonly #rate: number;
  readonly #level: number;
  #back: Array<{ readonly chunk: Float32Array; readonly loud: boolean }> = [];
  #backSamples = 0;
  /** Samples still let through after the last loud chunk that went out. */
  #tail = 0;
  /** Of the sound under way: its loud samples, and the quiet ones since. */
  #loud = 0;
  #quiet = 0;

  constructor(options: { readonly sampleRate: number; readonly level?: number }) {
    this.#rate = options.sampleRate;
    this.#level = options.level ?? BARGE_IN_LEVEL;
  }

  #samples(ms: number): number {
    return Math.round((ms / 1000) * this.#rate);
  }

  /**
   * One chunk from the microphone; what the recogniser is to hear now, in order. `fill`: it writes in steps, so
   * one is filled up with silence once the person is quiet.
   */
  push(chunk: Float32Array, level: number, fill = true): Float32Array[] {
    const loud = level >= this.#level;
    this.#back.push({ chunk, loud });
    this.#backSamples += chunk.length;
    if (loud) {
      this.#loud += chunk.length;
      this.#quiet = 0;
    } else this.#quiet += chunk.length;
    const out: Float32Array[] = [];
    while (this.#backSamples > this.#samples(GATE_LEAD_MS)) out.push(this.#next());
    if (this.#quiet < this.#samples(GATE_QUIET_MS) || this.#loud === 0) return out;
    // A click is no word: nothing to hurry for.
    const word = this.#loud >= this.#samples(COMMAND_SPEECH_MS);
    this.#loud = 0;
    if (!word || !fill) return out;
    while (this.#back.length > 0) out.push(this.#next());
    out.push(new Float32Array(this.#samples(STEP_MS)));
    return out;
  }

  /** The person is talking: what was kept back, as it is. From here on the recogniser hears everything. */
  open(): Float32Array[] {
    const rest = this.#back.map((one) => one.chunk);
    this.reset();
    return rest;
  }

  /** A new voice starts. */
  reset(): void {
    this.#back = [];
    this.#backSamples = 0;
    this.#tail = 0;
    this.#loud = 0;
    this.#quiet = 0;
  }

  #next(): Float32Array {
    const { chunk, loud } = this.#back.shift()!;
    this.#backSamples -= chunk.length;
    const pass = loud || this.#tail > 0 || this.#back.some((later) => later.loud);
    this.#tail = loud ? this.#samples(GATE_TAIL_MS) : Math.max(0, this.#tail - chunk.length);
    return pass ? chunk : new Float32Array(chunk.length);
  }
}
