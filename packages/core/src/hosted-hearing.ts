/**
 * Hearing through a service (ADR 0069): a `StreamingRecognizer` whose words come over a socket, with the
 * recogniser on this device behind it.
 *
 * **The service decides when a turn ends.** Its committed text comes out as an endpoint of the source `turn`,
 * which `hands-free.ts` sends at once. Here is only what a remote recogniser needs besides: the answers come
 * later than the audio, the connection can fail, and what was said must survive that.
 *
 * - **What is not answered yet is kept** (`KEEP_SECONDS`) and said again to the next connection or to the local
 *   recogniser. Longer than that, the text so far stands and only the audio after it is heard again.
 * - **A stalled service is told from a silent person** by its signs of life: it is asked for one about every
 *   second. None for `STALL_MS` after a voice means that nobody is listening there.
 * - **A connection that was cut is opened again once**; one that fails soon after opening, or is refused, hands
 *   over to the local recogniser. When the service falls silent both begin at once, a new connection and the
 *   local model, and the first that is ready goes on. Later the service is tried every `RETRY_MS` and takes over
 *   in a quiet moment.
 * - **The choice is asked before everything that is sent.** Switched off in the middle of a conversation, the
 *   connection is closed and this device goes on; switched on again, the service comes back like a lost one.
 * - **Without a local recogniser** `accept` throws, and the conversation ends with the reason on screen.
 *
 * Time is counted in ticks of one timer: a main loop that stood still has not waited, its messages are
 * still to come.
 *
 * Nothing in here logs: audio and words are the person's.
 */

import { BARGE_IN_LEVEL, type BargeInOptions } from './barge-in.ts';
import { SpeechRefused } from './elevenlabs.ts';
import type { ConversationEngine, StreamingFrame, StreamingRecognizer } from './hands-free.ts';
import { _, fmt } from './i18n.ts';
import { DEFAULT_PATIENCE, joinFragments, type Patience } from './turn-end.ts';

/** What a message of the service means. `alive`: it is there and has nothing new. */
export type HearingEvent =
  | { readonly kind: 'alive' }
  | { readonly kind: 'partial'; readonly text: string }
  | { readonly kind: 'turn'; readonly text: string }
  /** `SpeechRefused`: asking again changes nothing. */
  | { readonly kind: 'failed'; readonly error: Error };

/** One vendor's protocol as plain functions: messages in and out as text. */
export interface HearingProtocol {
  /** The vendor's name, for a sentence. */
  readonly service: string;
  readonly sampleRate: number;
  /** Throws `SpeechRefused` when the key cannot be one. */
  request(
    key: string | null,
    options: { readonly patience: Patience; readonly language?: string | undefined },
  ): { readonly url: string; readonly headers: Readonly<Record<string, string>> };
  /** `commit`: the utterance ends with this audio, whatever the service thinks. */
  audio(samples: Float32Array, commit?: boolean): string;
  read(message: string): HearingEvent;
  /** The silence after which the service ends a turn however it sounds. */
  silenceMs(patience: Patience): number;
}

export interface HearingSocket {
  send(message: string): void;
  /** Idempotent. No handler is called after it. */
  close(): void;
}

/** Opens the connection; `closed` also when it never opened. */
export type OpenHearingSocket = (
  request: { readonly url: string; readonly headers: Readonly<Record<string, string>> },
  on: { open(): void; message(text: string): void; closed(): void },
) => HearingSocket;

export interface HostedHearingOptions {
  readonly protocol: HearingProtocol;
  readonly key: () => Promise<string | null>;
  readonly open: OpenHearingSocket;
  /** The person wants the service and the chat may use it. `false` from now on: nothing is sent any more. */
  readonly chosen: () => boolean;
  readonly patience: Patience;
  /** ISO 639-1. Absent: the service finds out. */
  readonly language?: string | undefined;
  /** The recogniser on this device; `null` when there is none. Asked only when the service failed. */
  readonly local: () => Promise<(() => Promise<StreamingRecognizer>) | null>;
  /** One sentence per failure. */
  readonly onNotice?: (message: string) => void;
  /** `service` changed. */
  readonly onChange?: () => void;
  /** Calls `tick` every `HEARING_TICK_MS` until the function it gives back is called. Default: a timer. */
  readonly clock?: (tick: () => void) => () => void;
}

export const HEARING_TICK_MS = 250;
/** No sign of life for this long after a voice: nobody is listening there. */
export const STALL_MS = 2500;
/** A new connection writes nothing down during its first two seconds of audio. */
const FIRST_WORDS_MS = 3500;
/** But it greets at once. */
const GREETING_MS = 1500;
const CONNECT_MS = 2500;
/** A connection that lived this long had worked: its loss is a loss, not a refusal. */
const WORKED_MS = 5000;
/** While a local recogniser stands in, the service is tried again this often. */
const RETRY_MS = 60_000;
/** The service closes a connection that says nothing for 15 s. */
const IDLE_MS = 5000;
/** Text that stands still this much longer than the service's own silence is a turn all the same. */
const OVERDUE_MS = 2000;
/** Audio kept of an utterance that is not answered yet. */
export const KEEP_SECONDS = 15;
/** Audio kept from before a voice, and from before the end of a turn arrived. */
const LEAD_SECONDS = 2;
const AFTER_TURN_SECONDS = 0.3;
/** One message. The service wants 0.1 to 1 s. */
const PIECE_SECONDS = 0.1;
const REPLAY_PIECE_SECONDS = 0.5;
/** Chunks the local recogniser is fed per chunk heard, until it has caught up. */
const CATCH_UP = 5;
/** Quiet before the service takes over again. */
const SWAP_QUIET_SECONDS = 0.5;

/** What a service needs to hear before it counts as the person talking over Lotsman. */
const TALKING_OVER: BargeInOptions = { speechMs: 800, words: 2 };

interface Link {
  socket: HearingSocket | null;
  open: boolean;
  /** It has said anything; it has written something down. */
  greeted: boolean;
  hears: boolean;
  age: number;
}

export class HostedRecognizer implements StreamingRecognizer {
  readonly #opts: HostedHearingOptions;
  readonly #stopClock: () => void;
  #link: Link | null = null;
  #local: StreamingRecognizer | null = null;
  /** The local recogniser is asked for or loads; counted, so that one overtaken by the service is closed. */
  #handing = false;
  #handovers = 0;
  /** While the local one hears: the next try of the service, and the time until it. */
  #probe: Link | null = null;
  #retryIn = 0;
  #failed: Error | null = null;
  #closed = false;

  /** Ended by the service and not taken yet, and what it is at now. */
  #committed = '';
  #partial = '';
  /** `#partial` is from a connection that is gone; the audio is being heard again. */
  #stale = false;
  /** Commits of ours without an answer: `taken` has gone out already, `null` is to be forgotten. */
  #asked: Array<{ readonly taken: string | null; age: number }> = [];

  /** Audio nobody has answered for, and the part of it that came after the last text. */
  #audio: Float32Array[] = [];
  #samples = 0;
  #sinceText = 0;
  #cut = false;
  #outbox: Float32Array[] = [];
  #outboxSamples = 0;
  /** A voice was in `#audio`. */
  #voiced = false;
  #quietSamples = 0;

  /** Since a voice without a sign of life; since the text changed; since something was sent. */
  #unanswered: number | null = null;
  #still = 0;
  #idle = 0;
  #strikes = 0;

  constructor(options: HostedHearingOptions) {
    this.#opts = options;
    this.#stopClock = (options.clock ?? everyTick)(() => this.#tick());
    this.#link = this.#connect();
  }

  get service(): string | undefined {
    const hears = this.#local === null && !this.#handing && this.#failed === null;
    return hears ? this.#opts.protocol.service : undefined;
  }

  get bargeIn(): BargeInOptions | undefined {
    return this.#local === null ? TALKING_OVER : undefined;
  }

  accept(samples: Float32Array): StreamingFrame {
    if (this.#failed) throw this.#failed;
    this.#withdraw();
    const loud = level(samples) >= BARGE_IN_LEVEL;
    this.#quietSamples = loud ? 0 : this.#quietSamples + samples.length;
    this.#keep(samples, loud);
    if (this.#local) return this.#hearLocally(this.#local);
    if (loud && this.#link?.open) this.#unanswered ??= 0;
    if (this.#link?.open) {
      this.#outbox.push(samples);
      this.#outboxSamples += samples.length;
      if (this.#outboxSamples >= this.#opts.protocol.sampleRate * PIECE_SECONDS) this.#flush();
    }
    return this.#frame();
  }

  finish(): { readonly text: string } {
    const local = this.#local;
    if (!local) return { text: this.#text() };
    for (const chunk of this.#takeAudio()) local.accept(chunk);
    const heard = local.finish().text.trim();
    if (heard !== '') this.#partial = '';
    return { text: joinFragments(this.#text(), heard) };
  }

  /** The text so far has been taken. What the service still adds to it opens the next utterance. */
  reset(): void {
    const taken = this.#partial;
    const replaying = this.#stale;
    this.#clearText();
    if (this.#local) this.#local.reset?.();
    else if (replaying) this.#dropAudio();
    else if (taken !== '') this.#commit(taken);
  }

  /** Forget everything heard, also what the service has not written down yet. */
  discard(): void {
    const something = this.#partial !== '' || this.#voiced;
    this.#clearText();
    if (this.#local) {
      this.#dropAudio();
      this.#local.finish();
      this.#local.reset?.();
    } else if (something && this.#link?.open) this.#commit(null);
    else this.#dropAudio();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopClock();
    for (const link of [this.#link, this.#probe]) link?.socket?.close();
    this.#link = null;
    this.#probe = null;
    this.#local?.close();
    this.#local = null;
    this.#dropAudio();
    this.#clearText();
  }

  // ── What was heard ────────────────────────────────────────────────────────────────────────────

  #text(): string {
    return joinFragments(this.#committed, this.#partial);
  }

  /** The endpoint stays until it is taken: over Lotsman's voice nobody looks at it. */
  #frame(): StreamingFrame {
    const endpoint = this.#committed !== '' && this.#partial === '';
    return { text: this.#text(), endpoint, ...(endpoint ? { endpointSource: 'turn' as const } : {}) };
  }

  #clearText(): void {
    this.#committed = '';
    this.#partial = '';
    this.#stale = false;
    this.#still = 0;
  }

  #hearLocally(local: StreamingRecognizer): StreamingFrame {
    let frame: StreamingFrame | null = null;
    for (let i = 0; i < CATCH_UP && this.#audio.length > 0 && frame?.endpoint !== true; i++) {
      const chunk = this.#audio.shift()!;
      this.#samples -= chunk.length;
      frame = local.accept(chunk);
    }
    const caughtUp = this.#audio.length === 0;
    const heard = frame?.text.trim() ?? '';
    if (heard !== '' && this.#stale) {
      this.#partial = '';
      this.#stale = false;
    }
    if (heard === '' && this.#partial === '' && this.#committed === '') this.#swapBack(caughtUp);
    if (this.#partial !== '' || (this.#committed !== '' && heard === '')) return this.#frame();
    return { ...(frame ?? { endpoint: false }), text: joinFragments(this.#committed, heard) };
  }

  /** `partial` and `turn` of the connection in use. */
  #heard(event: { readonly kind: 'partial' | 'turn'; readonly text: string }): void {
    const text = event.text.trim();
    if (this.#asked.length > 0) {
      if (event.kind === 'partial') return;
      const taken = this.#asked.shift()?.taken ?? null;
      if (taken !== null) this.#committed = joinFragments(this.#committed, wordsAfter(taken, text));
      return;
    }
    if (event.kind === 'turn') {
      // A turn without words takes back a partial, but not the words of a connection that was lost.
      if (text !== '' || !this.#stale) this.#partial = '';
      if (text !== '') {
        this.#committed = joinFragments(this.#committed, text);
        this.#stale = false;
        this.#strikes = 0;
      }
      this.#dropAudio(AFTER_TURN_SECONDS);
      this.#still = 0;
    } else if (text !== '' && (text !== this.#partial || this.#stale)) {
      this.#partial = text;
      this.#stale = false;
      this.#sinceText = 0;
      this.#still = 0;
    }
  }

  // ── Audio ─────────────────────────────────────────────────────────────────────────────────────

  #keep(samples: Float32Array, loud: boolean): void {
    this.#audio.push(samples);
    this.#samples += samples.length;
    this.#sinceText += samples.length;
    if (loud) this.#voiced = true;
    if (this.#local) return;
    const quiet = !this.#voiced && this.#partial === '';
    // Nobody hears now: what comes in until somebody does is kept as well.
    const keep = this.#link?.open ? KEEP_SECONDS : 2 * KEEP_SECONDS;
    const most = (quiet ? LEAD_SECONDS : keep) * this.#opts.protocol.sampleRate;
    if (this.#samples > most && !quiet) this.#cut = true;
    this.#trim(most);
  }

  #trim(samples: number): void {
    while (this.#audio.length > 0 && this.#samples > samples) this.#samples -= this.#audio.shift()!.length;
  }

  #dropAudio(keepSeconds = 0): void {
    this.#trim(keepSeconds * this.#opts.protocol.sampleRate);
    this.#voiced = false;
    this.#cut = false;
    this.#sinceText = this.#samples;
  }

  #takeAudio(): Float32Array[] {
    const audio = this.#audio;
    this.#audio = [];
    this.#samples = 0;
    return audio;
  }

  #flush(commit = false): void {
    const link = this.#link;
    const samples = joined(this.#outbox, this.#outboxSamples);
    this.#outbox = [];
    this.#outboxSamples = 0;
    if (!link?.open || !link.socket || (samples.length === 0 && !commit)) return;
    this.#idle = 0;
    // A commit without audio is in no document: it gets a moment of silence.
    this.#send(link, samples.length > 0 ? samples : this.#silence(), commit);
  }

  /** The only way out for audio. */
  #send(link: Link, samples: Float32Array, commit = false): void {
    if (this.#opts.chosen()) link.socket?.send(this.#opts.protocol.audio(samples, commit));
  }

  #silence(): Float32Array {
    return new Float32Array(Math.round(this.#opts.protocol.sampleRate * PIECE_SECONDS));
  }

  #commit(taken: string | null): void {
    this.#flush(true);
    this.#asked.push({ taken, age: 0 });
    this.#dropAudio();
  }

  // ── The connection ────────────────────────────────────────────────────────────────────────────

  #connect(): Link {
    const { protocol, key, open, patience, language } = this.#opts;
    const link: Link = { socket: null, open: false, greeted: false, hears: false, age: 0 };
    const current = (): boolean =>
      !this.#closed && this.#opts.chosen() && (link === this.#link || link === this.#probe);
    void (async () => {
      try {
        // A keyring that fails has no key to give; its own words are not for the screen.
        const request = protocol.request(await key().catch(() => null), { patience, language });
        if (!current()) return;
        const socket = open(request, {
          open: () => {
            if (!current()) return;
            link.open = true;
            link.age = 0;
            if (link === this.#link) this.#replay(link);
          },
          message: (text) => {
            if (current()) this.#message(link, text);
          },
          closed: () => {
            if (current()) this.#lost(link, this.#unreachable());
          },
        });
        link.socket = socket;
        if (!current()) socket.close();
      } catch (error) {
        if (current()) this.#lost(link, error instanceof SpeechRefused ? error : this.#unreachable());
      }
    })();
    return link;
  }

  #unreachable(): Error {
    return new Error(fmt(_('{service} cannot be reached'), { service: this.#opts.protocol.service }));
  }

  #mute(): Error {
    return new Error(fmt(_('{service} does not answer'), { service: this.#opts.protocol.service }));
  }

  #message(link: Link, text: string): void {
    const event = this.#opts.protocol.read(text);
    link.greeted = true;
    if (event.kind === 'failed') return this.#lost(link, event.error);
    if (link === this.#probe && this.#handing) this.#overtake(link);
    if (link !== this.#link) return;
    this.#unanswered = null;
    if (event.kind === 'alive') return;
    link.hears = true;
    this.#heard(event);
  }

  /** Everything kept, to a connection that has heard nothing yet. */
  #replay(link: Link): void {
    // One that is not open yet gets it when it is.
    if (!link.open) return;
    this.#outbox = [];
    this.#outboxSamples = 0;
    const { protocol } = this.#opts;
    const all = joined(this.#audio, this.#samples);
    const piece = Math.round(protocol.sampleRate * REPLAY_PIECE_SECONDS);
    for (let from = 0; from < all.length; from += piece) this.#send(link, all.subarray(from, from + piece));
    this.#idle = 0;
    if (this.#voiced) this.#unanswered = 0;
  }

  /** The service is not wanted any more: its connections end, and this device hears the rest. */
  #withdraw(): void {
    if (this.#opts.chosen()) return;
    this.#probe?.socket?.close();
    this.#probe = null;
    if (this.#link)
      this.#lost(
        this.#link,
        new SpeechRefused(fmt(_('{service} is switched off'), { service: this.#opts.protocol.service })),
      );
  }

  /** The service is back before the local recogniser is there. */
  #overtake(link: Link): void {
    this.#handovers++;
    this.#handing = false;
    this.#probe = null;
    this.#link = link;
    this.#replay(link);
    this.#opts.onChange?.();
  }

  #lost(link: Link, error: Error, silent = false): void {
    link.socket?.close();
    if (link === this.#probe) {
      this.#probe = null;
      this.#retryIn = RETRY_MS;
      return;
    }
    this.#link = null;
    this.#asked = [];
    this.#still = 0;
    this.#unanswered = null;
    this.#outbox = [];
    this.#outboxSamples = 0;
    if (this.#partial !== '') {
      if (this.#cut) {
        // Too long to hear again as a whole: the text stands, and the audio after it is heard again.
        this.#committed = this.#text();
        this.#partial = '';
        this.#trim(this.#sinceText);
      } else this.#stale = true;
    }
    this.#strikes = link.open && link.age >= WORKED_MS ? 1 : this.#strikes + 1;
    const again = !(error instanceof SpeechRefused) && this.#strikes < 2;
    if (!again || silent) void this.#handOver(error, again);
    else this.#link = this.#connect();
  }

  /** `again`: the service gets another chance meanwhile. */
  async #handOver(error: Error, again: boolean): Promise<void> {
    const mine = ++this.#handovers;
    const over = (): boolean => this.#closed || mine !== this.#handovers;
    this.#handing = true;
    this.#retryIn = RETRY_MS;
    if (again) this.#probe = this.#connect();
    this.#opts.onChange?.();
    const tell = (): void =>
      this.#opts.onNotice?.(fmt(_('This device listens now: {reason}.'), { reason: error.message }));
    let why = error.message;
    try {
      const load = await this.#opts.local();
      if (over()) return;
      if (load) {
        // Loading takes seconds on a phone. Said at once where nothing else can come of it.
        if (!again) tell();
        const local = await load();
        if (over()) return local.close();
        if (again) tell();
        this.#local = local;
        this.#handing = false;
        this.#strikes = 0;
        this.#opts.onChange?.();
        return;
      }
    } catch (failure) {
      why = `${why}; ${failure instanceof Error ? failure.message : String(failure)}`;
    }
    if (over()) return;
    if (this.#probe) return this.#overtake(this.#probe);
    this.#handing = false;
    this.#failed = new Error(
      fmt(_('Lotsman cannot hear you: {reason}. Your last words may be missing.'), { reason: why }),
    );
    this.#opts.onChange?.();
  }

  /** The service is back and nobody is speaking. */
  #swapBack(caughtUp: boolean): void {
    const link = this.#probe;
    if (!link?.greeted || !caughtUp) return;
    if (this.#quietSamples < this.#opts.protocol.sampleRate * SWAP_QUIET_SECONDS) return;
    this.#local?.close();
    this.#local = null;
    this.#probe = null;
    this.#link = link;
    this.#dropAudio();
    this.#opts.onChange?.();
  }

  #tick(): void {
    const ms = HEARING_TICK_MS;
    if (this.#closed || this.#failed) return;
    this.#withdraw();
    for (const link of [this.#link, this.#probe]) {
      if (!link) continue;
      link.age += ms;
      if (!link.open && link.age >= CONNECT_MS) this.#lost(link, this.#unreachable());
      else if (link.open && !link.greeted && link.age >= GREETING_MS) this.#lost(link, this.#mute(), true);
    }
    const hears = this.#link?.open === true || (this.#local !== null && this.#audio.length === 0);
    if (this.#partial !== '' && hears) this.#still += ms;
    if (this.#still >= this.#opts.protocol.silenceMs(this.#opts.patience) + OVERDUE_MS) this.#overdue();
    if (this.#local && !this.#handing && !this.#probe && this.#opts.chosen()) {
      this.#retryIn -= ms;
      if (this.#retryIn <= 0) this.#probe = this.#connect();
    }
    const link = this.#link ?? this.#probe;
    if (!link?.open) return;
    this.#idle += ms;
    if (this.#idle >= IDLE_MS) {
      // Silence made here, not from the microphone: that may be closed.
      this.#idle = 0;
      this.#send(link, this.#silence());
    }
    if (link !== this.#link) return;
    for (const asked of this.#asked) asked.age += ms;
    if (this.#unanswered !== null) this.#unanswered += ms;
    const limit = link.hears ? STALL_MS : FIRST_WORDS_MS;
    const waited = Math.max(this.#asked[0]?.age ?? 0, this.#unanswered ?? 0);
    if (waited >= limit) this.#lost(link, this.#mute(), true);
  }

  /** The text stands still and nobody ended the turn: it is one. */
  #overdue(): void {
    const text = this.#text();
    const taken = this.#stale ? null : this.#partial;
    this.#clearText();
    this.#committed = text;
    if (!this.#local) this.#commit(taken);
  }
}

/**
 * `local` with a service in front of it: a host's engine as it is, and for one conversation (`bind`) the service
 * while `chosen` says so and the chat's `voice` policy allows one. The microphone and the echo canceller are the
 * same. This device's model is asked for only when the service has failed.
 */
export function hostedConversationEngine(
  local: ConversationEngine,
  options: Pick<HostedHearingOptions, 'protocol' | 'key' | 'open' | 'chosen' | 'clock'> & {
    readonly language?: () => string | undefined;
  },
): ConversationEngine {
  const { chosen, language, ...service } = options;
  return {
    ...local,
    bind: ({ voice, onNotice, onChange }) => {
      const remote = (): boolean => chosen() && (voice === null || voice === 'any');
      return {
        ...local,
        availability: async () => (remote() ? { kind: 'ready', local: false } : local.availability()),
        openRecognizer: async (how) =>
          remote()
            ? new HostedRecognizer({
                ...service,
                chosen: remote,
                patience: how.patience ?? DEFAULT_PATIENCE,
                language: language?.(),
                local: async () =>
                  (await local.availability()).kind === 'ready' ? () => local.openRecognizer(how) : null,
                ...(onNotice ? { onNotice } : {}),
                ...(onChange ? { onChange } : {}),
              })
            : local.openRecognizer(how),
      };
    },
  };
}

const everyTick = (tick: () => void): (() => void) => {
  const timer = setInterval(tick, HEARING_TICK_MS);
  return () => clearInterval(timer);
};

const normal = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word !== '');

/**
 * What `whole` has after the words of `taken`, in its own spelling; `''` when the two do not line up: a word
 * lost is better than a sentence sent twice.
 */
export function wordsAfter(taken: string, whole: string): string {
  const before = normal(taken);
  const words = whole.split(/\s+/).filter((word) => normal(word).length > 0);
  const last = words[before.length - 1];
  if (words.length <= before.length || last === undefined || normal(last)[0] !== before[before.length - 1])
    return '';
  return words.slice(before.length).join(' ');
}

function joined(chunks: readonly Float32Array[], samples: number): Float32Array {
  const all = new Float32Array(samples);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

function level(chunk: Float32Array): number {
  let sum = 0;
  for (const value of chunk) sum += value * value;
  return chunk.length === 0 ? 0 : Math.sqrt(sum / chunk.length);
}
