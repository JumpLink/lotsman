/**
 * Push to talk — stage 2 of conversation mode (ADR 0010): hold, speak, release, review.
 *
 * idle → recording → transcribing → done | error | cancelled, and back to idle on the next press.
 * Empty audio and empty text end in `idle` with nothing said: a tap is not an error.
 *
 * **It never sends.** The result goes to `onText`; what becomes of it is the host's decision
 * (`spoken-messages.ts`: queued behind a grace period, or into the entry for review). The recorder and the transcriber are ports (`transcribe.ts`), so everything here
 * runs against fakes and makes no sound.
 *
 * **The `voice` policy is checked before the microphone opens**, not after: with `local-only` a cloud
 * engine is refused up front, so speech is never captured for an engine that may not hear it.
 *
 * **The recording never waits for the engine.** The microphone opens in the press itself; the model
 * (seconds to load on a phone, and over a gigabyte) loads beside it through `Transcriber.prepare`,
 * and a release before it is ready stays `transcribing` until the whole recording is decoded. The
 * load starts only once the press has outlasted a tap (`warmAfterMs`), so a tap that merely switches
 * the mode loads nothing, and the engine is given back `keepWarmMs` after its last use: a second
 * dictation soon after is instant, an idle app holds no model.
 *
 * **A press looks like a recording only once it is a hold.** The state is `recording` from the press
 * (the microphone is opening), but `held` turns true at the same `warmAfterMs`, and the views draw
 * the recording, its clock and the haptic cue from `held` alone. A tap therefore shows nothing in
 * between; its fraction of a second of audio is dropped by `cancel` (owner report 2026-12-10).
 *
 * **A press silences Lotsman first.** The person wants to talk; a recording that runs over Lotsman's
 * own voice would put that voice into the entry. `silenceSpeech` stops it before the microphone opens,
 * and when it was speaking, the first `ECHO_TAIL_MS` of the recording (the room's echo) are cut.
 */

import {
  dictationOffered,
  formatBytes,
  termsToPhrases,
  type PcmAudio,
  type RecognitionAvailability,
  type Recorder,
  type Transcriber,
} from './transcribe.ts';
import { ECHO_TAIL_MS, TAP_MAX_MS } from './hands-free.ts';
import type { VoicePolicy } from './voice-policy.ts';

export type PushToTalkState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'installing' }
  /**
   * The microphone is open or opening. `held`: the press has outlasted a tap, so it is shown as a
   * recording; before that the surface looks as it did at rest.
   */
  | { readonly kind: 'recording'; readonly held: boolean }
  | { readonly kind: 'transcribing' }
  | { readonly kind: 'done'; readonly text: string; readonly engine: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'cancelled' };

/** How long after its last use the engine stays loaded. Parakeet holds 1.2 GB on the OnePlus 6T. */
export const KEEP_WARM_MS = 60_000;

/** `setTimeout` and `clearTimeout`, injected so a test owns the clock. */
export interface PushToTalkTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface PushToTalkOptions {
  readonly recorder: Recorder;
  readonly transcriber: Transcriber;
  readonly voice: VoicePolicy | null;
  /** The person's term list, read at each recording so an edit applies at once. */
  readonly terms?: () => readonly string[];
  readonly lang?: string;
  /** Shorter than this is a tap, not speech. Default 100 ms. */
  readonly minSeconds?: number;
  readonly onState?: (state: PushToTalkState) => void;
  readonly onAvailability?: (availability: RecognitionAvailability) => void;
  /**
   * Stop Lotsman's voice before the microphone opens; true when it was audible. Absent: nothing is
   * spoken here. A true answer cuts the first `echoTailMs` of the recording.
   */
  readonly silenceSpeech?: () => boolean;
  /** Audio cut from the start after a silenced voice, in ms. Default `ECHO_TAIL_MS`. */
  readonly echoTailMs?: number;
  /**
   * The microphone is live **and the press is a hold**: the moment for a haptic tick. Not the
   * press: a capture takes a few hundred ms to start (0.3 to 0.7 s on the OnePlus 6T) and a tick at
   * the press invites the first syllable into that gap. Not before `warmAfterMs` either: a tap
   * never ticks, however fast the microphone opened. What it throws is dropped.
   */
  readonly onCapturing?: () => void;
  /**
   * A press shorter than this is not yet a hold: it loads no engine, is not shown as a recording
   * and gives no cue. Default `TAP_MAX_MS`: a tap only switches the mode.
   */
  readonly warmAfterMs?: number;
  /** The engine is unloaded this long after its last use. Default `KEEP_WARM_MS`; `0` unloads at once. */
  readonly keepWarmMs?: number;
  readonly timers?: PushToTalkTimers;
  /** The transcript, non-empty, to be inserted for review. */
  readonly onText: (text: string) => void;
}

export class PushToTalk {
  readonly #opts: PushToTalkOptions;
  #state: PushToTalkState = { kind: 'idle' };
  #availability: RecognitionAvailability = { kind: 'unavailable', reason: 'not checked yet' };
  /** Bumped by every press and cancel, so a late answer from an older recording is dropped. */
  #generation = 0;
  #starting: Promise<void> = Promise.resolve();
  #abort: AbortController | null = null;
  /** The recording began over Lotsman's voice, so its start is echo. */
  #afterSpeech = false;
  readonly #timers: PushToTalkTimers;
  /** Pending: load the engine once the press has outlasted a tap. */
  #warmTimer: unknown = null;
  /** Pending: give the engine back after `keepWarmMs` without use. */
  #unloadTimer: unknown = null;
  /** `prepare` or `transcribe` ran since the last unload, so there is something to give back. */
  #loaded = false;
  /** The recorder of the current press has started: the microphone is live. */
  #capturing = false;

  constructor(opts: PushToTalkOptions) {
    this.#opts = opts;
    this.#timers = opts.timers ?? {
      set: (run, ms) => setTimeout(run, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
  }

  get state(): PushToTalkState {
    return this.#state;
  }

  get availability(): RecognitionAvailability {
    return this.#availability;
  }

  /** Ask the engine what it can do now. Call at start and after an install. */
  async refresh(): Promise<RecognitionAvailability> {
    let availability: RecognitionAvailability;
    try {
      availability = await this.#opts.transcriber.availability();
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
    this.#opts.onAvailability?.(availability);
    return availability;
  }

  /** Whether `press` would start a recording now. */
  get ready(): boolean {
    return this.#availability.kind === 'ready' && this.#idleLike();
  }

  /** Download the model `availability` asked for, through the port. */
  async install(): Promise<void> {
    const { transcriber } = this.#opts;
    if (this.#availability.kind !== 'needs-model' || !transcriber.install || !this.#idleLike()) return;
    const generation = ++this.#generation;
    const abort = (this.#abort = new AbortController());
    this.#set({ kind: 'installing' });
    try {
      await transcriber.install(abort.signal);
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#set({ kind: 'error', message: describe(error) });
      return;
    }
    if (generation !== this.#generation) return;
    this.#set({ kind: 'idle' });
    await this.refresh();
  }

  /** The button or key went down. */
  press(): void {
    if (!this.ready) return;
    const generation = ++this.#generation;
    this.#afterSpeech = this.#silence();
    this.#cancelUnload();
    this.#capturing = false;
    this.#set({ kind: 'recording', held: false });
    this.#starting = this.#opts.recorder.start().then(
      () => {
        if (generation !== this.#generation || this.#state.kind !== 'recording') return;
        this.#capturing = true;
        if (this.#state.held) this.#cue();
      },
      (error: unknown) => {
        if (generation !== this.#generation) return;
        this.#generation++;
        this.#cancelWarm();
        this.#restAfterUse();
        this.#set({ kind: 'error', message: describe(error) });
      },
    );
    this.#warmTimer = this.#timers.set(() => {
      this.#warmTimer = null;
      this.#warm();
      // Still down after a tap's length: from here on it is a recording for the person too.
      if (generation !== this.#generation || this.#state.kind !== 'recording') return;
      this.#set({ kind: 'recording', held: true });
      if (this.#capturing) this.#cue();
    }, this.#opts.warmAfterMs ?? TAP_MAX_MS);
  }

  /** "Speak now": only ever given with the microphone live and the press a hold. */
  #cue(): void {
    try {
      this.#opts.onCapturing?.();
    } catch {
      // A cue that fails must not cost the person their recording.
    }
  }

  /** The button or key came up: stop capturing and transcribe. */
  async release(): Promise<void> {
    if (this.#state.kind !== 'recording') return;
    const generation = this.#generation;
    this.#set({ kind: 'transcribing' });
    // A release inside the tap window is still a recording to decode, so the load the timer would
    // have started is started here — but only once the recording is known to be worth decoding: a
    // slip of the finger must not load a 1.2 GB model and keep it for a minute.
    const cold = this.#warmTimer !== null;
    this.#cancelWarm();
    await this.#starting;
    if (generation !== this.#generation) return;

    const abort = (this.#abort = new AbortController());
    try {
      const audio = withoutEcho(
        await this.#opts.recorder.stop(),
        this.#afterSpeech ? (this.#opts.echoTailMs ?? ECHO_TAIL_MS) : 0,
      );
      if (generation !== this.#generation) return;
      const minSamples = Math.floor(audio.sampleRate * (this.#opts.minSeconds ?? 0.1));
      if (audio.samples.length === 0 || audio.samples.length < minSamples) {
        this.#set({ kind: 'idle' });
        return;
      }
      if (cold) this.#warm();
      this.#loaded = true;
      const phrases = termsToPhrases(this.#opts.terms?.() ?? []);
      const result = await this.#opts.transcriber.transcribe(audio, {
        ...(this.#opts.lang ? { lang: this.#opts.lang } : {}),
        ...(phrases.length > 0 ? { phrases } : {}),
        signal: abort.signal,
      });
      if (generation !== this.#generation) return;
      const text = result.text.trim();
      if (text === '') {
        this.#set({ kind: 'idle' });
        return;
      }
      this.#set({ kind: 'done', text, engine: result.engine });
      this.#opts.onText(text);
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#set({ kind: 'error', message: describe(error) });
    } finally {
      // Whatever the outcome, and only for the press that is still the current one: a newer press
      // has cancelled the unload and owns the engine now.
      if (generation === this.#generation) this.#restAfterUse();
    }
  }

  /** Esc. Drops the recording or the pending transcription; nothing is inserted. */
  cancel(): void {
    const kind = this.#state.kind;
    if (kind !== 'recording' && kind !== 'transcribing' && kind !== 'installing') return;
    this.#generation++;
    this.#abort?.abort();
    this.#abort = null;
    try {
      this.#opts.recorder.cancel();
    } catch {
      // Cancelling must never throw into a key handler.
    }
    this.#cancelWarm();
    this.#restAfterUse();
    this.#set(kind === 'installing' ? { kind: 'idle' } : { kind: 'cancelled' });
  }

  /**
   * Give the engine back now: another mode takes the microphone and its own model, or the surface
   * goes away. A recording under way is not touched; its transcription loads the engine again.
   */
  unload(): void {
    this.#cancelWarm();
    this.#cancelUnload();
    this.#unloadNow();
  }

  #warm(): void {
    const prepare = this.#opts.transcriber.prepare;
    if (!prepare) return;
    this.#loaded = true;
    // A failed load is reported by the transcription that needs it, not here.
    void prepare.call(this.#opts.transcriber).catch(() => {});
  }

  #cancelWarm(): void {
    if (this.#warmTimer === null) return;
    this.#timers.clear(this.#warmTimer);
    this.#warmTimer = null;
  }

  #cancelUnload(): void {
    if (this.#unloadTimer === null) return;
    this.#timers.clear(this.#unloadTimer);
    this.#unloadTimer = null;
  }

  /** The engine was used, or its load was started for nothing: unload it after `keepWarmMs` of rest. */
  #restAfterUse(): void {
    this.#cancelUnload();
    if (!this.#loaded) return;
    const ms = this.#opts.keepWarmMs ?? KEEP_WARM_MS;
    if (ms <= 0) {
      this.#unloadNow();
      return;
    }
    this.#unloadTimer = this.#timers.set(() => {
      this.#unloadTimer = null;
      this.#unloadNow();
    }, ms);
  }

  #unloadNow(): void {
    if (!this.#loaded) return;
    this.#loaded = false;
    try {
      this.#opts.transcriber.unload?.();
    } catch {
      // Unloading runs from a timer; there is nobody to tell.
    }
  }

  #silence(): boolean {
    try {
      return this.#opts.silenceSpeech?.() === true;
    } catch {
      // A failing voice must not cost the person their recording.
      return false;
    }
  }

  #idleLike(): boolean {
    const kind = this.#state.kind;
    return kind === 'idle' || kind === 'done' || kind === 'error' || kind === 'cancelled';
  }

  #set(state: PushToTalkState): void {
    this.#state = state;
    this.#opts.onState?.(state);
  }
}

export function pushToTalk(opts: PushToTalkOptions): PushToTalk {
  return new PushToTalk(opts);
}

/** `needs <model>, <size>` as data, so the widget translates the sentence and not the pieces. */
export function modelNeedParts(
  availability: RecognitionAvailability,
): { model: string; size: string | null } | null {
  return availability.kind === 'needs-model'
    ? { model: availability.model, size: formatBytes(availability.bytes) }
    : null;
}

export { dictationOffered };

/** The audio without its first `ms`: the echo of a voice that was just silenced. */
function withoutEcho(audio: PcmAudio, ms: number): PcmAudio {
  const cut = Math.min(audio.samples.length, Math.floor((audio.sampleRate * Math.max(0, ms)) / 1000));
  return cut === 0 ? audio : { ...audio, samples: audio.samples.subarray(cut) };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
