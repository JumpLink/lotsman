/**
 * Hands-free conversation — stage 3 of conversation mode (ADR 0010): tap once, speak, the end of the
 * turn is detected, the text is sent, and when the answer is finished Lotsman listens again.
 *
 * idle → listening → sending → waiting → (quiet) → listening … → idle
 *
 * **The microphone is open only in `listening`.** Every other state, and every way out of
 * `listening` (a turn, silence, a tap, an error, Esc), closes the source before it does anything
 * else. Nothing here keeps a PCM source open while idle: a phone with no audio DSP must be able to
 * deep-sleep, so there is no wake word and listening starts only from an explicit press.
 *
 * **The turn ends in the recogniser.** A streaming engine reports an endpoint after trailing
 * silence; that is the voice-activity decision (ADR 0010 stage 3). Silence is counted in audio
 * time, not with a timer, so the whole loop runs against fakes with no clock and makes no sound.
 *
 * **Read-aloud plugs in through `whenQuiet`.** Before the microphone reopens, the host's promise
 * resolves when nothing is being spoken (half duplex, ADR 0010 point 1). Absent, it is immediate.
 *
 * **It sends.** Unlike push to talk, the text goes to `onSend` at once; the person's tap is the
 * consent. Esc and a second tap leave the mode and drop whatever has not been sent.
 *
 * **It acknowledges.** `acknowledge` fires once per turn, right as `sending` starts and before
 * `onSend` — a slow agent must not sound dead while it thinks (ADR 0010 point 2).
 */

import { _ } from './i18n.ts';
import type { RecognitionAvailability } from './transcribe.ts';
import type { VoicePolicy } from './voice-policy.ts';

/** A press shorter than this is a tap (conversation); a longer one is a hold (dictation). */
export const TAP_MAX_MS = 350;
/** Silence after which the mode is left and the microphone closed, unless the host says otherwise. */
export const DEFAULT_SILENCE_SECONDS = 10;

export function isTap(pressedMs: number): boolean {
  return pressedMs < TAP_MAX_MS;
}

/** The microphone as a stream of mono F32 chunks at 16 kHz; `read` is `null` once stopped. */
export interface PcmSource {
  start(): void;
  read(): Promise<Float32Array | null>;
  /** Idempotent. */
  stop(): void;
}

/** A streaming recogniser, shaped like gjsify's `RecognizerEngine` so the adapter is one object. */
export interface StreamingRecognizer {
  accept(samples: Float32Array): { readonly text: string; readonly endpoint: boolean };
  /** The text still pending when the audio ended. */
  finish(): { readonly text: string };
  close(): void;
}

/** What a host gives for hands-free: ports only, nothing here opens a device by itself. */
export interface ConversationEngine {
  availability(): Promise<RecognitionAvailability>;
  install?(signal?: AbortSignal): Promise<void>;
  /** Throws when no microphone opens. */
  openSource(): PcmSource;
  /** A fresh recogniser per listening, closed with the source. */
  openRecognizer(): StreamingRecognizer;
  readonly sampleRate: number;
  readonly engine: string;
}

export type HandsFreeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'installing' }
  | { readonly kind: 'listening'; readonly partial: string }
  | { readonly kind: 'sending'; readonly text: string }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'ended'; readonly reason: HandsFreeEnd }
  | { readonly kind: 'error'; readonly message: string };

export type HandsFreeEnd = 'tap' | 'silence' | 'cancelled' | 'answer-stopped';

export interface HandsFreeOptions {
  readonly engine: ConversationEngine;
  readonly voice: VoicePolicy | null;
  /** The text of a finished turn; the host sends it as a prompt. */
  readonly onSend: (text: string) => void;
  readonly onState?: (state: HandsFreeState) => void;
  /** Resolves when Lotsman is not speaking. The read-aloud seam; absent means always quiet. */
  readonly whenQuiet?: () => Promise<void>;
  /**
   * The turn is sent: a slow agent must not sound dead (ADR 0010 point 2). Called once per turn with
   * a short local phrase, before `onSend` — speaking it is the host's affair (read-aloud's queue, so
   * it says it rather than the first streamed sentence). Absent: no acknowledgement is said.
   */
  readonly acknowledge?: (text: string) => void;
  readonly silenceSeconds?: number;
}

export class HandsFree {
  readonly #opts: HandsFreeOptions;
  #state: HandsFreeState = { kind: 'idle' };
  #availability: RecognitionAvailability = { kind: 'unavailable', reason: 'not checked yet' };
  /** Bumped by every start, stop and cancel, so a late answer from an older listening is dropped. */
  #generation = 0;
  #source: PcmSource | null = null;
  #recognizer: StreamingRecognizer | null = null;
  #abort: AbortController | null = null;

  constructor(opts: HandsFreeOptions) {
    this.#opts = opts;
  }

  get state(): HandsFreeState {
    return this.#state;
  }

  get availability(): RecognitionAvailability {
    return this.#availability;
  }

  /** The mode is on: anything but idle, ended or error. */
  get active(): boolean {
    const kind = this.#state.kind;
    return kind === 'installing' || kind === 'listening' || kind === 'sending' || kind === 'waiting';
  }

  /** Whether the microphone is open right now. The one thing tests ask after every step. */
  get microphoneOpen(): boolean {
    return this.#source !== null;
  }

  async refresh(): Promise<RecognitionAvailability> {
    let availability: RecognitionAvailability;
    try {
      availability = await this.#opts.engine.availability();
    } catch (error) {
      availability = { kind: 'unavailable', reason: describe(error) };
    }
    if (
      availability.kind === 'ready' &&
      !availability.local &&
      this.#opts.voice !== 'any' &&
      this.#opts.voice !== null
    ) {
      availability = { kind: 'unavailable', reason: 'The voice policy allows only engines on this machine.' };
    }
    this.#availability = availability;
    return availability;
  }

  /** The one entry point: the mic tap, a shortcut and a hardware key all come here (`app.listen`). */
  toggle(): void {
    if (this.active) this.stop('tap');
    else void this.start();
  }

  /** Enter the mode. Installs the model first when the engine needs one (the person's tap is the consent). */
  async start(): Promise<void> {
    if (this.active) return;
    const generation = ++this.#generation;
    if (this.#availability.kind !== 'ready') await this.refresh();
    if (generation !== this.#generation) return;
    if (this.#availability.kind === 'needs-model' && this.#opts.engine.install) {
      const abort = (this.#abort = new AbortController());
      this.#set({ kind: 'installing' });
      try {
        await this.#opts.engine.install(abort.signal);
        await this.refresh();
      } catch (error) {
        if (generation === this.#generation) this.#fail(error);
        return;
      }
      if (generation !== this.#generation) return;
    }
    if (this.#availability.kind !== 'ready') {
      this.#set({
        kind: 'error',
        message: this.#availability.kind === 'unavailable' ? this.#availability.reason : 'No speech model.',
      });
      return;
    }
    await this.#listen(generation);
  }

  /** Leave the mode and close the microphone. Safe in any state. */
  stop(reason: HandsFreeEnd = 'cancelled'): void {
    const wasActive = this.active;
    this.#generation++;
    this.#abort?.abort();
    this.#abort = null;
    this.#closeMicrophone();
    if (wasActive) this.#set({ kind: 'ended', reason });
  }

  /** The agent's answer is finished: listen again once nothing is being spoken. */
  async answerFinished(): Promise<void> {
    if (this.#state.kind !== 'waiting') return;
    const generation = this.#generation;
    try {
      await this.#opts.whenQuiet?.();
    } catch {
      // A speech engine that fails must not strand the mode with a closed microphone.
    }
    if (generation !== this.#generation || this.#state.kind !== 'waiting') return;
    await this.#listen(generation);
  }

  /** The turn ended without an answer worth listening after (stopped, agent gone). */
  answerStopped(): void {
    if (this.#state.kind === 'waiting' || this.#state.kind === 'sending') this.stop('answer-stopped');
  }

  async #listen(generation: number): Promise<void> {
    const { engine } = this.#opts;
    const silenceLimit = this.#opts.silenceSeconds ?? DEFAULT_SILENCE_SECONDS;
    let source: PcmSource;
    let recognizer: StreamingRecognizer;
    try {
      source = engine.openSource();
      try {
        recognizer = engine.openRecognizer();
      } catch (error) {
        source.stop();
        throw error;
      }
      source.start();
    } catch (error) {
      if (generation === this.#generation) this.#fail(error);
      return;
    }
    this.#source = source;
    this.#recognizer = recognizer;
    this.#set({ kind: 'listening', partial: '' });

    let heardSeconds = 0;
    let partial = '';
    let text = '';
    try {
      while (generation === this.#generation) {
        const chunk = await source.read();
        if (generation !== this.#generation) return;
        if (chunk === null) {
          text = recognizer.finish().text.trim();
          break;
        }
        const seconds = chunk.length / engine.sampleRate;
        heardSeconds += seconds;
        const frame = recognizer.accept(chunk);
        const current = frame.text.trim();
        if (current !== '') {
          if (current !== partial) {
            partial = current;
            this.#set({ kind: 'listening', partial });
          }
        }
        if (frame.endpoint && current !== '') {
          text = current;
          break;
        }
        if (current === '' && partial === '' && heardSeconds >= silenceLimit) {
          this.stop('silence');
          return;
        }
      }
    } catch (error) {
      if (generation === this.#generation) this.#fail(error);
      return;
    }
    if (generation !== this.#generation) return;
    // Closed before anything else happens with the text: sending and answering never hear the mic.
    this.#closeMicrophone();
    if (text === '') {
      this.stop('silence');
      return;
    }
    this.#set({ kind: 'sending', text });
    this.#opts.acknowledge?.(_('Mmh…'));
    this.#opts.onSend(text);
    if (generation === this.#generation && this.#state.kind === 'sending') this.#set({ kind: 'waiting' });
  }

  #closeMicrophone(): void {
    const source = this.#source;
    const recognizer = this.#recognizer;
    this.#source = null;
    this.#recognizer = null;
    try {
      source?.stop();
    } catch {
      // Closing must never throw into a key or gesture handler.
    }
    try {
      recognizer?.close();
    } catch {
      // Same.
    }
  }

  #fail(error: unknown): void {
    this.#generation++;
    this.#closeMicrophone();
    this.#set({ kind: 'error', message: describe(error) });
  }

  #set(state: HandsFreeState): void {
    this.#state = state;
    this.#opts.onState?.(state);
  }
}

export function handsFree(opts: HandsFreeOptions): HandsFree {
  return new HandsFree(opts);
}

/** Whether a surface may offer hands-free: an engine, and a policy that is not `off`. */
export function handsFreeOffered(
  engine: ConversationEngine | null | undefined,
  voice: VoicePolicy | null,
): engine is ConversationEngine {
  return engine != null && voice !== 'off';
}

/**
 * `app.listen` as a late-bound switch, the way `HoldGesture` binds the power key: the action can
 * arrive (D-Bus activation) before the window has a chat to toggle, and a toggle that arrives early
 * is replayed once, on attach. One entry point for the mic tap, a shortcut and a later hardware key.
 */
export class ListenSwitch {
  #target: (() => void) | null = null;
  #pending = false;

  attach(toggle: () => void): void {
    this.#target = toggle;
    if (this.#pending) {
      this.#pending = false;
      toggle();
    }
  }

  toggle(): void {
    if (this.#target) this.#target();
    else this.#pending = true;
  }
}

export function listenSwitch(): ListenSwitch {
  return new ListenSwitch();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
