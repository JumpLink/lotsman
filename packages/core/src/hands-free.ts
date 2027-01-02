/**
 * Hands-free conversation — stage 3 of conversation mode (ADR 0010): tap once and talk. Each
 * finished utterance is handed to the host's send queue; the microphone stays open while the agent
 * works, and closes only while Lotsman speaks.
 *
 * idle → listening ⇄ speaking … → ended
 *
 * **The microphone is open only in `listening`** (and in `starting`, while the model loads or a
 * capture that delivered nothing is opened again). Every other state, and every way out of
 * `listening` (silence, a tap, an error, Esc), closes the source before it does anything else.
 * Nothing keeps a PCM source open while idle: a phone with no audio DSP must be able to deep-sleep,
 * so there is no wake word and listening starts only from an explicit press.
 *
 * **The utterance ends in the recogniser, the turn ends here.** A streaming engine reports an
 * endpoint after trailing silence; that is the voice-activity decision (ADR 0010 stage 3). What it
 * heard is then *held*: a closed answer goes out at once, a sentence that could stand alone waits a
 * short grace, a fragment that ends on a word no sentence ends on a long one (`turn-end.ts`). Speech
 * during the grace is the same message going on: it is joined to what is held, and the wait starts
 * over at its end. Everything is counted in audio time, not with a timer, so the whole loop runs
 * against fakes with no clock and makes no sound.
 *
 * **Half duplex only while speaking.** The host calls `speechStarted()`; the microphone closes, and
 * reopens once `whenQuiet` resolves (or at once on `interruptSpeech()`). Lotsman's own voice must never
 * come back as the person's turn (the 6T echo): `speaking` is asked for every chunk, so a voice that
 * started without a `speechStarted()` — or during the seconds a recogniser takes to load — still
 * closes the microphone and drops the half-heard text; and the first `echoTailMs` of audio after a
 * voice ends are not heard at all, because the room still rings with it.
 *
 * **"While Lotsman speaks" is asked of the moment a chunk was recorded, not the moment it is
 * decoded.** The loop runs behind the microphone whenever the phone is busy (a recogniser that loads
 * while the capture already runs, a decode next to the synthesis of the next sentence), and audio of
 * the voice then reaches the recogniser after the voice has ended: asked "is it speaking now?", the
 * answer was no, and the end of every answer came back as the person's message (owner report
 * 2026-12-12). So every chunk carries its capture time (`#listen`), and one recorded before the voice
 * was last known to sound is the voice. Behind that stands a comparison of the words (`echo-net.ts`).
 *
 * **Full duplex with echo cancellation (barge-in).** When the engine offers `echoCancel` and it opens,
 * the microphone hears an echo-cancelled signal and stays open while Lotsman speaks. What it hears
 * then is never a turn: it only feeds the barge-in rule (`barge-in.ts`). Once the person is talking,
 * `interruptVoice` silences Lotsman and their words become the turn; a voice that ends with nobody
 * talking over it drops what the recogniser made of its residue. Without echo cancellation, or when
 * it fails to open, the half duplex above stands.
 *
 * **The silence timeout counts only while nothing is busy** (`busy`: a turn runs or messages wait).
 *
 * **It acknowledges.** `acknowledge` fires once per finished turn, at the endpoint and before
 * `onSend` — a slow agent must not sound dead while it thinks (ADR 0010 point 2). It never fires for
 * a turn that ends empty, was cancelled, or is dropped by `stop()`.
 *
 * **One recogniser for the whole conversation.** Half duplex closes the microphone for every answer,
 * not the model: loading it again cost about 2 s after each answer, 6 s on a phone (ADR 0061). It is
 * emptied and kept, and freed when the conversation ends, however it ends.
 *
 * **"Stopp" and "Warte" are commands** (`voice-commands.ts`, ADR 0061 point 3), with `onCommand` only.
 * Over the voice they silence it, without the 300 ms of sound a sentence needs, and nothing is sent.
 * Later they reach the host once it is quiet for `COMMAND_QUIET_MS`, before the long pause of a
 * sentence. A command word that Lotsman said itself is its echo, not a command, while and shortly after
 * it speaks. Half duplex hears nothing during the voice, so there only a tap stops it.
 */

import { BARGE_IN_LEVEL, BargeInDetector, SPEECH_TEXT_MS, type BargeInOptions } from './barge-in.ts';
import { ECHO_NET_MS, isEcho, isEchoWhileSpeaking, withoutEchoPrefix } from './echo-net.ts';
import { _ } from './i18n.ts';
import { downloadAllowed, downloadPercent, type DownloadConsent } from './model-download.ts';
import { ResidueGate } from './residue-gate.ts';
import type { RecognitionAvailability } from './transcribe.ts';
import {
  DEFAULT_PATIENCE,
  graceMs,
  joinFragments,
  MIN_END_OF_TURN_MS,
  patienceTimes,
  turnEnd,
  type Patience,
  type TurnLanguage,
} from './turn-end.ts';
import {
  commandOverVoice,
  commandSoundMs,
  commandWasSpoken,
  voiceCommand,
  type VoiceCommand,
} from './voice-commands.ts';
import type { VoicePolicy } from './voice-policy.ts';

/** Audio after Lotsman stopped speaking that is not listened to: the room's echo of its own voice. */
export const ECHO_TAIL_MS = 300;
/** Audio kept while the model still loads, in seconds; a load is about 6 s on the OnePlus 6T. */
export const EARLY_AUDIO_SECONDS = 30;
/**
 * Audio kept from before the streaming model's first word, for the second hearing: the model's text
 * trails the voice, so the utterance began before its first partial did.
 */
export const UTTERANCE_LEAD_SECONDS = 2;
/** The longest utterance heard a second time; a longer one keeps the streaming text. */
export const UTTERANCE_MAX_SECONDS = 120;
/**
 * A press shorter than this is a tap (it switches between push to talk and the conversation); a
 * longer one is a hold (dictation). Also the moment a press starts to *look* like a recording: until
 * then nothing on screen changes, so a tap shows only what it switched. 250 ms, as messengers do: a
 * finger's tap on glass lasts 50 to 150 ms, and at 350 ms the recording look came a beat late.
 */
export const TAP_MAX_MS = 250;
/** Silence after which the mode is left and the microphone closed, unless the host says otherwise. */
export const DEFAULT_SILENCE_SECONDS = 30;
/**
 * How long an open microphone may deliver nothing before it counts as deaf. A capture hands over a
 * chunk every few tens of milliseconds, silence included, so a gap this long is a broken capture and
 * never a quiet room: the mode stops saying "Listening", opens the microphone once more, and fails
 * with a reason when that one is deaf too.
 */
export const DEAF_MS = 1500;
/**
 * What a read gets on top of `DEAF_MS` before the capture counts as deaf. A main loop that stood
 * still (a long answer drawn, a throttled phone) makes the watchdog and the read's own wake-up due
 * at once, the watchdog first: the read gets this long to hand over what was waiting for it, and one turn of the
 * loop more. If the loop stood still during that time too, both are due in the same turn again.
 */
const DEAF_GRACE_MS = 50;
/** Audio a reopened microphone must deliver before a later gap earns another reopen, in seconds. */
const HEARING_AGAIN_SECONDS = 1;
/** A read that took at least this long was waited for: the loop is level with the microphone. */
const CAUGHT_UP_MS = 5;
/** `#listen`'s read came back with no chunk in `DEAF_MS`. */
const DEAF = Symbol('deaf');
/** The last stretch before a silence end, in which the view warns (and speech or a tap cancels it). */
export const ENDING_WARNING_SECONDS = 5;
/**
 * Trailing silence at which the recogniser reports an endpoint under the default patience. No longer
 * the end of the turn: what follows the endpoint is the grace of `turn-end.ts`, in which speech
 * merges. (1200 ms, then a flat 1800 ms from 2026-12-09, each of which still cut a thinking person
 * off: ADR 0010, "Silence, the warning and the end of a turn", points 3 to 6.)
 */
export const DEFAULT_END_OF_TURN_MS = patienceTimes(DEFAULT_PATIENCE).silenceMs;
/**
 * How long a held fragment waits for the words of a voice the detector heard start. The model's
 * text trails the voice by up to a decode step (about 1.4 s); past this the "voice" was a noise,
 * and a noise must not hold a message back for as long as it lasts.
 */
export const RESUMED_TEXT_SECONDS = 3;
/** Quiet after a command word at which it counts: a pause between two words is shorter. */
export const COMMAND_QUIET_MS = 600;
/** The recogniser's text trails a voice by more than this: what it shows sooner was said before. */
const RESIDUE_TEXT_MS = 500;
/**
 * A command word that began this soon after Lotsman's voice, and that the voice had said, is its echo:
 * the room's tail and what the loop is behind.
 */
export const COMMAND_ECHO_MS = 700;
/** Quiet after which a sound is a new one, for whether an answer began under Lotsman's voice. */
const UNDER_GAP_MS = 100;
/** How long "Warte" keeps Lotsman silent and the conversation open, unless the person goes on. */
export const WAIT_SECONDS = 120;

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

/** What a recogniser knows after a chunk. */
export interface StreamingFrame {
  readonly text: string;
  readonly endpoint: boolean;
  /**
   * Who ended the utterance. `vad`: a detector that already waited the end-of-turn silence, with the
   * final text. `turn`: a recogniser that judges by the words too and says the person has finished
   * (ADR 0069); sent at once. Absent or `model`: the model's own rule, which only counts once the text
   * is steady.
   */
  readonly endpointSource?: 'vad' | 'model' | 'turn';
  /**
   * A voice began with this chunk (the detector's word, ahead of the model's text). Stops the grace
   * of a held fragment at once, where the text alone would come up to a decode step later.
   */
  readonly speechStart?: boolean;
}

/** A streaming recogniser, shaped like gjsify's `StreamingPipeline` so the adapter is one object. */
export interface StreamingRecognizer {
  accept(samples: Float32Array): StreamingFrame;
  /** The text still pending when the audio ended. */
  finish(): { readonly text: string };
  /** Start the next utterance on the same model. Absent: the host opens a new recogniser. */
  reset?(): void;
  /** Forget everything heard, also what is not written down yet. Absent: `finish` and `reset`. */
  discard?(): void;
  close(): void;
  /** The name of the service that hears; absent: this device does. May change while it is open. */
  readonly service?: string | undefined;
  /** What it takes to talk over Lotsman with this recogniser. Absent: the defaults of `barge-in.ts`. */
  readonly bargeIn?: BargeInOptions | undefined;
}

/** What one conversation brings to an engine that may hear through a service (ADR 0069). */
export interface ConversationBinding {
  readonly voice: VoicePolicy | null;
  /** One sentence for the person: another recogniser than the chosen one. */
  readonly onNotice?: (message: string) => void;
  /** Who hears has changed (`HandsFree.service`). */
  readonly onChange?: () => void;
}

/**
 * Acoustic echo cancellation for the microphone, opened for the length of one conversation. The host
 * decides how (PipeWire's echo-cancel module, a DSP); hands-free only decides what follows from it.
 */
export interface EchoCancel {
  /**
   * Start cancelling Lotsman's voice out of the microphone. `true`: every `openSource()` from now on
   * yields the cancelled signal. `false` (nothing to cancel with): the microphone stays half duplex.
   */
  open(): Promise<boolean>;
  /**
   * Still cancelling. A canceller that died mid-conversation (its process gone) answers `false`, and
   * the next listening is half duplex again: a raw microphone must never stay open over the voice.
   */
  readonly running: boolean;
  /** The conversation ended. Idempotent; undoes everything `open` did. */
  close(): void;
}

/**
 * A second hearing of each finished utterance by a better model than the streaming one. The streaming
 * model decides when a turn ends and shows the words as they come; what is sent is this one's text.
 *
 * Why: the streaming German model is small (70 MB) and on people's speech it gets every fourth word
 * wrong, where the offline model push to talk uses gets every tenth (ADR 0010, 2026-12-09). The same
 * speaker got clearly better text from a held button than from a conversation.
 */
export interface UtteranceRefiner {
  /** The conversation begins: start loading, in the background. Must not throw. */
  prepare(): void;
  /**
   * The text of one whole utterance. Rejects, or resolves empty, when it has none to give (model
   * still loading, no model, nothing heard): the streaming text is sent instead, never nothing.
   */
  refine(samples: Float32Array): Promise<string>;
  /** The conversation ended: give the memory back. Idempotent. */
  release(): void;
}

/** What a host gives for hands-free: ports only, nothing here opens a device by itself. */
export interface ConversationEngine {
  availability(): Promise<RecognitionAvailability>;
  /**
   * Download the model. `onProgress` gets the part that has arrived, 0 to 1, as often as the
   * download reports it; a port that cannot tell never calls it.
   */
  install?(signal?: AbortSignal, onProgress?: (fraction: number) => void): Promise<void>;
  /** Throws when no microphone opens. */
  openSource(): PcmSource;
  /**
   * A fresh recogniser per listening, closed with the source. Loads the model off the main loop; ends a
   * turn after `endOfTurnMs` of silence. Rejects when it cannot load.
   */
  openRecognizer(options: {
    readonly endOfTurnMs: number;
    /** For a recogniser that ends turns by more than silence. */
    readonly patience?: Patience;
  }): Promise<StreamingRecognizer>;
  /** The engine for one conversation. Absent: the same for all. */
  readonly bind?: (binding: ConversationBinding) => ConversationEngine;
  readonly sampleRate: number;
  readonly engine: string;
  /** Absent: no echo cancellation here, the microphone closes while Lotsman speaks. */
  readonly echoCancel?: EchoCancel;
  /** Absent: the streaming recogniser's own text is what is sent. */
  readonly refiner?: UtteranceRefiner;
}

export type HandsFreeState =
  | { readonly kind: 'idle' }
  /**
   * The person asked for the conversation and it is on its way: the engine is asked, the model loads
   * (about 6 s on a phone). Set in the very call that starts it, so the surface answers the tap at
   * once and a second tap has something to cancel.
   */
  /** `reopening`: the open microphone delivered nothing and is being opened again. */
  | { readonly kind: 'starting'; readonly reopening?: boolean }
  /** The model is being downloaded; `percent` once the download has said how far it is. */
  | { readonly kind: 'installing'; readonly percent?: number }
  | {
      readonly kind: 'listening';
      readonly partial: string;
      /**
       * `partial` is an utterance the recogniser ended and the mode still holds: it waits for the
       * person to go on, and is sent when they do not.
       */
      readonly waiting?: true;
      /** Seconds until the silence timeout ends the mode; set only in the final warning window. */
      readonly endsIn?: number;
    }
  /**
   * Lotsman is speaking. The microphone is closed, unless `listening`: an echo-cancelled microphone
   * stays open and the person can talk over the voice (barge-in).
   */
  | { readonly kind: 'speaking'; readonly listening?: boolean }
  | { readonly kind: 'ended'; readonly reason: HandsFreeEnd }
  | { readonly kind: 'error'; readonly message: string };

export type HandsFreeEnd = 'tap' | 'silence' | 'cancelled' | 'answer-stopped';

export interface HandsFreeOptions {
  readonly engine: ConversationEngine;
  readonly voice: VoicePolicy | null;
  /** The text of a finished turn; the host sends it as a prompt. */
  readonly onSend: (text: string) => void;
  readonly onState?: (state: HandsFreeState) => void;
  /** Asked before a model download on a metered connection. Absent: the tap is consent enough. */
  readonly downloadConsent?: DownloadConsent;
  /** Resolves when Lotsman is not speaking. The read-aloud seam; absent means always quiet. */
  readonly whenQuiet?: () => Promise<void>;
  /**
   * Whether Lotsman's voice is audible now (speaking or queued). Asked for every chunk: while true,
   * nothing heard counts, the microphone closes and reopens through `whenQuiet`. Absent: never.
   */
  readonly speaking?: () => boolean;
  /** Audio dropped after a voice ends, in ms, so its echo is not heard. Default `ECHO_TAIL_MS`. */
  readonly echoTailMs?: number;
  /** Silence (agent idle, nothing queued) after which the mode ends; 0 = never. Default 30. */
  readonly silenceSeconds?: number;
  /**
   * Trailing silence at which the recogniser ends an utterance, in ms; never below
   * `MIN_END_OF_TURN_MS`. Absent: the silence of `patience`.
   */
  readonly endOfTurnMs?: number;
  /**
   * How long to wait before an utterance counts as finished (`turn-end.ts`). Asked each time the
   * microphone opens, so a changed setting holds from the next listening on. Absent: normal.
   */
  readonly patience?: () => Patience;
  /** The languages the person may speak, for the finished-or-not rule. Absent: German and English. */
  readonly languages?: readonly TurnLanguage[];
  /**
   * A turn just ended with text: a short local phrase to say before the agent answers. Fire and
   * forget (it must not delay `onSend`); speaking it is the host's affair. Absent: nothing is said.
   */
  readonly acknowledge?: (text: string) => void;
  /** A sound was no sentence: `hearing` ended, and no state says so. */
  readonly onHush?: () => void;
  /** The agent is working or messages are queued: silence does not count then. */
  readonly busy?: () => boolean;
  /** How long an open microphone may deliver nothing, in ms; 0 = no limit. Default `DEAF_MS`. */
  readonly deafMs?: number;
  /** The RMS (0..1) of each chunk heard, for the level view. Called on the loop, not per frame. */
  readonly onLevel?: (level: number) => void;
  /**
   * The person talked over Lotsman (barge-in, echo cancellation only): silence the voice now. Must
   * make `speaking` false. Absent: no barge-in, an echo-cancelled microphone still stays half duplex.
   */
  readonly interruptVoice?: () => void;
  /** Thresholds of the barge-in rule; the defaults are in `barge-in.ts`. */
  readonly bargeIn?: BargeInOptions;
  /**
   * The last sentences Lotsman said aloud, oldest first (`ReadAloud.recent`). An utterance heard
   * during the voice or within `ECHO_NET_MS` of its end that repeats them is its echo and is dropped
   * (`echo-net.ts`). Absent: no comparison.
   */
  readonly spoken?: () => readonly string[];
  /** The conversation ends with an error: what was heard and not sent. Absent: it is dropped. */
  readonly onLost?: (text: string) => void;
  /** An utterance was dropped as Lotsman's own voice; for a quiet hint. Never a turn. */
  readonly onEcho?: (text: string) => void;
  /**
   * The person said a command word as a whole utterance (`voice-commands.ts`). `stop`: end what runs;
   * `false` means nothing did, and the word is sent like any other. `wait`: keep the voice silent until
   * `onWaitOver`; the answer is not read. Not called for a "Stopp" that only silenced the voice. Absent:
   * there are no command words, everything is a message.
   */
  readonly onCommand?: (command: VoiceCommand) => boolean;
  /**
   * Asked about each finished utterance before it is sent. `true`: it was an answer to something Lotsman
   * asked (`SpokenQuestions.hear`) and is no message. `sinceVoiceMs`: how long after Lotsman's voice it
   * began; negative when it began before the voice ended, `null` when that is not known.
   */
  readonly onHeard?: (text: string, sinceVoiceMs: number | null) => boolean;
  /**
   * The person went on or `WAIT_SECONDS` are over: the voice may speak again. Not called when the
   * conversation ends meanwhile; `onState` says that.
   */
  readonly onWaitOver?: () => void;
  /** A wall clock in ms, for the capture time of a chunk. Default `Date.now`. */
  readonly now?: () => number;
}

interface Asked {
  readonly endOfTurnMs: number;
  readonly patience: Patience;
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
  #alive = false;
  /** The engine's echo cancellation is open for this conversation. */
  #echoCancelled = false;
  /** The engine's refiner was asked to load for this conversation. */
  #refining = false;
  /**
   * A recogniser begun loading the moment the mode armed, before the microphone opens — the model
   * load is seconds on a phone (measured ~6 s, OnePlus 6T) and must not run on the clock of the
   * first utterance. `#listen` consumes this instead of opening its own when the generation still
   * matches; `#discardPrewarm` closes it unopened if `start()` never reaches `#listen` at all.
   */
  #prewarm: { readonly generation: number; readonly promise: Promise<StreamingRecognizer> } | null = null;
  /** The conversation's recogniser while the microphone is closed for the voice: loaded and empty. */
  #parked: { readonly asked: Asked; readonly recognizer: StreamingRecognizer } | null = null;
  /** What `#recognizer` was opened with. */
  #opened: Asked = { endOfTurnMs: 0, patience: DEFAULT_PATIENCE };
  /** Bumped by `start()` and every end, so a recogniser that finishes loading knows whose it was. */
  #conversation = 0;
  /**
   * What Lotsman had said when the utterance under way talked over it: a start that repeats it is the
   * canceller's residue and is cut. `null`: nothing to cut.
   */
  #overheard: readonly string[] | null = null;
  /** The last answer of `#own`: worked out per new text, not per chunk. */
  #cut: { readonly raw: string; readonly spoken: readonly string[]; readonly own: string } | null = null;
  /** Audio time "Warte" still has, in seconds; 0: nobody asked to wait. */
  #waitSeconds = 0;
  /**
   * What the recogniser ended and the grace still holds back. A field, not a local of the loop: a
   * tap that ends the conversation and a voice that closes the microphone must not lose it.
   */
  #held = '';
  /** On `now`'s clock: until when Lotsman's voice may have sounded. Sampled, so the later bound. */
  #voiceUntil = Number.NEGATIVE_INFINITY;
  /** The voice was audible at the last sample. */
  #voiceWas = false;
  /** Bumped by `takePending()`: the loop starts its next utterance from nothing. */
  #flushes = 0;
  /** A sound that may be the start of a sentence (`hearing`). */
  #sound = false;
  /** An utterance is on its way out (the second hearing runs): `takePending()` has nothing to take. */
  #sending = false;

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
    return kind === 'starting' || kind === 'installing' || kind === 'listening' || kind === 'speaking';
  }

  /** Whether the microphone is open right now. The one thing tests ask after every step. */
  get microphoneOpen(): boolean {
    return this.#source !== null;
  }

  /** The microphone stays open while Lotsman speaks, and talking interrupts it. */
  get fullDuplex(): boolean {
    return (
      this.#echoCancelled &&
      this.#opts.engine.echoCancel?.running === true &&
      this.#opts.speaking !== undefined &&
      this.#opts.interruptVoice !== undefined
    );
  }

  /** The name of the service the microphone's sound goes to now; `null`: it stays on this device. */
  get service(): string | null {
    return this.#source === null ? null : (this.#recognizer?.service ?? null);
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
      availability = {
        kind: 'unavailable',
        reason: _('The voice policy allows only engines on this machine.'),
      };
    }
    this.#availability = availability;
    return availability;
  }

  /** Recognised speech that is not sent yet: a partial text, or a fragment that waits. */
  get pending(): boolean {
    return this.#state.kind === 'listening' && this.#state.partial !== '';
  }

  /**
   * Somebody speaks, as far as can be told: `pending`, or a sound that began less than `RESUMED_TEXT_SECONDS`
   * ago and whose text is still on its way. A sound that brings none in that time is a noise.
   */
  get hearing(): boolean {
    return this.pending || (this.#sound && this.#state.kind === 'listening');
  }

  /**
   * Send now instead of waiting for the pause (the Send button and Enter while listening): everything
   * heard so far, the recogniser's unfinished tail included, is returned for the host to send, and
   * listening goes on with a fresh utterance. No audio is cut: what the microphone delivers from here
   * on belongs to the next message. `''` when nothing was heard; then nothing changes.
   */
  takePending(): string {
    // Between an utterance's end and its send the recogniser still holds its text: taken here too,
    // it would go out twice.
    if (this.#state.kind !== 'listening' || this.#sending) return '';
    let tail = '';
    const recognizer = this.#recognizer;
    try {
      tail = this.#own(recognizer?.finish().text.trim() ?? '');
      // Without `reset` the loop opens a new recogniser before it hears the next chunk.
      recognizer?.reset?.();
    } catch {
      // A recogniser that cannot be flushed still leaves what was held.
    }
    const text = joinFragments(this.#takeHeld(), tail, this.#opts.languages);
    if (text === '') return '';
    this.#flushes++;
    this.#endWait();
    this.#acknowledge();
    this.#set({ kind: 'listening', partial: '' });
    return text;
  }

  /** The one entry point: the mic tap, a shortcut and a hardware key all come here (`app.listen`). */
  toggle(): void {
    if (this.active) this.stop('tap');
    else void this.start();
  }

  /** The metered-download question of a start is open. */
  #asking = false;

  /** Enter the mode. Installs the model first when the engine needs one (the tap is the consent, except on a metered connection). */
  async start(): Promise<void> {
    if (this.active) return;
    const generation = ++this.#generation;
    this.#conversation++;
    // Before anything is awaited: the tap is answered in the tap, and `active` is true from here on,
    // so a second tap during the load stops this start instead of beginning another beside it.
    this.#set({ kind: 'starting' });
    // Next: its load is the longest (about 7 s on a phone), and a text heard before it is
    // there is sent as the streaming model heard it.
    this.#prepareRefiner();
    // Always asked: who hears is a setting, and it may have changed since.
    await this.refresh();
    if (generation !== this.#generation) return;
    if (this.#availability.kind === 'needs-model' && this.#opts.engine.install) {
      this.#asking = true;
      let allowed: boolean;
      try {
        allowed = await downloadAllowed(this.#availability.bytes, this.#opts.downloadConsent);
      } finally {
        this.#asking = false;
      }
      if (generation !== this.#generation) return;
      if (!allowed) {
        // A no leaves the mode as a second tap would: nothing was heard, nothing is sent.
        this.stop('cancelled');
        return;
      }
      const abort = (this.#abort = new AbortController());
      this.#set({ kind: 'installing' });
      try {
        await this.#opts.engine.install(abort.signal, (fraction) => {
          if (generation !== this.#generation || this.#state.kind !== 'installing') return;
          const percent = downloadPercent(fraction);
          if (percent !== this.#state.percent) this.#set({ kind: 'installing', percent });
        });
        await this.refresh();
      } catch (error) {
        if (generation === this.#generation) this.#fail(error);
        return;
      }
      if (generation !== this.#generation) return;
    }
    if (this.#availability.kind === 'ready') {
      // Loads in parallel with echo cancellation, not after it: both are seconds-long and neither
      // depends on the other, so starting them together is the whole saving.
      this.#beginPrewarm(generation);
      if (!(await this.#openEchoCancel(generation))) return;
    }
    if (this.#availability.kind !== 'ready') {
      this.#releaseRefiner();
      this.#set({
        kind: 'error',
        message:
          this.#availability.kind === 'unavailable' ? this.#availability.reason : _('No speech model.'),
      });
      return;
    }
    await this.#listen(generation);
  }

  /** Leave the mode and close the microphone. Safe in any state. */
  stop(reason: HandsFreeEnd = 'cancelled'): void {
    const wasActive = this.active;
    this.#generation++;
    // A question still open belongs to a start that is over: its "Download" would do nothing.
    if (this.#asking) this.#opts.downloadConsent?.dismiss?.();
    // A tap ends the conversation, not the sentence said just before it: what waited is sent. Esc
    // and every other end drop it, as they drop a half-heard partial.
    const held = this.#takeHeld();
    if (reason === 'tap' && held !== '') this.#opts.onSend(held);
    this.#abort?.abort();
    this.#abort = null;
    this.#release();
    if (wasActive) this.#set({ kind: 'ended', reason });
  }

  /**
   * Lotsman starts to speak: the microphone closes (half duplex, ADR 0010) and reopens by itself once
   * nothing is spoken. Only while listening; a speech that begins during a download changes nothing.
   */
  speechStarted(): void {
    this.#voiceWas = true;
    this.#voiceUntil = this.#now();
    // `speaking` too: a reopen may be loading its recogniser, and it must not open into this voice.
    const kind = this.#state.kind;
    if (kind !== 'listening' && kind !== 'speaking') return;
    if (this.fullDuplex && this.#source !== null) {
      // The cancelled microphone stays open; the loop hears the voice and applies the barge-in rule.
      this.#sendHeld();
      if (kind === 'listening') this.#set({ kind: 'speaking', listening: true });
      return;
    }
    const generation = ++this.#generation;
    this.#closeMicrophone(true);
    this.#sendHeld();
    this.#set({ kind: 'speaking' });
    void this.#reopenWhenQuiet(generation);
  }

  /** A tap while Lotsman speaks: the host has stopped the voice, listen at once. */
  interruptSpeech(): void {
    if (this.#state.kind !== 'speaking') return;
    if (this.#source !== null) {
      // Full duplex: the microphone is open already; the loop drops what it heard of the voice.
      this.#set({ kind: 'listening', partial: '' });
      return;
    }
    void this.#listen(++this.#generation, true);
  }

  /** A tap on the conversation view: the person is still there, the silence timer starts over. */
  keepAlive(): void {
    this.#alive = true;
  }

  /** The agent exited: nothing can answer, so the conversation ends. */
  agentGone(): void {
    if (this.active) this.stop('answer-stopped');
  }

  async #reopenWhenQuiet(generation: number): Promise<void> {
    try {
      await this.#opts.whenQuiet?.();
    } catch {
      // A speech engine that fails must not strand the mode with a closed microphone.
    }
    if (generation !== this.#generation || this.#state.kind !== 'speaking') return;
    await this.#listen(generation, true);
  }

  #voiceAudible(): boolean {
    try {
      return this.#opts.speaking?.() === true;
    } catch {
      return false;
    }
  }

  #now(): number {
    return (this.#opts.now ?? Date.now)();
  }

  /**
   * Ask whether the voice sounds, and note until when it may have: a sample that finds it silent
   * after one that heard it only says it ended somewhere in between, so the later one is the bound.
   */
  #sampleVoice(at: number): boolean {
    const live = this.#voiceAudible();
    if (live || this.#voiceWas) this.#voiceUntil = Math.max(this.#voiceUntil, at);
    this.#voiceWas = live;
    return live;
  }

  /** `text`, heard at `at`, repeats what Lotsman just said: its own voice, reported and dropped. */
  #echoed(text: string, at: number): boolean {
    if (!this.#opts.spoken || at - this.#voiceUntil > ECHO_NET_MS) return false;
    let echo = false;
    try {
      echo = isEcho(text, this.#opts.spoken());
      if (echo) this.#opts.onEcho?.(text);
    } catch {
      // A host that cannot say what it spoke has no net; the microphone logic stands alone.
    }
    return echo;
  }

  /** `afterSpeech`: Lotsman's voice just ended, so the first `echoTailMs` of audio are its echo. */
  async #listen(generation: number, afterSpeech = false): Promise<void> {
    const { engine } = this.#opts;
    const silenceLimit = this.#opts.silenceSeconds ?? DEFAULT_SILENCE_SECONDS;
    const times = patienceTimes(this.#patience());
    const how: Asked = { endOfTurnMs: this.#endOfTurnMs(), patience: this.#patience() };
    const { endOfTurnMs } = how;
    const languages = this.#opts.languages;
    const conversation = this.#conversation;
    let source: PcmSource;
    let recognizer: StreamingRecognizer;
    // What the microphone delivered while the model was still loading, oldest first.
    const early: Array<Float32Array | null> = [];
    // When each of them arrived, on `now`'s clock.
    const earlyAt: number[] = [];
    let earlySamples = 0;
    // **The capture time of a chunk.** The stream is continuous, so sample n was recorded at
    // `base + n / rate`. Every `arrival - n / rate` is at or after the true start (a chunk arrives
    // after it was recorded), so the earliest seen is the closest, and the one from a read the loop
    // had to wait for (it had caught up) is taken as exact. That also follows a gap in the stream
    // (early audio dropped). What is left of the error says "later than it was", so behind this
    // stands the comparison of the words (`#echoed`).
    let base = Number.POSITIVE_INFINITY;
    let consumed = 0;
    const capturedAt = (length: number, arrival: number, exact: boolean): number => {
      consumed += length;
      const start = arrival - (consumed * 1000) / engine.sampleRate;
      base = exact ? start : Math.min(base, start);
      return base + (consumed * 1000) / engine.sampleRate;
    };
    // The read the loading phase has open; the loop below takes it over instead of losing its chunk.
    let inflight: Promise<Float32Array | null> | null = null;
    let loaded = false;
    const deafMs = this.#opts.deafMs ?? DEAF_MS;
    // When the capture last delivered a chunk (or was opened): a capture that fell silent while the
    // model loaded is deaf before the first read of the loop below.
    let heardAt = Date.now();
    // Deaf already: the load took longer than a capture may stay silent, and nothing came. It is
    // opened again before the bar ever says "Listening".
    let deafAtLoad = false;
    const seemsDeaf = (): boolean => deafMs > 0 && Date.now() - heardAt >= deafMs + DEAF_GRACE_MS;
    try {
      source = engine.openSource();
      // Registered before the (seconds-long) load, so a stop() during it closes the device.
      this.#source = source;
      try {
        // **The microphone runs before the model is there.** The load takes about 6 s on a phone and
        // the person starts talking at their tap, not at ours: what they say meanwhile is kept and
        // decoded first. Kept to `EARLY_AUDIO_SECONDS`, the oldest dropped, so a load that hangs
        // cannot grow without bound.
        source.start();
        const opened = source;
        void (async () => {
          while (!loaded) {
            const reading = (inflight = opened.read());
            const chunk = await reading.catch(() => null);
            if (inflight !== reading) return;
            inflight = null;
            early.push(chunk);
            const arrived = this.#now();
            earlyAt.push(arrived);
            if (chunk === null) return;
            heardAt = Date.now();
            // The loop below is not running yet: whether the voice sounds is noted here, at the
            // moment the audio arrives, or a sentence spoken during the load would pass unseen.
            if (generation === this.#generation) this.#sampleVoice(arrived);
            earlySamples += chunk.length;
            while (earlySamples > engine.sampleRate * EARLY_AUDIO_SECONDS && early.length > 1) {
              const dropped = early.shift()?.length ?? 0;
              earlyAt.shift();
              earlySamples -= dropped;
              consumed += dropped;
            }
          }
        })();
        // The prewarm from `start()` — begun before the microphone opened — if it is still for this
        // generation; after speech the one that was kept; otherwise a fresh one.
        const prewarm = this.#prewarm;
        this.#prewarm = null;
        recognizer =
          prewarm && prewarm.generation === generation
            ? await prewarm.promise
            : (this.#unpark(how) ?? (await engine.openRecognizer(how)));
      } catch (error) {
        source.stop();
        throw error;
      }
      loaded = true;
      // The main loop may have stood still while it loaded: a read that is due then gets its moment here
      // too. Whether it came is asked, not how long ago: nobody reads on until the loop below does.
      if (seemsDeaf()) {
        const before = heardAt;
        await new Promise<void>((resolve) => setTimeout(() => setTimeout(resolve, 0), DEAF_GRACE_MS));
        deafAtLoad = heardAt === before;
      }
      if (generation !== this.#generation) {
        // Overtaken by a voice: the load was not for nothing, the next listening takes it.
        if (conversation === this.#conversation) this.#park(recognizer, how);
        else recognizer.close();
        source.stop();
        return;
      }
    } catch (error) {
      loaded = true;
      if (generation === this.#generation) this.#fail(error);
      return;
    }
    // When the chunk `read` last handed over arrived; `null` when it comes straight from the source.
    let arrival: number | null = null;
    const read = (): Promise<Float32Array | null> => {
      arrival = null;
      if (early.length > 0) {
        arrival = earlyAt.shift() ?? null;
        return Promise.resolve(early.shift() ?? null);
      }
      const open = inflight;
      inflight = null;
      return open ?? source.read();
    };
    this.#recognizer = recognizer;
    this.#opened = how;
    if (!deafAtLoad) this.#set({ kind: 'listening', partial: '' });

    // Counted in audio time, and only while the agent is idle with nothing queued: a person who
    // waits for a long answer has not gone quiet.
    let quietSeconds = 0;
    let partial = '';
    // Audio time since the text last changed: the trailing silence the person has left.
    let stableSeconds = 0;
    let warned = false;
    // Audio time a held fragment still waits; it does not run while `resumed`.
    let graceSeconds = 0;
    // A voice began after the held fragment: the wait stands still until that voice's endpoint.
    let resumed = false;
    // Audio time since `resumed` with no text from the model.
    let wordlessSeconds = 0;
    // In samples, not seconds: a float countdown can skip one chunk too many.
    const echoTail = Math.round(
      (engine.sampleRate * Math.max(0, this.#opts.echoTailMs ?? ECHO_TAIL_MS)) / 1000,
    );
    let echoSamples = afterSpeech ? echoTail : 0;
    // Full duplex: the voice is being heard (through the echo canceller) and nobody has talked over it.
    let overVoice = false;
    // Audio time over the voice since the text last changed.
    let overStable = 0;
    // The person talked over the voice; until it is silent, what is heard is their turn.
    let bargedIn = false;
    const bargeIn = new BargeInDetector(this.#opts.bargeIn);
    // This utterance starts with words the canceller left of the voice, not with the person's.
    let residue = false;
    // This utterance silenced the voice: a "Stopp" has then done what it was for.
    let silenced = false;
    const loud = this.#opts.bargeIn?.level ?? BARGE_IN_LEVEL;
    const gate = new ResidueGate({ sampleRate: engine.sampleRate, level: loud });
    // Of this utterance: when its first loud chunk was recorded, how long it lasted from there to the
    // last one, and the quiet since. A sound that brought no text is forgotten: it was no word.
    let soundAt: number | null = null;
    this.#sound = false;
    let soundMs = 0;
    let hushMs = 0;
    // A sound that has lasted since Lotsman's voice, without a gap, began under it, or nobody knows.
    let under = afterSpeech;
    let gapMs = 0;
    let soundUnder = false;
    const listenTo = (level: number, at: number, ms: number): void => {
      if (level >= loud) {
        if (soundAt === null) {
          soundAt = at - ms;
          soundUnder = under;
        }
        soundMs = at - soundAt;
        hushMs = 0;
        return;
      }
      hushMs += ms;
      if (hushMs > SPEECH_TEXT_MS && (overVoice || partial === '')) soundAt = null;
    };
    // Audio time since that sound began.
    let soundingMs = 0;
    const noteSound = (ms: number): void => {
      const before = this.#sound;
      soundingMs = soundAt === null ? 0 : soundingMs + ms;
      this.#sound = soundAt !== null && soundingMs < RESUMED_TEXT_SECONDS * 1000;
      if (before && !this.#sound && partial === '' && this.#held === '') this.#opts.onHush?.();
    };
    // When the first text of this utterance came, and what `onHeard` is told of the whole message.
    let textAt: number | null = null;
    let beganAt: number | null = null;
    const began = (): void => {
      if (this.#held !== '') return;
      // Not heard beginning, for being too quiet or under Lotsman's voice: the text trails the sound by
      // no more than this.
      const latest = textAt === null ? null : textAt - SPEECH_TEXT_MS;
      beganAt = soundUnder && soundAt !== null ? latest : (soundAt ?? latest);
    };
    const listenUnder = (level: number, ms: number): void => {
      gapMs = level >= loud ? 0 : gapMs + ms;
      if (gapMs >= UNDER_GAP_MS) under = false;
    };
    // "Warte" came in the middle of a sentence: what is held waits with it, until the person goes on.
    let frozen = false;
    const nextUtterance = (): void => {
      partial = '';
      stableSeconds = 0;
      residue = false;
      this.#overheard = null;
      silenced = false;
      soundAt = null;
      soundMs = 0;
      hushMs = 0;
      textAt = null;
    };
    // The audio of the utterance under way, for the second hearing: everything since its first
    // word, and before that only the last `UTTERANCE_LEAD_SECONDS`.
    let utterance: Float32Array[] = [];
    let utteranceSamples = 0;
    const keep = (chunk: Float32Array): void => {
      if (!engine.refiner) return;
      utterance.push(chunk);
      utteranceSamples += chunk.length;
      if (partial !== '' || this.#held !== '') return;
      const lead = engine.sampleRate * UTTERANCE_LEAD_SECONDS;
      while (utterance.length > 1 && utteranceSamples - (utterance[0]?.length ?? 0) >= lead) {
        utteranceSamples -= utterance.shift()?.length ?? 0;
      }
    };
    // How much of `utterance` belongs to the held fragment: what comes after may be dropped as echo.
    let heldChunks = 0;
    const forget = (): void => {
      utterance = [];
      utteranceSamples = 0;
    };
    // Set by the watchdog below, which then stops the capture: the read under way ends with `null`,
    // and that `null` is a deaf microphone, not the end of the stream.
    let deaf = false;
    // One timer around each read, not a promise raced against it: the loop keeps its pace, and the
    // clock does not run while an utterance is being decoded.
    const watch = (): (() => void) => {
      if (deafMs <= 0) return () => {};
      const reading = source;
      let timer = setTimeout(() => {
        // Not deaf yet: after a stalled main loop the read is due in this very turn (`DEAF_GRACE_MS`).
        timer = setTimeout(() => {
          timer = setTimeout(() => {
            if (generation !== this.#generation || reading !== source) return;
            deaf = true;
            try {
              reading.stop();
            } catch {
              // A capture that is already gone needs no closing.
            }
          }, 0);
        }, DEAF_GRACE_MS);
      }, deafMs);
      return () => clearTimeout(timer);
    };
    // The microphone was reopened and has not yet proven itself: `null`, or the samples it still owes.
    let unproven: number | null = null;
    let flushes = this.#flushes;
    // The capture time of the chunk heard last.
    let heardUntil = this.#now();
    try {
      while (generation === this.#generation) {
        let chunk: Float32Array | null | typeof DEAF;
        let asked = 0;
        if (deafAtLoad) {
          deafAtLoad = false;
          // Whatever it delivered before it fell silent goes with it, and so does its open read.
          early.length = 0;
          earlyAt.length = 0;
          inflight = null;
          try {
            source.stop();
          } catch {
            // A capture that is already gone needs no closing.
          }
          chunk = DEAF;
        } else {
          const unwatch = watch();
          asked = this.#now();
          try {
            chunk = await read();
          } finally {
            unwatch();
          }
          if (generation !== this.#generation) return;
          if (deaf) {
            deaf = false;
            chunk = DEAF;
          }
        }
        if (chunk === DEAF) {
          // "Listening" with nothing arriving is what this must not go on showing.
          if (unproven !== null) throw new Error(_('The microphone delivers no sound.'));
          unproven = engine.sampleRate * HEARING_AGAIN_SECONDS;
          // While Lotsman speaks the bar says so, and a tap must go on meaning "interrupt".
          if (!overVoice) this.#set({ kind: 'starting', reopening: true });
          source = engine.openSource();
          this.#source = source;
          source.start();
          // A new stream: its samples are counted from its own start.
          base = Number.POSITIVE_INFINITY;
          consumed = 0;
          continue;
        }
        if (flushes !== this.#flushes) {
          // `takePending()` took everything heard so far: this chunk opens the next utterance.
          flushes = this.#flushes;
          nextUtterance();
          quietSeconds = 0;
          graceSeconds = 0;
          resumed = false;
          frozen = false;
          warned = false;
          forget();
          if (!recognizer.reset) {
            recognizer = await this.#freshRecognizer(recognizer, endOfTurnMs, generation);
            if (generation !== this.#generation) return;
          }
        }
        if (unproven !== null && chunk !== null) {
          if (this.#state.kind === 'starting') {
            this.#set(overVoice ? { kind: 'speaking', listening: true } : { kind: 'listening', partial });
          }
          unproven -= chunk.length;
          if (unproven <= 0) unproven = null;
        }
        if (chunk === null) {
          const last = this.#own(recognizer.finish().text);
          const tail = joinFragments(this.#takeHeld(), this.#echoed(last, heardUntil) ? '' : last, languages);
          this.#closeMicrophone();
          if (tail !== '') {
            this.#sending = true;
            try {
              this.#opts.onSend(await this.#finalText(tail, utterance, utteranceSamples));
            } finally {
              this.#sending = false;
            }
          }
          if (generation !== this.#generation) return;
          this.stop('silence');
          return;
        }
        const seconds = chunk.length / engine.sampleRate;
        const got = this.#now();
        const live = this.#sampleVoice(got);
        // Waited for it: the loop has caught up with the microphone, and the chunk is from now.
        const at = capturedAt(chunk.length, arrival ?? got, arrival === null && got - asked >= CAUGHT_UP_MS);
        heardUntil = at;
        // The voice sounds, or it still did when this chunk was recorded (the loop runs behind).
        const audible = live || at < this.#voiceUntil;
        if (!audible) bargedIn = false;
        if (audible && !bargedIn) {
          if (!this.fullDuplex) {
            // Lotsman is talking: what was heard so far may be its own voice, so it is dropped with
            // the recogniser, and the microphone waits for quiet like after `speechStarted()`.
            this.speechStarted();
            return;
          }
          if (!overVoice) {
            overVoice = true;
            // Lotsman answers (an earlier turn's reply): what waited is a message of its own now.
            this.#sendHeld();
            resumed = false;
            nextUtterance();
            bargeIn.reset({ ...recognizer.bargeIn, ...this.#opts.bargeIn });
            gate.reset();
            if (this.#state.kind !== 'speaking') this.#set({ kind: 'speaking', listening: true });
          }
          const level = rms(chunk);
          this.#opts.onLevel?.(level);
          listenTo(level, at, seconds * 1000);
          // Kept while the voice runs too: a barge-in's first words are in here.
          keep(chunk);
          let heard = partial;
          for (const audio of gate.push(chunk, level, recognizer.service === undefined)) {
            const over = recognizer.accept(audio);
            heard = over.text.trim();
          }
          overStable = heard === partial ? overStable + seconds : 0;
          const talking = bargeIn.hear({ level, ms: seconds * 1000, text: heard });
          // Text that is there when the person has only just begun cannot be theirs.
          if (heard !== '' && (soundAt === null || at - soundAt < RESIDUE_TEXT_MS)) residue = true;
          const command = bargeIn.briefly && heard !== partial ? this.#commandOver(heard) : null;
          partial = heard;
          // Words that repeat what the voice is saying are what the canceller left of it, not a person.
          if (command !== null || (talking && !this.#residue(heard))) {
            // The person is talking: Lotsman stops, and what they said so far opens their turn.
            overVoice = false;
            bargedIn = true;
            silenced = true;
            if (residue || command !== null) this.#overheard = [...this.#spokenNow()];
            this.#interruptVoice();
            if (generation !== this.#generation) return;
            partial = this.#own(heard);
            stableSeconds = 0;
            quietSeconds = 0;
            for (const audio of gate.open()) recognizer.accept(audio);
            this.#set({ kind: 'listening', partial });
          } else if (heard !== '' && overStable * 1000 >= SPEECH_TEXT_MS && recognizer.reset) {
            // Nobody talked, and these words were not for us: emptied, or they would be the start of
            // what the person says next.
            emptied(recognizer);
            partial = '';
            residue = false;
          }
          continue;
        }
        if (overVoice) {
          // The voice ended (or a tap stopped it) with nobody talking over it: what the recogniser
          // made of it is the residue of Lotsman's own voice, never the person's turn.
          overVoice = false;
          under = soundAt !== null && hushMs < UNDER_GAP_MS;
          gapMs = 0;
          nextUtterance();
          echoSamples = echoTail;
          forget();
          if (recognizer.reset) emptied(recognizer);
          else recognizer = await this.#freshRecognizer(recognizer, endOfTurnMs, generation);
          if (generation !== this.#generation) return;
          this.#set({ kind: 'listening', partial: '' });
        }
        const level = rms(chunk);
        listenUnder(level, seconds * 1000);
        if (echoSamples > 0) {
          echoSamples -= chunk.length;
          continue;
        }
        this.#opts.onLevel?.(level);
        keep(chunk);
        listenTo(level, at, seconds * 1000);
        noteSound(seconds * 1000);
        const frame = recognizer.accept(chunk);
        const current = this.#own(frame.text.trim());
        if (current !== partial) stableSeconds = 0;
        else stableSeconds += seconds;
        if (this.#held !== '' && !resumed && (frame.speechStart === true || current !== '')) {
          // The person goes on: the held fragment is the start of what they are saying now.
          resumed = true;
          wordlessSeconds = 0;
          this.#set({ kind: 'listening', partial: this.#held });
        }
        if (current !== '' && current !== partial) {
          textAt ??= at;
          partial = current;
          this.#set({ kind: 'listening', partial: joinFragments(this.#held, partial, languages) });
        }
        // The message is over: out to the host's queue, which decides between sending now and
        // waiting for the running turn. The microphone stays open.
        const send = async (text: string): Promise<void> => {
          this.#held = '';
          resumed = false;
          this.#endWait();
          if (this.#forQuestion(text, beganAt)) {
            forget();
            // What Lotsman said to it may have closed the microphone, or be sounding now.
            if (generation === this.#generation && this.#state.kind === 'listening') {
              this.#set({ kind: 'listening', partial: '' });
            }
            return;
          }
          this.#acknowledge();
          const heard = utterance;
          const heardSamples = utteranceSamples;
          forget();
          this.#sending = true;
          try {
            // Sent even when a stop came in during the second hearing: the turn was finished before it.
            this.#opts.onSend(await this.#finalText(text, heard, heardSamples));
          } finally {
            this.#sending = false;
          }
          if (generation !== this.#generation) return;
          this.#set({ kind: 'listening', partial: '' });
        };
        // Quiet already, and no longer a sound than the word is: "Stopp" is not the start of "Stopp den
        // Testlauf", whose other words the model has yet to write down.
        const command = this.#opts.onCommand && current !== '' ? voiceCommand(current, languages) : null;
        const alone =
          command !== null &&
          soundAt !== null &&
          hushMs >= COMMAND_QUIET_MS &&
          stableSeconds > 0 &&
          soundMs <= commandSoundMs(current);
        const turnEnded =
          frame.endpointSource === 'vad' ||
          frame.endpointSource === 'turn' ||
          stableSeconds * 1000 >= endOfTurnMs - 1;
        if (frame.endpoint && current !== '' && turnEnded && this.#echoed(current, at)) {
          // Lotsman's own words, heard back: not a turn, and not the start of one. What the person
          // said before them still waits, as if nothing had been heard.
          nextUtterance();
          resumed = false;
          if (this.#held === '') forget();
          else {
            // The held fragment's audio stays for the second hearing; the echo's does not.
            utteranceSamples -= utterance.splice(heldChunks).reduce((sum, part) => sum + part.length, 0);
          }
          this.#set(
            this.#held === ''
              ? { kind: 'listening', partial: '' }
              : { kind: 'listening', partial: this.#held, waiting: true },
          );
          recognizer = await this.#freshRecognizer(recognizer, endOfTurnMs, generation);
          if (generation !== this.#generation) return;
          continue;
        }
        if (command !== null && (alone || (frame.endpoint && turnEnded))) {
          // Said by the voice itself just before: its echo. Too quiet to know when it began: the longer
          // time of the other comparison.
          const near =
            soundAt === null
              ? at - this.#voiceUntil <= ECHO_NET_MS
              : soundAt - this.#voiceUntil < COMMAND_ECHO_MS;
          const echo = near && !silenced && commandWasSpoken(current, this.#spokenNow());
          if (echo) this.#reportEcho(current);
          else if (this.#obey(command, silenced)) frozen = command === 'wait' && this.#held !== '';
          else {
            began();
            await send(current);
          }
          if (generation !== this.#generation) return;
          nextUtterance();
          quietSeconds = 0;
          warned = false;
          resumed = false;
          // "Warte" in the middle of a sentence keeps what was said; "Stopp" has dropped it.
          this.#set(
            this.#held === ''
              ? { kind: 'listening', partial: '' }
              : { kind: 'listening', partial: this.#held, waiting: true },
          );
          if (recognizer.reset) emptied(recognizer);
          else recognizer = await this.#freshRecognizer(recognizer, endOfTurnMs, generation);
          if (generation !== this.#generation) return;
          continue;
        }
        if (frame.endpoint && current !== '' && turnEnded) {
          const said = joinFragments(this.#held, current, languages);
          // Whoever judged by the words already has waited for them.
          const wait = frame.endpointSource === 'turn' ? 0 : graceMs(turnEnd(said, languages), times) / 1000;
          began();
          nextUtterance();
          quietSeconds = 0;
          warned = false;
          resumed = false;
          if (wait <= 0) {
            await send(said);
            if (generation !== this.#generation) return;
          } else {
            // Held, not sent: a pause for thought is not the end of what the person is saying.
            this.#held = said;
            frozen = false;
            heldChunks = utterance.length;
            graceSeconds = wait;
            this.#set({ kind: 'listening', partial: said, waiting: true });
          }
          recognizer = await this.#freshRecognizer(recognizer, endOfTurnMs, generation);
          if (generation !== this.#generation) return;
          continue;
        }
        if (this.#held !== '') {
          if (resumed) {
            wordlessSeconds = current === '' ? wordlessSeconds + seconds : 0;
            // The voice that began had no words (a noise, a cough), or none came: the wait goes on
            // where it stood. It does not start over, or a noisy room would hold the message for good.
            if ((frame.endpoint && current === '') || wordlessSeconds >= RESUMED_TEXT_SECONDS) {
              resumed = false;
              this.#set({ kind: 'listening', partial: this.#held, waiting: true });
            }
          } else if (!frozen || this.#waitSeconds <= 0) {
            graceSeconds -= seconds;
            if (graceSeconds <= 1e-9) {
              await send(this.#held);
              if (generation !== this.#generation) return;
              continue;
            }
          }
        }
        if (this.#waitSeconds > 0) {
          quietSeconds = 0;
          this.#waitSeconds -= seconds;
          if (this.#waitSeconds <= 0) this.#waitOver();
        }
        if (this.#alive) {
          this.#alive = false;
          quietSeconds = 0;
        }
        if (current === '' && partial === '' && this.#held === '') {
          quietSeconds = this.#opts.busy?.() ? 0 : quietSeconds + seconds;
          if (silenceLimit > 0 && quietSeconds >= silenceLimit) {
            this.stop('silence');
            return;
          }
        } else {
          quietSeconds = 0;
        }
        // The warning: once on entering the last window, cleared by any speech, tap or busy agent.
        const inWindow =
          silenceLimit > 0 && quietSeconds > 0 && silenceLimit - quietSeconds <= ENDING_WARNING_SECONDS;
        if (inWindow && !warned) {
          warned = true;
          this.#set({ kind: 'listening', partial: '', endsIn: silenceLimit - quietSeconds });
        } else if (!inWindow && warned) {
          warned = false;
          this.#set({ kind: 'listening', partial });
        }
      }
    } catch (error) {
      if (generation === this.#generation) this.#fail(error);
    }
  }

  /**
   * What is sent for a finished utterance: the refiner's text of its audio, or `streamed` when there
   * is no refiner, it has nothing, it fails or the utterance is too long to hear twice.
   */
  async #finalText(streamed: string, chunks: readonly Float32Array[], samples: number): Promise<string> {
    const refiner = this.#opts.engine.refiner;
    if (!refiner || !this.#refining || samples === 0) return streamed;
    if (samples > this.#opts.engine.sampleRate * UTTERANCE_MAX_SECONDS) return streamed;
    const audio = new Float32Array(samples);
    let offset = 0;
    for (const chunk of chunks) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    try {
      const refined = (await refiner.refine(audio)).trim();
      return refined === '' ? streamed : refined;
    } catch {
      // A second hearing that fails must not cost the person their turn.
      return streamed;
    }
  }

  #prepareRefiner(): void {
    const refiner = this.#opts.engine.refiner;
    if (!refiner || this.#refining) return;
    this.#refining = true;
    try {
      refiner.prepare();
    } catch {
      // No second hearing is the conversation this mode always had, not an error.
    }
  }

  #releaseRefiner(): void {
    if (!this.#refining) return;
    this.#refining = false;
    const refiner = this.#opts.engine.refiner;
    try {
      refiner?.release();
    } catch {
      // Closing must never throw into a key or gesture handler.
    }
  }

  /** What Lotsman said last; empty when the host cannot say. */
  #spokenNow(): readonly string[] {
    try {
      return this.#opts.spoken?.() ?? [];
    } catch {
      return [];
    }
  }

  /** `raw` without the words of Lotsman it starts with. */
  #own(raw: string): string {
    if (this.#overheard === null) return raw;
    if (this.#cut?.raw !== raw || this.#cut.spoken !== this.#overheard) {
      this.#cut = { raw, spoken: this.#overheard, own: withoutEchoPrefix(raw, this.#overheard) };
    }
    return this.#cut.own;
  }

  #residue(heard: string): boolean {
    return isEchoWhileSpeaking(heard, this.#spokenNow());
  }

  /** A command word over the voice; `null` when the host takes none. */
  #commandOver(heard: string): VoiceCommand | null {
    if (!this.#opts.onCommand) return null;
    return commandOverVoice(heard, this.#spokenNow(), this.#opts.languages);
  }

  /** Do what the word says; `false`: there was nothing to do, so it is a message after all. */
  #obey(command: VoiceCommand, silenced: boolean): boolean {
    let done = false;
    try {
      if (command === 'wait') {
        this.#waitSeconds = WAIT_SECONDS;
        this.#opts.onCommand?.('wait');
        return true;
      }
      // Each "Stopp" ends the nearest thing, like Esc: the voice, the sentence that waits, the turn.
      done = silenced || this.#takeHeld() !== '';
      return done || this.#opts.onCommand?.('stop') === true;
    } catch {
      // A host that fails here must not cost the person their word: it goes out as a message.
      return done;
    }
  }

  /** An answer to something Lotsman asked; a host that fails here must not cost the person their words. */
  #forQuestion(text: string, beganAt: number | null): boolean {
    try {
      const since = beganAt === null ? null : beganAt - this.#voiceUntil;
      return this.#opts.onHeard?.(text, since) === true;
    } catch {
      return false;
    }
  }

  #endWait(): void {
    if (this.#waitSeconds > 0) this.#waitOver();
  }

  #waitOver(): void {
    this.#waitSeconds = 0;
    try {
      this.#opts.onWaitOver?.();
    } catch {
      // The voice stays silent then; the conversation goes on.
    }
  }

  #reportEcho(text: string): void {
    try {
      this.#opts.onEcho?.(text);
    } catch {
      // Only a hint.
    }
  }

  #interruptVoice(): void {
    try {
      this.#opts.interruptVoice?.();
    } catch {
      // A voice that fails to stop must not cost the person their turn.
    }
  }

  /** The silence the recogniser ends an utterance at: one number, read by both the prewarm and `#listen`. */
  #endOfTurnMs(): number {
    const asked = this.#opts.endOfTurnMs;
    return asked === undefined
      ? patienceTimes(this.#patience()).silenceMs
      : Math.max(asked, MIN_END_OF_TURN_MS);
  }

  #patience(): Patience {
    try {
      return this.#opts.patience?.() ?? DEFAULT_PATIENCE;
    } catch {
      // A setting that cannot be read must not cost the conversation.
      return DEFAULT_PATIENCE;
    }
  }

  #takeHeld(): string {
    const held = this.#held;
    this.#held = '';
    return held;
  }

  /** What still waited goes out as it is: the wait is over because the microphone stops hearing the person. */
  #sendHeld(): void {
    const held = this.#takeHeld();
    if (held !== '') this.#opts.onSend(held);
  }

  /**
   * Start loading a recogniser now, for `#listen` to pick up later. Idempotent per generation: a
   * second call for the same `start()` changes nothing, since the first is already racing the clock
   * that matters.
   */
  #beginPrewarm(generation: number): void {
    if (this.#prewarm?.generation === generation) return;
    this.#prewarm = {
      generation,
      promise: this.#opts.engine.openRecognizer({
        endOfTurnMs: this.#endOfTurnMs(),
        patience: this.#patience(),
      }),
    };
  }

  /**
   * Close a prewarmed recogniser that `#listen` will never consume (`stop()` or a failure before the
   * microphone opened). A rejected prewarm is swallowed here exactly like a closing error elsewhere —
   * `#listen` is the one place a prewarm's failure is reported, and only when it was waiting on it.
   */
  #discardPrewarm(): void {
    const prewarm = this.#prewarm;
    this.#prewarm = null;
    if (!prewarm) return;
    prewarm.promise.then(
      (recognizer) => {
        try {
          recognizer.close();
        } catch {
          // Closing must never throw into a key or gesture handler.
        }
      },
      () => {
        // Nobody is waiting on this promise any more; its rejection is not this mode's failure.
      },
    );
  }

  /** Keep a loaded recogniser, emptied, for the next listening of this conversation. */
  #park(recognizer: StreamingRecognizer, asked: Asked): void {
    if (recognizer.reset && this.active && !this.#parked) {
      try {
        emptied(recognizer);
        this.#parked = { asked, recognizer };
        return;
      } catch {
        // One that cannot be emptied is not kept.
      }
    }
    closeQuietly(recognizer);
  }

  /** The kept recogniser, unless the person changed their patience since: it ends turns by the old one. */
  #unpark(asked: Asked): StreamingRecognizer | null {
    const parked = this.#parked;
    this.#parked = null;
    if (!parked) return null;
    const same = parked.asked.endOfTurnMs === asked.endOfTurnMs && parked.asked.patience === asked.patience;
    if (same) return parked.recognizer;
    closeQuietly(parked.recognizer);
    return null;
  }

  /** Everything a conversation holds, given back: the microphone first, then the models. */
  #release(): void {
    this.#conversation++;
    this.#closeMicrophone();
    const parked = this.#parked;
    this.#parked = null;
    if (parked) closeQuietly(parked.recognizer);
    this.#closeEchoCancel();
    this.#releaseRefiner();
    this.#discardPrewarm();
    this.#waitSeconds = 0;
    this.#overheard = null;
    this.#cut = null;
  }

  /** Opens the engine's echo cancellation; `false` when a stop() came in meanwhile. Never throws. */
  async #openEchoCancel(generation: number): Promise<boolean> {
    const echoCancel = this.#opts.engine.echoCancel;
    if (!echoCancel || this.#echoCancelled) return true;
    let open = false;
    try {
      open = await echoCancel.open();
    } catch {
      // No echo cancellation is the half duplex this mode always had, not an error.
    }
    if (generation !== this.#generation) {
      if (open) closeQuietly(echoCancel);
      return false;
    }
    this.#echoCancelled = open;
    return true;
  }

  #closeEchoCancel(): void {
    if (!this.#echoCancelled) return;
    this.#echoCancelled = false;
    const echoCancel = this.#opts.engine.echoCancel;
    if (echoCancel) closeQuietly(echoCancel);
  }

  #acknowledge(): void {
    try {
      this.#opts.acknowledge?.(_('Mmh…'));
    } catch {
      // A failing voice must not cost the person their turn.
    }
  }

  /** A recogniser for the next utterance: reset in place when it can, else a new one. */
  async #freshRecognizer(
    old: StreamingRecognizer,
    endOfTurnMs: number,
    generation: number,
  ): Promise<StreamingRecognizer> {
    if (old.reset) {
      old.reset();
      return old;
    }
    const next = await this.#opts.engine.openRecognizer({ endOfTurnMs, patience: this.#patience() });
    // A stop() during the load already closed `old` and the source; `next` would leak.
    if (generation !== this.#generation) {
      try {
        next.close();
      } catch {
        // Same.
      }
      return next;
    }
    this.#recognizer = next;
    try {
      old.close();
    } catch {
      // Closing must never throw into the loop.
    }
    return next;
  }

  /** `keep`: only for the voice, so the recogniser stays loaded. */
  #closeMicrophone(keep = false): void {
    const source = this.#source;
    const recognizer = this.#recognizer;
    this.#source = null;
    this.#recognizer = null;
    try {
      source?.stop();
    } catch {
      // Closing must never throw into a key or gesture handler.
    }
    if (!recognizer) return;
    if (keep) this.#park(recognizer, this.#opened);
    else closeQuietly(recognizer);
  }

  #fail(error: unknown): void {
    this.#generation++;
    // What the person sees as heard: the held words and the unfinished ones.
    const heard = this.#state.kind === 'listening' ? this.#state.partial : this.#held;
    this.#held = '';
    this.#release();
    if (heard !== '') this.#opts.onLost?.(heard);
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

function closeQuietly(resource: { close(): void }): void {
  try {
    resource.close();
  } catch {
    // Closing must never throw into a key or gesture handler.
  }
}

/**
 * Forget everything heard. A reset alone clears the text but not the sound the model has not decoded
 * yet, which came back a second later as the start of the next utterance ("am Ende angekommen.").
 */
function emptied(recognizer: StreamingRecognizer): void {
  if (recognizer.discard) return recognizer.discard();
  recognizer.finish();
  recognizer.reset?.();
}

function rms(chunk: Float32Array): number {
  if (chunk.length === 0) return 0;
  let sum = 0;
  for (const value of chunk) sum += value * value;
  return Math.min(1, Math.sqrt(sum / chunk.length));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
