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
 * - **A stalled service is told from a silent person** by its signs of life, where it has any: none for `STALL_MS`
 *   after a voice means that nobody is listening there. One without them is judged by its words: a voice that
 *   goes on and on with nothing written down.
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
import type { ConversationEngine, StreamingFrame, StreamingRecognizer } from './hands-free.ts';
import {
  notReached,
  type HearingEnd,
  type HearingEvent,
  type HearingHow,
  type HearingProtocol,
  type HearingTalk,
} from './hearing-protocol.ts';
import { _, fmt } from './i18n.ts';
import {
  SpeechRefused,
  type SpeechAccess,
  type SpeechAccessSource,
  type SpeechVendor,
} from './speech-vendor.ts';
import { DEFAULT_PATIENCE, joinFragments, type Patience } from './turn-end.ts';

export interface HearingSocket {
  send(message: string): void;
  /** Idempotent. No handler is called after it. */
  close(): void;
}

/** Opens the connection; `closed` also when it never opened. */
export type OpenHearingSocket = (
  request: { readonly url: string; readonly headers: Readonly<Record<string, string>> },
  on: { open(): void; message(text: string): void; closed(end: HearingEnd): void },
) => HearingSocket;

export interface HostedHearingOptions {
  readonly protocol: HearingProtocol;
  /** Asked before every connection. */
  readonly access: () => Promise<SpeechAccess>;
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
/** A voice this long without a word, from a service that gives no signs of life. Noise can look the same. */
const NOTHING_SECONDS = 5;
/** In the middle of a sentence this much is enough, and `STALL_MS` without an answer to it. */
const UNHEARD_SECONDS = 0.5;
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
  /** Its messages; there as soon as it is open. */
  talk: HearingTalk | null;
  /** Connected, and takes audio. */
  open: boolean;
  /** What was taken of an utterance that is still open there, from a service that cannot end one. */
  taken: string | null;
  /** Since the end of a turn whose last words are missing; `null`: none is. */
  ending: number | null;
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
  /** Samples of a voice since anything was said by the service. */
  #wordless = 0;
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
    if (loud && this.#link?.open) {
      this.#unanswered ??= 0;
      this.#wordless += samples.length;
    }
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
    else if (taken !== '') this.#cutAt(taken);
  }

  /** Forget everything heard, also what the service has not written down yet. */
  discard(): void {
    const something = this.#partial !== '' || this.#voiced;
    this.#clearText();
    if (this.#local) {
      this.#dropAudio();
      this.#local.finish();
      this.#local.reset?.();
    } else if (something && this.#link) this.#cutAt(null);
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
    let text = event.text.trim();
    const before = this.#link?.taken ?? null;
    if (before !== null) text = wordsAfter(before, text);
    if (this.#link && event.kind === 'turn') this.#link.taken = null;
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

  /** What waits goes out, as `say` puts it; nothing waits: nothing, or a moment of silence where `say` is given. */
  #flush(say?: (samples: Float32Array) => readonly string[]): void {
    const link = this.#link;
    const samples = joined(this.#outbox, this.#outboxSamples);
    this.#outbox = [];
    this.#outboxSamples = 0;
    if (!link?.open || (samples.length === 0 && !say)) return;
    this.#idle = 0;
    // An end without audio is in no document.
    if (say) this.#send(link, say(samples.length > 0 ? samples : this.#silence()));
    else this.#sendAudio(link, samples);
  }

  #sendAudio(link: Link, samples: Float32Array): void {
    if (link.talk) this.#send(link, [link.talk.audio(samples)]);
  }

  /** The only way out. */
  #send(link: Link, messages: readonly string[]): void {
    if (this.#opts.chosen()) for (const message of messages) link.socket?.send(message);
  }

  #silence(): Float32Array {
    return new Float32Array(Math.round(this.#opts.protocol.sampleRate * PIECE_SECONDS));
  }

  /**
   * The utterance ends here: `taken` of it has gone out, `null` is to be forgotten. A service without a message
   * for it goes on with the same turn: what was taken is taken off its next words, and to forget, it is left.
   */
  #cutAt(taken: string | null): void {
    const link = this.#link;
    const cut = link?.talk?.cut;
    if (link?.open && cut) {
      this.#flush((samples) => cut(samples));
      this.#asked.push({ taken, age: 0 });
    } else if (link && taken !== null) {
      this.#flush();
      link.taken = joinFragments(link.taken ?? '', taken);
    } else if (link?.open) {
      link.socket?.close();
      this.#link = this.#connect();
    }
    this.#dropAudio();
  }

  // ── The connection ────────────────────────────────────────────────────────────────────────────

  #connect(): Link {
    const { protocol, access, open, patience, language } = this.#opts;
    const link: Link = {
      socket: null,
      talk: null,
      open: false,
      taken: null,
      ending: null,
      greeted: false,
      hears: false,
      age: 0,
    };
    const current = (): boolean =>
      !this.#closed && this.#opts.chosen() && (link === this.#link || link === this.#probe);
    void (async () => {
      try {
        const { headers, project } = await access();
        if (!current()) return;
        const how: HearingHow = { patience, language, project };
        const talk = protocol.talk(how);
        const socket = open(
          { url: protocol.address(how), headers },
          {
            open: () => {
              if (!current()) return;
              link.talk = talk;
              link.age = 0;
              this.#send(link, talk.open());
              if (!talk.waits) this.#opened(link);
            },
            message: (text) => {
              if (current()) this.#message(link, text);
            },
            closed: (end) => {
              if (current()) this.#lost(link, protocol.ended(end));
            },
          },
        );
        link.socket = socket;
        if (!current()) socket.close();
      } catch (error) {
        // Whatever else went wrong has words of its own, which are not for the screen.
        if (current())
          this.#lost(link, error instanceof SpeechRefused ? error : notReached(protocol.service));
      }
    })();
    return link;
  }

  /** It takes audio now. */
  #opened(link: Link): void {
    link.open = true;
    if (!this.#opts.protocol.greets) this.#answered(link);
    if (link === this.#link && !this.#closed) this.#replay(link);
  }

  /** It is there: the first that is goes on. */
  #answered(link: Link): void {
    link.greeted = true;
    if (link === this.#probe && this.#handing) this.#overtake(link);
  }

  #mute(): Error {
    return new Error(fmt(_('{service} does not answer'), { service: this.#opts.protocol.service }));
  }

  #message(link: Link, text: string): void {
    for (const event of link.talk?.read(text) ?? []) {
      // An event before this one may have ended the connection.
      if (link !== this.#link && link !== this.#probe) return;
      this.#take(link, event);
    }
  }

  #take(link: Link, event: HearingEvent): void {
    if (event.kind === 'failed') return this.#lost(link, event.error);
    if (event.kind === 'answer') return this.#send(link, [event.message]);
    this.#answered(link);
    if (event.kind === 'ready') return this.#opened(link);
    if (link !== this.#link) return;
    this.#unanswered = null;
    this.#wordless = 0;
    if (event.kind === 'ending') link.ending = 0;
    if (event.kind === 'turn') link.ending = null;
    if (event.kind !== 'partial' && event.kind !== 'turn') return;
    link.hears = true;
    if (this.#handing) this.#goesOn();
    this.#heard(event);
  }

  /** Everything kept, to a connection that has heard nothing yet. */
  #replay(link: Link): void {
    // One that is not open yet gets it when it is.
    if (!link.open) return;
    this.#wordless = 0;
    this.#outbox = [];
    this.#outboxSamples = 0;
    const { protocol } = this.#opts;
    const all = joined(this.#audio, this.#samples);
    const piece = Math.round(protocol.sampleRate * REPLAY_PIECE_SECONDS);
    for (let from = 0; from < all.length; from += piece)
      this.#sendAudio(link, all.subarray(from, from + piece));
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
    this.#probe = null;
    this.#link = link;
    this.#replay(link);
    this.#goesOn();
  }

  /** The service hears after all: the local recogniser is not needed. */
  #goesOn(): void {
    this.#handovers++;
    this.#handing = false;
    this.#opts.onChange?.();
  }

  /** `how`: it said nothing any more; or nothing at all, which noise can look like. */
  #lost(link: Link, error: Error, how: 'ended' | 'silent' | 'wordless' = 'ended'): void {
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
    this.#wordless = 0;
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
    // The local recogniser is on its way already.
    if (this.#handing) return;
    const worked = link.open && link.age >= WORKED_MS && how !== 'wordless';
    this.#strikes = worked ? 1 : this.#strikes + 1;
    const again = !(error instanceof SpeechRefused) && this.#strikes < 2;
    if (!again || how === 'silent') void this.#handOver(error, again);
    else this.#link = this.#connect();
  }

  /**
   * `again`: the service gets another chance meanwhile. One that greets is back when it does. Another has to hear
   * first, so it is given everything at once, and is back with its first word.
   */
  async #handOver(error: Error, again: boolean): Promise<void> {
    const mine = ++this.#handovers;
    const over = (): boolean => this.#closed || mine !== this.#handovers;
    this.#handing = true;
    this.#retryIn = RETRY_MS;
    if (again && this.#opts.protocol.greets) this.#probe = this.#connect();
    else if (again) this.#link = this.#connect();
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
        this.#link?.socket?.close();
        this.#link = null;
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
    if (this.#link) return this.#goesOn();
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
      if (!link.talk && link.age >= CONNECT_MS) this.#lost(link, notReached(this.#opts.protocol.service));
      else if (link.talk && !link.greeted && link.age >= GREETING_MS)
        this.#lost(link, this.#mute(), 'silent');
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
      this.#sendAudio(link, this.#silence());
    }
    if (link !== this.#link) return;
    for (const asked of this.#asked) asked.age += ms;
    if (link.ending !== null) link.ending += ms;
    const missing = Math.max(this.#asked[0]?.age ?? 0, link.ending ?? 0);
    const { late, lateMs = Infinity } = link.talk ?? {};
    if (late && missing >= lateMs) for (const event of late()) this.#take(link, event);
    if (link !== this.#link) return;
    if (this.#opts.protocol.signsOfLife) {
      if (this.#unanswered !== null) this.#unanswered += ms;
      const limit = link.hears ? STALL_MS : FIRST_WORDS_MS;
      const waited = Math.max(this.#asked[0]?.age ?? 0, this.#unanswered ?? 0);
      if (waited >= limit) this.#lost(link, this.#mute(), 'silent');
    } else if (this.#voice() >= NOTHING_SECONDS) this.#lost(link, this.#mute(), 'wordless');
    else if (
      this.#partial !== '' &&
      this.#still >= STALL_MS &&
      // `#stale`: the sentence was said to it again, and it has not written down a word of it.
      (this.#stale || this.#voice() >= UNHEARD_SECONDS)
    )
      this.#lost(link, this.#mute(), 'silent');
  }

  /** Seconds of a voice since the service last said anything. */
  #voice(): number {
    return this.#wordless / this.#opts.protocol.sampleRate;
  }

  /** The text stands still and nobody ended the turn: it is one. */
  #overdue(): void {
    const text = this.#text();
    const taken = this.#stale ? null : this.#partial;
    this.#clearText();
    this.#committed = text;
    if (!this.#local) this.#cutAt(taken);
  }
}

/**
 * `local` with a service in front of it: a host's engine as it is, and for one conversation (`bind`) the service
 * that `chosen` names, while the chat's `voice` policy allows one. The microphone and the echo canceller are the
 * same. **Only that one is ever asked**: when it fails, or another is chosen meanwhile, this device goes on.
 */
export function hostedConversationEngine<V extends SpeechVendor>(
  local: ConversationEngine,
  options: Pick<HostedHearingOptions, 'open' | 'clock'> & {
    /** `null`: this device. */
    readonly chosen: () => V | null;
    readonly protocol: (vendor: V) => HearingProtocol;
    readonly access: SpeechAccessSource<V>;
    readonly language?: () => string | undefined;
  },
): ConversationEngine {
  const { chosen, protocol, access, language, ...service } = options;
  return {
    ...local,
    bind: ({ voice, onNotice, onChange }) => {
      const remote = (): V | null => (voice === null || voice === 'any' ? chosen() : null);
      return {
        ...local,
        availability: async () => (remote() ? { kind: 'ready', local: false } : local.availability()),
        openRecognizer: async (how) => {
          const vendor = remote();
          if (vendor === null) return local.openRecognizer(how);
          return new HostedRecognizer({
            ...service,
            protocol: protocol(vendor),
            access: () => access(vendor),
            chosen: () => remote() === vendor,
            patience: how.patience ?? DEFAULT_PATIENCE,
            language: language?.(),
            local: async () =>
              (await local.availability()).kind === 'ready' ? () => local.openRecognizer(how) : null,
            ...(onNotice ? { onNotice } : {}),
            ...(onChange ? { onChange } : {}),
          });
        },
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
