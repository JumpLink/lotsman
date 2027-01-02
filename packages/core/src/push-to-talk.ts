/**
 * Push to talk — stage 2 of conversation mode (ADR 0010): hold, speak, release, review.
 *
 * idle → recording → transcribing → done | error | cancelled, and back to idle on the next press.
 * A tap ends in `idle` with nothing said: a tap is not an error.
 *
 * **A hold never ends without a word** (owner report 2026-12-12, ADR 0010 "The microphone
 * button", point 11: "I used push to talk but it does not seem to have arrived"). Every road that leaves a hold with no text names
 * itself through `onMiss`: the microphone delivered nothing, nothing was understood, the press was
 * refused or taken away. And the microphone gets `startTimeoutMs` to open and to hand over its
 * buffer; a capture that hangs ends as an error instead of holding the state for good, which made
 * every later press a no-op.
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
import { _, fmt } from './i18n.ts';
import { downloadAllowed, downloadPercent, type DownloadConsent } from './model-download.ts';
import type { VoicePolicy } from './voice-policy.ts';
import type { VoiceDownloadNotice } from './voice-setup.ts';

export type PushToTalkState =
  | { readonly kind: 'idle' }
  /** The model is being downloaded; `percent` once the download has said how far it is. */
  | { readonly kind: 'installing'; readonly percent?: number }
  /**
   * The microphone is open or opening. `held`: the press has outlasted a tap, so it is shown as a
   * recording; before that the surface looks as it did at rest.
   */
  | { readonly kind: 'recording'; readonly held: boolean }
  | { readonly kind: 'transcribing' }
  | { readonly kind: 'done'; readonly text: string; readonly engine: string }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'cancelled' };

/** The question before a service writes down what is dictated for the first time (ADR 0069), as a dialog says it. */
export function firstServiceNotice(service: string): VoiceDownloadNotice {
  return {
    heading: fmt(_('Dictate with {service}?'), { service }),
    body: fmt(
      _(
        'You chose {service} to hear you. It also writes down what you dictate while you hold the button: it gets the recording when you let go. You can change this in Preferences under “Listening”.',
      ),
      { service },
    ),
    accept: _('Allow'),
    cancel: _('Cancel'),
  };
}

/** The question when neither the service nor this device can write a recording down. */
export function stuckNotice(reason: string): VoiceDownloadNotice {
  return {
    heading: _('Your recording is not written down yet'),
    body: fmt(
      _(
        'The reason: {reason}. This device cannot write it down either, because its speech model is not there. The recording is kept while this question is open.',
      ),
      { reason },
    ),
    accept: _('Try Again'),
    cancel: _('Discard'),
  };
}

/**
 * Why a hold produced no text, for the one sentence the surface says about it.
 *
 * `no-audio`: the microphone was open and delivered (next to) nothing. `no-words`: there was audio
 * and the engine heard no words in it. `busy`: the press came while the previous recording was
 * still being decoded. `unavailable`: the engine was not ready, `reason` is its own sentence.
 * `interrupted`: the surface took the press away in mid-recording.
 */
export type PushToTalkMiss =
  | { readonly kind: 'no-audio' }
  | { readonly kind: 'no-words' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'unavailable'; readonly reason: string }
  /** The model is still being downloaded: nothing was recorded. */
  | { readonly kind: 'installing' }
  | { readonly kind: 'interrupted' };

/** How long the microphone may take to open, and to hand over its buffer at the release. */
export const MICROPHONE_TIMEOUT_MS = 5000;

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
  /** Asked before a model download on a metered connection. Absent: a press is consent enough. */
  readonly downloadConsent?: DownloadConsent;
  /**
   * Asked at the first hold with a service that is to write (`Transcriber.firstUse`); that hold records nothing.
   * Absent: such a hold does nothing.
   */
  readonly agree?: (service: string) => Promise<boolean>;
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
  /** The microphone's bound for opening and for stopping. Default `MICROPHONE_TIMEOUT_MS`. */
  readonly startTimeoutMs?: number;
  /** A hold ended without text and without an error: say why. Never called for a tap. */
  readonly onMiss?: (miss: PushToTalkMiss) => void;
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
  /** Pending: ask about the service once the press has outlasted a tap. */
  #askTimer: unknown = null;
  /** Pending: give the engine back after `keepWarmMs` without use. */
  #unloadTimer: unknown = null;
  /** `prepare` or `transcribe` ran since the last unload, so there is something to give back. */
  #loaded = false;
  /** The recorder of the current press has started: the microphone is live. */
  #capturing = false;
  /** The press under way was refused; said at its release, when it is known to be a hold. */
  #refused: PushToTalkMiss | null = null;
  /** Pending: the microphone has not opened yet. */
  #startTimer: unknown = null;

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
      availability = {
        kind: 'unavailable',
        reason: _('The voice policy allows only engines on this machine.'),
      };
    }
    this.#availability = availability;
    this.#opts.onAvailability?.(availability);
    return availability;
  }

  /** Whether `press` would start a recording now. */
  get ready(): boolean {
    return this.#availability.kind === 'ready' && this.#idleLike();
  }

  /** The service that writes, or would write the next recording; `undefined`: this device. */
  get service(): string | undefined {
    return this.#opts.transcriber.service;
  }

  /** A question is open, about a metered connection or a service; a second press must not open another. */
  #asking = false;

  /** Download the model `availability` asked for, through the port. */
  async install(): Promise<void> {
    const { transcriber } = this.#opts;
    if (this.#availability.kind !== 'needs-model' || !transcriber.install || !this.#idleLike()) return;
    if (this.#asking) return;
    this.#asking = true;
    let allowed: boolean;
    try {
      allowed = await downloadAllowed(this.#availability.bytes, this.#opts.downloadConsent);
    } finally {
      this.#asking = false;
    }
    // The question can stay open for long: what was true before it is checked again.
    if (!allowed || this.#availability.kind !== 'needs-model' || !this.#idleLike()) return;
    const generation = ++this.#generation;
    const abort = (this.#abort = new AbortController());
    this.#set({ kind: 'installing' });
    try {
      await transcriber.install(abort.signal, (fraction) => {
        if (generation !== this.#generation || this.#state.kind !== 'installing') return;
        const percent = downloadPercent(fraction);
        // One state per whole percent: a download reports every chunk.
        if (percent !== this.#state.percent) this.#set({ kind: 'installing', percent });
      });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#set({ kind: 'error', message: describe(error) });
      // What was asked while the download ran may say "unavailable"; with that left standing the
      // button stays greyed out and the next press cannot start the download again.
      await this.refresh();
      return;
    }
    if (generation !== this.#generation) return;
    this.#set({ kind: 'idle' });
    await this.refresh();
  }

  /**
   * A question is open or a model download runs. A press made now starts no recording, so its release
   * is no tap to undo: dropping it would cancel the download the press began.
   */
  get downloading(): boolean {
    return this.#asking || this.#state.kind === 'installing';
  }

  /** The button or key went down. */
  press(): void {
    this.#refused = null;
    if (!this.ready) {
      this.#refused = this.#refusal();
      // An answer from before (the engine's first check failed, a download was running) must not
      // stand for good: ask again, so the next press finds what is true by then.
      if (this.#availability.kind === 'unavailable' && this.#idleLike()) void this.refresh();
      return;
    }
    if (this.#asking) return;
    const first = this.#opts.transcriber.firstUse?.() ?? null;
    if (first) return this.#askFirst(first);
    const generation = ++this.#generation;
    this.#afterSpeech = this.#silence();
    this.#cancelUnload();
    this.#cancelStart();
    this.#capturing = false;
    this.#set({ kind: 'recording', held: false });
    const failed = (error: unknown): void => {
      if (generation !== this.#generation) return;
      this.#generation++;
      this.#cancelStart();
      this.#cancelWarm();
      this.#restAfterUse();
      this.#set({ kind: 'error', message: describe(error) });
    };
    let opening: Promise<void>;
    try {
      opening = this.#opts.recorder.start();
    } catch (error) {
      opening = Promise.reject(error);
    }
    this.#starting = opening.then(() => {
      this.#cancelStartOf(generation);
      if (generation !== this.#generation || this.#state.kind !== 'recording') return;
      this.#capturing = true;
      if (this.#state.held) this.#cue();
    }, failed);
    // A capture that never opens would hold `recording` (and after the release `transcribing`) for
    // good, and every later press would be refused without a word.
    this.#startTimer = this.#timers.set(() => {
      this.#startTimer = null;
      if (generation !== this.#generation) return;
      try {
        this.#opts.recorder.cancel();
      } catch {
        // It did not open; there may be nothing to cancel.
      }
      failed(new Error(_('The microphone did not start.')));
    }, this.#opts.startTimeoutMs ?? MICROPHONE_TIMEOUT_MS);
    this.#warmTimer = this.#timers.set(() => {
      this.#warmTimer = null;
      this.#warm();
      // Still down after a tap's length: from here on it is a recording for the person too.
      if (generation !== this.#generation || this.#state.kind !== 'recording') return;
      this.#set({ kind: 'recording', held: true });
      if (this.#capturing) this.#cue();
    }, this.#opts.warmAfterMs ?? TAP_MAX_MS);
  }

  /** A tap asks nothing: it only switches the mode. */
  #askFirst(first: { readonly service: string; agree(): void }): void {
    this.#cancelAsk();
    this.#askTimer = this.#timers.set(() => {
      this.#askTimer = null;
      if (!this.#opts.agree) return;
      this.#asking = true;
      void this.#opts
        .agree(first.service)
        .then((yes) => {
          if (yes) first.agree();
        })
        .catch(() => undefined)
        .then(() => {
          this.#asking = false;
          return this.refresh();
        });
    }, this.#opts.warmAfterMs ?? TAP_MAX_MS);
  }

  #cancelAsk(): void {
    if (this.#askTimer === null) return;
    this.#timers.clear(this.#askTimer);
    this.#askTimer = null;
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
    this.#cancelAsk();
    const refused = this.#refused;
    this.#refused = null;
    if (this.#state.kind !== 'recording') {
      if (refused) this.#miss(refused);
      return;
    }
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
      const captured = await this.#bounded(this.#opts.recorder.stop());
      if (generation !== this.#generation) return;
      const audio = withoutEcho(captured, this.#afterSpeech ? (this.#opts.echoTailMs ?? ECHO_TAIL_MS) : 0);
      const minSamples = Math.floor(audio.sampleRate * (this.#opts.minSeconds ?? 0.1));
      if (audio.samples.length === 0 || audio.samples.length < minSamples) {
        this.#set({ kind: 'idle' });
        // Released inside the tap window: a slip of the finger, and nothing to say about it. A hold
        // is different: it was shown as a recording, so its empty end is named — the microphone
        // delivered nothing, or all there was of it was the echo that was cut.
        if (!cold) this.#miss({ kind: captured.samples.length < minSamples ? 'no-audio' : 'no-words' });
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
        this.#miss({ kind: 'no-words' });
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
    this.#refused = null;
    this.#cancelAsk();
    const kind = this.#state.kind;
    if (kind !== 'recording' && kind !== 'transcribing' && kind !== 'installing') return;
    this.#generation++;
    this.#cancelStart();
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
   * The surface took the press away (the window lost it, another gesture claimed it). Like `cancel`,
   * but a recording the person was already shown does not vanish without a word.
   */
  interrupt(): void {
    const shown = this.#state.kind === 'recording' && this.#state.held;
    this.cancel();
    if (shown) this.#miss({ kind: 'interrupted' });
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

  /** Why a press now is refused; `null` when nothing is worth saying. */
  #refusal(): PushToTalkMiss | null {
    const kind = this.#state.kind;
    if (kind === 'recording' || kind === 'transcribing') return { kind: 'busy' };
    if (kind === 'installing') return { kind: 'installing' };
    if (this.#availability.kind === 'unavailable')
      return { kind: 'unavailable', reason: this.#availability.reason };
    return null;
  }

  #miss(miss: PushToTalkMiss): void {
    try {
      this.#opts.onMiss?.(miss);
    } catch {
      // A hint that fails must not break the state machine.
    }
  }

  #cancelStart(): void {
    if (this.#startTimer === null) return;
    this.#timers.clear(this.#startTimer);
    this.#startTimer = null;
  }

  /** The microphone of press `generation` opened: its bound is met, unless a newer press owns the timer. */
  #cancelStartOf(generation: number): void {
    if (generation === this.#generation) this.#cancelStart();
  }

  /** `stop` with the microphone's bound: a capture that never ends its stream is an error, not a wait. */
  #bounded(stopping: Promise<PcmAudio>): Promise<PcmAudio> {
    return new Promise<PcmAudio>((resolve, reject) => {
      const timer = this.#timers.set(
        () => reject(new Error(_('The microphone did not answer.'))),
        this.#opts.startTimeoutMs ?? MICROPHONE_TIMEOUT_MS,
      );
      stopping.then(
        (audio) => {
          this.#timers.clear(timer);
          resolve(audio);
        },
        (error: unknown) => {
          this.#timers.clear(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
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
