/**
 * What the hearing services do, as the vendors document it, without a network: messages in, messages out. It
 * "hears" a loud stretch as the next words of its script, one per 100 ms. No audio of a person, no model.
 * `fake-hearing-server.ts` puts it behind a real socket.
 */
import type { HearingEnd, HearingVendor, OpenHearingSocket } from '@lotsman/core';

const RATE = 16_000;
/** Audio is looked at in steps. A word may begin and end in the middle of one. */
const STEP_MS = 20;

export interface HearingScript {
  /** Whose messages it speaks. */
  vendor: HearingVendor;
  /** What is said, a turn each. Shared by all connections: a new one goes on with the turn under way. */
  says: string[];
  msPerWord: number;
  /** Until a word is written down, and until the end of a turn is. */
  textMs: number;
  /** Silence after which a turn is over. */
  turnMs: number;
  /** Swallows everything from now on, like a network that is gone without a word. */
  silent: boolean;
  /** Says that the credit is used up, and closes. */
  refuse: boolean;
  /** Mistral: answers a flush. `false`: the last words come by themselves, `lagMs` after the turn's end. */
  flushes: boolean;
  lagMs: number;
}

export const hearingScript = (says: string[] = [], vendor: HearingVendor = 'elevenlabs'): HearingScript => ({
  vendor,
  says,
  msPerWord: 100,
  textMs: 0,
  turnMs: 400,
  silent: false,
  refuse: false,
  flushes: true,
  lagMs: 20,
});

interface Heard {
  readonly audio?: string;
  readonly commit?: boolean;
  readonly flush?: boolean;
  /** A message the real service would refuse. */
  readonly wrong?: boolean;
}

/** One connection's other end. */
export class FakeHearingSession {
  readonly #script: HearingScript;
  readonly #send: (message: string) => void;
  #loud = 0;
  #quiet = 0;
  #sinceMessage = 0;
  #last = '';
  #configured = false;
  /** Mistral: words of the turn that have gone out, and those the end of the turn still owes. */
  #written = '';
  #owed: string | null = null;
  /** Of every message with audio: its seconds, and whether it was a commit. */
  readonly got: Array<{ seconds: number; loud: boolean; commit: boolean }> = [];
  /** The settings it was given in a message. */
  config: Record<string, unknown> | null = null;

  constructor(script: HearingScript, send: (message: string) => void) {
    this.#script = script;
    this.#send = send;
    if (script.refuse) this.#refuse();
    else if (script.vendor === 'elevenlabs')
      this.#say({ message_type: 'session_started', session_id: 'synthetic' });
    else if (script.vendor === 'mistral') this.#say({ type: 'session.created', session: {} });
  }

  #refuse(): void {
    const error = 'not for the screen';
    if (this.#script.vendor === 'elevenlabs') this.#say({ message_type: 'quota_exceeded', error });
    else if (this.#script.vendor === 'elbic')
      this.#say({ error, error_code: 'INSUFFICIENT_CREDITS', code: 402 });
    else this.#say({ type: 'error', error: { message: error, code: 402 } });
  }

  #read(message: string): Heard {
    const value = JSON.parse(message) as Record<string, unknown>;
    if (this.#script.vendor === 'elevenlabs') {
      if (value['message_type'] !== 'input_audio_chunk' || value['sample_rate'] !== RATE)
        return { wrong: true };
      return { audio: value['audio_base_64'] as string, commit: value['commit'] === true };
    }
    const type = value['type'];
    if (type === 'config' || type === 'session.update') {
      if (this.got.length > 0) return { wrong: true };
      this.#configured = true;
      this.config = (type === 'config' ? value : value['session']) as Record<string, unknown>;
      if (type === 'session.update') this.#say({ type: 'session.updated', session: this.config });
      return {};
    }
    if (!this.#configured) return { wrong: true };
    if (type === 'audio_chunk') return { audio: value['audio_b64'] as string };
    if (type === 'input_audio.append') return { audio: value['audio'] as string };
    return type === 'input_audio.flush_now' ? { flush: true } : { wrong: true };
  }

  receive(message: string): void {
    const { audio, commit = false, flush, wrong } = this.#read(message);
    if (wrong) {
      if (this.#script.vendor === 'elevenlabs')
        return this.#say({ message_type: 'input_error', error: 'bad chunk' });
      if (this.#script.vendor === 'elbic')
        return this.#say({ error: 'bad frame', error_code: 'VALIDATION_ERROR', code: 422 });
      return this.#say({ type: 'error', error: { message: 'bad message', code: 400 } });
    }
    if (flush) return this.#flush();
    if (audio === undefined) return;
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    const samples = new DataView(bytes.buffer);
    let loud = false;
    for (let from = 0; from + 1 < bytes.length; from += 640) {
      const ms = (Math.min(640, bytes.length - from) / 2 / RATE) * 1000;
      // More than one sample: a tone passes through zero.
      const at = [0, 2, 4, 8, 16, 32].map((offset) => Math.min(from + offset * 2, bytes.length - 2));
      if (at.some((byte) => Math.abs(samples.getInt16(byte, true)) > 300)) {
        loud = true;
        this.#loud += ms;
        this.#quiet = 0;
      } else this.#quiet += ms;
      this.#sinceMessage += ms;
      this.#step();
    }
    this.got.push({ seconds: bytes.length / 2 / RATE, loud, commit });
    if (commit) this.#end(this.#words());
    else if (this.#script.vendor === 'elevenlabs' && this.#sinceMessage >= 1000) this.#partial(this.#words());
  }

  #words(): string {
    const all = (this.#script.says[0] ?? '').split(' ').filter((word) => word !== '');
    return all.slice(0, Math.floor((this.#loud + STEP_MS) / this.#script.msPerWord)).join(' ');
  }

  #step(): void {
    const words = this.#words();
    if (words !== '' && this.#quiet >= this.#script.turnMs) this.#end(words);
    else if (words !== this.#last) this.#partial(words);
  }

  #partial(text: string): void {
    const first = this.#last === '';
    this.#last = text;
    this.#sinceMessage = 0;
    if (this.#script.vendor === 'elevenlabs') this.#say({ message_type: 'partial_transcript', text });
    else if (this.#script.vendor === 'elbic')
      this.#say({ type: 'partial', partial_text: text, is_final: false });
    else {
      if (first) this.#say({ type: 'turn.start', time_s: 0 });
      // The text lags behind: the last word is still to come.
      this.#write(text.split(' ').slice(0, -1).join(' '));
    }
  }

  /** Mistral: only what is new. */
  #write(text: string): void {
    const more = text.slice(this.#written.length);
    if (more === '') return;
    this.#written = text;
    this.#say({ type: 'transcription.text.delta', text: more });
  }

  #flush(): void {
    if (!this.#script.flushes) return;
    this.#write(this.#owed ?? this.#words());
    if (this.#owed !== null) this.#written = '';
    this.#owed = null;
    this.#say({ type: 'transcription.flush_done' });
  }

  #end(text: string): void {
    const rest = (this.#script.says[0] ?? '').slice(text.length).trim();
    if (text !== '' && !this.#script.silent) {
      if (rest === '') this.#script.says.shift();
      else this.#script.says[0] = rest;
    }
    this.#loud = 0;
    this.#quiet = 0;
    this.#sinceMessage = 0;
    this.#last = '';
    if (this.#script.vendor === 'elevenlabs')
      return this.#say({ message_type: 'committed_transcript', text });
    if (this.#script.vendor === 'elbic') {
      this.#say({
        type: 'partial',
        partial_text: text,
        is_final: true,
        turn_end_reason: 'model_end_of_turn',
      });
      return this.#say({ type: 'alternatives', partial_text: `${text} Genauer.`, revises_final: true });
    }
    this.#say({ type: 'turn.eager_end', time_s: 1 });
    this.#say({ type: 'turn.end', time_s: 1, end_reason: 'threshold' });
    this.#owed = text;
    if (this.#script.flushes) return;
    setTimeout(() => {
      this.#write(text);
      this.#written = '';
      this.#owed = null;
    }, this.#script.lagMs);
  }

  #say(message: Record<string, unknown>): void {
    const text = JSON.stringify(message);
    setTimeout(() => {
      if (!this.#script.silent) this.#send(text);
    }, this.#script.textMs);
  }
}

/** Sockets without a network. `cut()` ends all of them as a lost connection does. */
export function fakeSockets(script: HearingScript) {
  const state = {
    /** `false`: nothing answers at the address. */
    reachable: true,
    requests: [] as Array<{ url: string; headers: Readonly<Record<string, string>> }>,
    sessions: [] as FakeHearingSession[],
    open: 0,
    cut: (): void => undefined,
    /** What a connection that ends says about it. */
    end: {} as HearingEnd,
  };
  const live = new Set<() => void>();
  state.cut = () => {
    for (const end of live) end();
  };
  const connect: OpenHearingSocket = (request, on) => {
    state.requests.push(request);
    let session: FakeHearingSession | null = null;
    let over = false;
    const end = (tell: boolean): void => {
      if (over) return;
      over = true;
      live.delete(lose);
      if (session) state.open--;
      if (tell) on.closed(state.end);
    };
    const lose = (): void => end(true);
    setTimeout(() => {
      if (over) return;
      if (!state.reachable) return end(true);
      live.add(lose);
      state.open++;
      on.open();
      session = new FakeHearingSession(script, (message) => {
        if (!over) on.message(message);
        if (script.refuse) end(true);
      });
      state.sessions.push(session);
      for (const message of early) session.receive(message);
    }, 0);
    const early: string[] = [];
    return {
      send: (message) => {
        if (over) return;
        if (session) session.receive(message);
        else early.push(message);
      },
      close: () => end(false),
    };
  };
  return { state, connect };
}
