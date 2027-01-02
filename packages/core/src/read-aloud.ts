/**
 * Reading a streamed agent reply aloud, sentence by sentence — ADR 0009 points 11 and 12, the first
 * half of conversation mode: lotsman speaks, nobody listens yet.
 *
 * The engine is the host's: a minimal structural type shaped like the W3C `speechSynthesis`, so a
 * browser passes `window.speechSynthesis`, a GNOME app passes `@gjsify/speech-synthesis`, and a test
 * passes a fake that records what it was told to say. Core imports none of the three.
 *
 * ```ts
 * const aloud = readAloud({ engine: { synthesis, utterance: (text) => new SpeechSynthesisUtterance(text) } });
 * aloud.setEnabled(true);
 * for await (const delta of agentMessageChunks) aloud.feed(delta);
 * aloud.end();
 * ```
 *
 * **No queue of its own.** `speak()` appends to the engine's queue and `cancel()` empties it, so
 * stopping is `cancel()` plus a fresh chunker — which also drops the half-built sentence that has not
 * been spoken yet. Nothing here waits for an utterance to finish; the engine keeps the order.
 *
 * **`off` is the only policy this can enforce.** `readAloudOffered` hides the feature when the
 * effective `voice` policy says `off`. Whether a given engine is local or cloud cannot be read off a
 * `speechSynthesis`-shaped object, so `local-only` is the host's promise when it picks the engine, not
 * a check made here.
 *
 * Pure and platform-free like `speakable.ts` and `sentence-chunker.ts`, whose cleaning it inherits:
 * the chunker already drops code blocks and tables, so what reaches `speak()` is what a person would
 * say.
 */

import { ECHO_NET_SENTENCES } from './echo-net.ts';
import { sentenceChunker, type SentenceChunker, type SentenceChunkerOptions } from './sentence-chunker.ts';
import type { VoicePolicy } from './voice-policy.ts';
import type { VoiceSetup } from './voice-setup.ts';
import { withoutVoiceTags, type VoiceTags } from './voice-tags.ts';
import type { WaitingPhrases } from './waiting-phrases.ts';

/** The part of `SpeechSynthesisUtterance` this needs: the text that will be spoken. */
export interface SpeechUtteranceLike {
  readonly text: string;
  /**
   * Set by `ReadAloud.line` and called by an engine that could not say it (the spec's `error` event). An
   * engine that never calls it is taken at its word.
   */
  onerror?: ((event: never) => unknown) | null;
}

/** The part of `speechSynthesis` this needs. `speak` queues, `cancel` empties the queue. */
export interface SpeechSynthesisLike {
  speak(utterance: SpeechUtteranceLike): void;
  cancel(): void;
  readonly speaking: boolean;
  /** Utterances waiting behind the one being spoken (the spec's `pending`). Absent: only `speaking` counts. */
  readonly pending?: boolean;
}

/**
 * A host's speech engine: the synthesiser plus a way to make an utterance for it.
 *
 * The factory exists because `SpeechSynthesisUtterance` is a class and a class cannot be called
 * without `new`. One line on the host's side — `(text) => new SpeechSynthesisUtterance(text)` — and
 * core needs no runtime branch over how the utterance is built.
 */
export interface SpeechEngine {
  readonly synthesis: SpeechSynthesisLike;
  readonly utterance: (text: string) => SpeechUtteranceLike;
  /**
   * An engine for one chat, which knows its `voice` policy and where its notices go. Absent: the engine
   * is used as it is. A host whose engine may leave the machine (`hostedSpeechEngine`) implements it, so
   * `local-only` is checked by the engine instead of being the host's promise.
   */
  readonly bind?: (context: SpeechBinding) => SpeechEngine;
  /**
   * Load the voice, without a sound and in the background, so the first answer does not wait for it
   * (about 2 s, ADR 0061). Called when a conversation starts and after each `cancel()` in it; must not
   * throw. Absent: the voice loads with its first sentence.
   */
  readonly prepare?: () => void;
  /** The conversation is over and nothing else is read aloud: give the voice's memory back. */
  readonly release?: () => void;
  /**
   * The expression tags its voice acts on now, `null` for none. An engine that has this is handed sentences with
   * tags and leaves out what the voice does not know, for the voice may change under way. Absent: it gets none.
   */
  readonly tags?: () => VoiceTags | null;
  /** What a bound engine needs before it can speak. Absent: what the host says (`speechSetup`). */
  readonly setup?: VoiceSetup;
}

/** One sentence of Lotsman's own on its way out (`ReadAloud.line`). */
export interface SpokenLine {
  /** It was silenced before its end, or never said: nobody heard all of it. */
  readonly cut: boolean;
  /** The engine could not say it, and nobody silenced it: worth saying again. */
  readonly failed: boolean;
  /** Something else was said after it, so what the person says now may be meant for that. */
  readonly followed: boolean;
}

export interface SpeechBinding {
  readonly voice: VoicePolicy | null;
  readonly onNotice: (message: string) => void;
}

/** The engine one chat speaks through: `engine.bind(context)` where the host offers it, else `engine`. */
export function bindSpeech(engine: SpeechEngine, context: SpeechBinding): SpeechEngine {
  return engine.bind ? engine.bind(context) : engine;
}

/** So long without new text, a sentence that looks finished is: longer than the gaps of a stream that flows. */
export const SENTENCE_PAUSE_MS = 200;

export interface ReadAloudOptions extends SentenceChunkerOptions {
  readonly engine: SpeechEngine;
  /** An engine failure, in the host's own words. Like `AgentSessionEvents.onNotice`. */
  onNotice?: (message: string) => void;
  /**
   * The host's timer. With it a finished sentence is said when the text pauses (`SENTENCE_PAUSE_MS`): "Ich prüfe
   * das kurz." before the work, not with the words after it. Absent: it waits for more text or the end.
   */
  wait?: (ms: number) => Promise<void>;
  /** The first sentence of an answer goes to the engine: a conversation closes its microphone now. */
  onSpeechStart?: () => void;
}

/**
 * Whether a surface may offer reading aloud at all: it needs an engine, and the effective `voice`
 * policy must not be `off`. `null` is no limit, so it offers.
 */
export function readAloudOffered(
  engine: SpeechEngine | null | undefined,
  voice: VoicePolicy | null,
): engine is SpeechEngine {
  return engine != null && voice !== 'off';
}

type OwnLine = { -readonly [Key in keyof SpokenLine]: SpokenLine[Key] };

export class ReadAloud {
  readonly #opts: ReadAloudOptions;
  readonly #engine: SpeechEngine;
  #chunker: SentenceChunker;
  #enabled = false;
  /** A hands-free conversation is on: answers are spoken whatever the toggle says. */
  #conversation = false;
  /** Something of ours may still be in the engine's queue, so `stop()` has a reason to cancel. */
  #spoken = false;
  /** The person talked over this reply (`interrupt`): the rest of it is not read. */
  #interrupted = false;
  /** The person asked to wait (`hold`): what would be said is kept, up to `release`. */
  #waiting: string[] | null = null;
  /** Bumped by everything that makes a late filler word superfluous: an answer, another filler. */
  #filler = 0;
  /** Counts `feed`, so a pause knows that it still is one. */
  #fed = 0;
  /** Which turn's waiting phrases are under way: the next turn ends them. */
  #turn = 0;
  /** *Text only*: nothing is said, in a conversation neither. */
  #muted = false;
  /** The last `line`, while it may still be sounding. */
  #line: OwnLine | null = null;
  /** The last `line`, until something is said after it; unlike `#line` a `stop()` does not end that. */
  #latest: OwnLine | null = null;
  /** The last sentences handed to the engine, oldest first: what an echo would repeat. */
  #recent: string[] = [];

  constructor(opts: ReadAloudOptions) {
    this.#opts = opts;
    this.#engine = opts.engine;
    this.#chunker = sentenceChunker(opts);
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** The engine's own answer: whether an utterance is being spoken right now. */
  get speaking(): boolean {
    return this.#engine.synthesis.speaking;
  }

  /**
   * Our voice can be heard now or is about to be: something of ours went to the engine and it is
   * speaking or still has utterances queued. The echo seam: no microphone counts what it hears then.
   * Cleared with `whenQuiet` and `stop()`, so it agrees with when hands-free reopens.
   */
  get audible(): boolean {
    if (!this.#spoken) return false;
    const synthesis = this.#engine.synthesis;
    return synthesis.speaking || synthesis.pending === true;
  }

  /**
   * The last sentences that went to the engine (`ECHO_NET_SENTENCES`), oldest first. Hands-free
   * compares what its microphone heard with them (`echo-net.ts`). Kept across `stop()`: a voice that
   * was just silenced still rings in the room.
   */
  get recent(): readonly string[] {
    return this.#recent;
  }

  /** What the agent may write for this voice, now. */
  get tags(): VoiceTags | null {
    return this.#engine.tags?.() ?? null;
  }

  /** Turning it off stops what is playing; turning it on starts with the next `feed`. */
  setEnabled(on: boolean): void {
    if (on === this.#enabled) return;
    this.#enabled = on;
    if (!on) this.stop();
  }

  /** Whether answers are spoken: the toggle, or a hands-free conversation; never with *Text only*. */
  get #active(): boolean {
    return !this.#muted && (this.#enabled || this.#conversation);
  }

  /** *Text only* (ADR 0061, point 2.4): silent now and until it is switched off, a conversation goes on. */
  setMuted(on: boolean): void {
    if (on === this.#muted) return;
    if (on) this.stop();
    this.#muted = on;
    if (!on) this.#prepare();
  }

  get muted(): boolean {
    return this.#muted;
  }

  /** The person asked to wait: what would be said is kept. */
  get waiting(): boolean {
    return this.#waiting !== null;
  }

  /**
   * A hands-free conversation answers with a voice **regardless of the toggle**, which stays for typed
   * chats. Leaving the conversation silences whatever is still being spoken: a tap or Esc is the person
   * saying they are done listening.
   */
  setConversation(on: boolean): void {
    if (on === this.#conversation) return;
    this.#conversation = on;
    if (on) {
      this.#prepare();
      return;
    }
    this.#waiting = null;
    this.stop();
    if (!this.#enabled) this.#engine.release?.();
  }

  #prepare(): void {
    if (this.#conversation && !this.#muted) this.#engine.prepare?.();
  }

  /**
   * Resolves once nothing of ours is being spoken or queued, for two polls in a row (the engine hands
   * from one utterance to the next without a gap, but a poll can land between the two). The
   * half-duplex seam of hands-free: the microphone opens only after this. `wait` is the host's timer, so
   * a test runs with none. Resolves at once when nothing was spoken, and when `stop()` cleared it.
   */
  async whenQuiet(wait: (ms: number) => Promise<void>, pollMs = 150): Promise<void> {
    let quiet = 0;
    while (this.#spoken && quiet < 2) {
      await wait(pollMs);
      const synthesis = this.#engine.synthesis;
      quiet = synthesis.speaking || synthesis.pending === true ? 0 : quiet + 1;
    }
    // The next sentence is a new speech: a conversation closes its microphone for it again.
    this.#spoken = false;
  }

  /** Streamed Markdown from the agent. Each sentence goes to the engine as soon as it is complete. */
  feed(markdown: string): void {
    if (!this.#active || this.#interrupted) return;
    // The answer is coming: a filler would only stand in its way.
    if (markdown.trim() !== '') this.#filler++;
    const chunker = this.#chunker;
    this.#say(chunker.feed(markdown));
    const fed = ++this.#fed;
    void this.#opts.wait?.(SENTENCE_PAUSE_MS).then(() => {
      // Silenced or over meanwhile, or more came: then it is not this pause's to say.
      if (fed === this.#fed && chunker === this.#chunker && this.#active) this.#say(chunker.settle());
    });
  }

  /**
   * A short phrase, queued ahead of whatever `feed` says next: hands-free's acknowledgement (ADR 0010
   * point 2). Gated like every other voice here: a person who reads the answer does not hear a filler.
   */
  acknowledge(text: string): void {
    if (!this.#active || this.#waiting) return;
    this.#say([withoutVoiceTags(text)]);
  }

  /**
   * The waiting phrases of one turn (`waiting-phrases.ts`), each only into a silence: a word that fills it, not
   * one that delays a quick answer by its own length (ADR 0061). `now` says whether this is a moment to
   * speak (`say`), one to keep silent in (`skip`), or the end of the turn (`over`). Another call ends this one.
   */
  async fillSilence(
    { first, long }: WaitingPhrases,
    wait: (ms: number) => Promise<void>,
    now: () => 'say' | 'skip' | 'over',
  ): Promise<void> {
    const turn = ++this.#turn;
    // Counts what was said, so one that did not move means that nothing was.
    let said = ++this.#filler;
    let silentMs = 0;
    for (const phrase of first) {
      await wait(phrase.afterMs - silentMs);
      if (turn !== this.#turn || now() === 'over') return;
      silentMs = phrase.afterMs;
      if (said !== this.#filler) break;
      if (now() === 'say') this.acknowledge(phrase.text());
      said = this.#filler;
    }
    if (said !== this.#filler) silentMs = 0;
    for (;;) {
      said = this.#filler;
      await wait(long.afterMs - silentMs);
      if (turn !== this.#turn || now() === 'over') return;
      silentMs = 0;
      if (said !== this.#filler || now() !== 'say') continue;
      this.acknowledge(long.text());
      return;
    }
  }

  /**
   * A sentence of Lotsman's own, a question for example: said also when the person has silenced the reply,
   * after what the agent had begun to say. `null` when nothing is said now: no conversation and the
   * toggle off, or the person asked to wait. Never with a tag: a title or a question in it is a model's text.
   */
  line(text: string): SpokenLine | null {
    if (!this.#active || this.#waiting) return null;
    if (!this.#interrupted) this.#say(this.#chunker.flush());
    const line: OwnLine = { cut: false, failed: false, followed: false };
    this.#line = line;
    this.#say([withoutVoiceTags(text)], line);
    // An engine that failed on it has switched the voice off.
    return this.#active ? line : null;
  }

  /**
   * One sentence although nothing is read aloud now: something Lotsman promised to tell after a conversation
   * (ADR 0061, point 2.2). Whether that may be is the host's to decide. `false`: nothing was said.
   */
  async once(text: string, wait: (ms: number) => Promise<void>): Promise<boolean> {
    if (this.#muted || this.#active || this.audible) return false;
    const line: OwnLine = { cut: false, failed: false, followed: false };
    this.#line = line;
    this.#say([withoutVoiceTags(text)], line);
    await this.whenQuiet(wait);
    if (!this.#active) this.#engine.release?.();
    return !line.cut;
  }

  /**
   * "Warte": say nothing until `release()`. The answer that comes meanwhile is kept and read then. A
   * `stop()` still drops it, so an answer the person has moved on from is not read late.
   */
  hold(): void {
    this.#waiting ??= [];
  }

  /** The wait is over: read what was kept. */
  release(): void {
    const kept = this.#waiting;
    this.#waiting = null;
    if (kept) this.#say(kept);
  }

  /** The reply is over: speak the tail that has no sentence end of its own. */
  end(): void {
    if (this.#interrupted) {
      // The reply the person talked over is over; the next one is read again.
      this.#interrupted = false;
      this.#chunker = sentenceChunker(this.#opts);
      return;
    }
    if (!this.#active) return;
    this.#say(this.#chunker.flush());
  }

  /**
   * The person talked over the voice (hands-free barge-in): silence now, and leave the rest of this
   * reply unread, so a voice that resumes with the next streamed sentence does not talk over them
   * again. `end()` or `stop()` lifts it: the next reply is read.
   */
  interrupt(): void {
    this.stop();
    this.#interrupted = true;
  }

  /**
   * Silence now: empty the engine's queue and drop the sentence being built.
   *
   * **`cancel()` is not gated on `speaking`** — per spec that is false while utterances are merely
   * pending, so gating it would leave the queue to play on. It is gated on having spoken something,
   * because the engine may be the host's and shared, and cancelling speech we never started is not
   * ours to do.
   */
  stop(): void {
    this.#chunker = sentenceChunker(this.#opts);
    this.#interrupted = false;
    if (this.#waiting) this.#waiting = [];
    if (this.#line && this.audible) this.#line.cut = true;
    this.#line = null;
    if (!this.#spoken) return;
    this.#spoken = false;
    try {
      this.#engine.synthesis.cancel();
      // Cancelling ends the local voice's process; the next answer should not wait for a new one.
      this.#prepare();
    } catch (error) {
      this.#opts.onNotice?.(`reading aloud could not be stopped: ${describe(error)}`);
    }
  }

  /** A failing engine switches the feature off rather than throwing into the caller's event handler. */
  #say(sentences: readonly string[], line: OwnLine | null = null): void {
    if (this.#waiting) {
      this.#waiting.push(...sentences);
      return;
    }
    if (sentences.length > 0) this.#filler++;
    for (const sentence of sentences) {
      const plain = withoutVoiceTags(sentence);
      // A tag alone is no sentence.
      if (plain !== sentence && !/[\p{L}\p{N}]/u.test(plain)) continue;
      try {
        const first = !this.#spoken;
        const utterance = this.#engine.utterance(this.#engine.tags ? sentence : plain);
        if (line) {
          utterance.onerror = () => {
            if (line.cut) return;
            line.cut = true;
            line.failed = true;
          };
        }
        this.#engine.synthesis.speak(utterance);
        this.#spoken = true;
        if (this.#latest) this.#latest.followed = true;
        this.#latest = line;
        this.#recent.push(plain);
        if (this.#recent.length > ECHO_NET_SENTENCES) this.#recent.shift();
        if (first && this.#conversation) this.#opts.onSpeechStart?.();
      } catch (error) {
        this.#enabled = false;
        this.#conversation = false;
        this.#chunker = sentenceChunker(this.#opts);
        this.#opts.onNotice?.(`reading aloud is off: the speech engine failed (${describe(error)})`);
        return;
      }
    }
  }
}

/** A driver for one conversation. `setEnabled` to arm it; see the file comment. */
export function readAloud(opts: ReadAloudOptions): ReadAloud {
  return new ReadAloud(opts);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
