/**
 * What ElevenLabs' realtime hearing does, as the vendor documents it, without a network: messages in, messages
 * out. It "hears" a loud stretch as the next words of its script, one per 100 ms. No audio of a person, no
 * model. `fake-elevenlabs.ts` puts it behind a real socket.
 */
import type { OpenHearingSocket } from '@lotsman/core';

const RATE = 16_000;

export interface HearingScript {
  /** What is said, a turn each. Shared by all connections: a new one goes on with the turn under way. */
  says: string[];
  msPerWord: number;
  /** Until a word is written down, and until the end of a turn is. */
  textMs: number;
  /** Silence after which a turn is over. */
  turnMs: number;
  /** Swallows everything from now on, like a network that is gone without a word. */
  silent: boolean;
  /** Says this instead of `session_started` and closes. */
  refuse: string | null;
}

export const hearingScript = (says: string[] = []): HearingScript => ({
  says,
  msPerWord: 100,
  textMs: 0,
  turnMs: 400,
  silent: false,
  refuse: null,
});

/** One connection's other end. */
export class FakeHearingSession {
  readonly #script: HearingScript;
  readonly #send: (message: string) => void;
  #loud = 0;
  #quiet = 0;
  #sinceMessage = 0;
  #last = '';
  /** Of every message: the seconds of audio, and whether it was a commit. */
  readonly got: Array<{ seconds: number; loud: boolean; commit: boolean }> = [];

  constructor(script: HearingScript, send: (message: string) => void) {
    this.#script = script;
    this.#send = send;
    if (script.refuse) this.#say({ message_type: script.refuse, error: 'not for the screen' });
    else this.#say({ message_type: 'session_started', session_id: 'synthetic' });
  }

  receive(message: string): void {
    const { message_type, audio_base_64, commit, sample_rate } = JSON.parse(message) as {
      message_type: string;
      audio_base_64: string;
      commit: boolean;
      sample_rate: number;
    };
    if (message_type !== 'input_audio_chunk' || sample_rate !== RATE)
      return this.#say({ message_type: 'input_error', error: 'bad chunk' });
    const bytes = Uint8Array.from(atob(audio_base_64), (c) => c.charCodeAt(0));
    const samples = new DataView(bytes.buffer);
    let loud = false;
    // In steps of 20 ms, as a decoder would.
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
    if (commit) this.#commit(this.#words());
    else if (this.#sinceMessage >= 1000) this.#partial(this.#words());
  }

  #words(): string {
    const all = (this.#script.says[0] ?? '').split(' ').filter((word) => word !== '');
    return all.slice(0, Math.floor((this.#loud + 1e-6) / this.#script.msPerWord)).join(' ');
  }

  #step(): void {
    const words = this.#words();
    if (words !== '' && this.#quiet >= this.#script.turnMs) this.#commit(words);
    else if (words !== this.#last) this.#partial(words);
  }

  #partial(text: string): void {
    this.#last = text;
    this.#sinceMessage = 0;
    this.#say({ message_type: 'partial_transcript', text });
  }

  #commit(text: string): void {
    const rest = (this.#script.says[0] ?? '').slice(text.length).trim();
    if (text !== '' && !this.#script.silent) {
      if (rest === '') this.#script.says.shift();
      else this.#script.says[0] = rest;
    }
    this.#loud = 0;
    this.#quiet = 0;
    this.#sinceMessage = 0;
    this.#last = '';
    this.#say({ message_type: 'committed_transcript', text });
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
      if (tell) on.closed();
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
