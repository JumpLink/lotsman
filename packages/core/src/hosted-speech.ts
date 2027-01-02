/**
 * Speaking through a speech server instead of the local voice — ADR 0022, the `pocket` and `mistral`
 * providers ADR 0009 point 3 named.
 *
 * **The local voice stays the default and the floor.** `HostedSpeech` is a `speechSynthesis`-shaped
 * object that sends each sentence to the configured server and plays what comes back. When the request
 * or the playback fails (offline, a 401, Pocket's 503 "all busy"), the sentence and everything queued
 * behind it go to the local engine, the host hears one notice, and the server is left alone for
 * `RETRY_AFTER_MS` so an offline phone does not wait for a timeout on every answer.
 *
 * **The `voice` policy is enforced here, per sentence.** `local-only` (a profile's privacy mark, ADR
 * 0009 point 4) never reaches a server that is not on this machine, whatever the setting says.
 * `SpeechEngine.bind` hands each chat its own instance with its own policy and notice sink, so the
 * check is made where the profile is known instead of being a host's promise.
 *
 * **First sentence fast:** the chunker already hands over one sentence at a time; the next one is
 * requested while the current one plays, so the server's latency is paid once per answer, not once per
 * sentence.
 *
 * **ElevenLabs is streamed** (ADR 0069): raw audio goes into one player that runs for the whole answer, from
 * the first piece on. The player holds more than a second that is written and not yet heard, so a sentence
 * counts as said by the clock, and the voice as silent once the player has ended.
 *
 * Pure: no `gi://`, no `fetch`, no audio. The host passes `synthesize` and `play` (one WAV per sentence), and
 * `stream` and `openPlayer` for raw audio; the request and response shapes are the functions below.
 */

import {
  ELEVENLABS_SAMPLE_RATE,
  ELEVENLABS_SPEECH_MODEL,
  elevenLabsSpeechRequest,
  speaksDialogue,
} from './elevenlabs.ts';
import { _, fmt } from './i18n.ts';
import type { SpeechEngine, SpeechSynthesisLike, SpeechUtteranceLike } from './read-aloud.ts';
import { PieceBuffer, within } from './speech-stream.ts';
import { speechAccess, type SpeechAccess, type SpeechVendor } from './speech-vendor.ts';
import type { VoicePolicy } from './voice-policy.ts';
import type { VoiceSetup } from './voice-setup.ts';
import { ELEVENLABS_TAGS, tagsFor, VOXTRAL_TAGS, withoutVoiceTags, type VoiceTags } from './voice-tags.ts';

/** `local`: the voice on this machine. `pocket`: a Kyutai Pocket TTS server (sprechstunde's). `mistral`: Voxtral TTS. */
export type SpeechProviderId = 'local' | 'elevenlabs' | 'pocket' | 'mistral';

export const SPEECH_PROVIDERS: readonly SpeechProviderId[] = ['local', 'elevenlabs', 'pocket', 'mistral'];

/** The device setting (ADR 0009 point 4). The API key is not here: it lives in the keyring. */
export interface SpeechProviderSettings {
  readonly provider: SpeechProviderId;
  /** `pocket`: the server's base URL, e.g. `http://192.168.1.20:8020`. Unused by `mistral`. */
  readonly url?: string;
  /** The provider's voice name or id; absent: the provider's default. ElevenLabs has none: it must be chosen. */
  readonly voice?: string;
  /** `elevenlabs`: what the voice is called, so that it can be shown without asking the service. */
  readonly voiceName?: string;
  /** `mistral` and `elevenlabs`: the model id; absent: `MISTRAL_SPEECH_MODEL`, `ELEVENLABS_SPEECH_MODEL`. */
  readonly model?: string;
}

export const LOCAL_SPEECH: SpeechProviderSettings = { provider: 'local' };

export const MISTRAL_SPEECH_URL = 'https://api.mistral.ai/v1/audio/speech';
export const MISTRAL_SPEECH_MODEL = 'voxtral-mini-tts-3-0';
/** Pocket answers raw PCM and names the rate in `X-Sample-Rate`; 24 kHz is what it sends today. */
export const POCKET_SAMPLE_RATE = 24_000;
/** After a failure, sentences go to the local voice for this long before the server is tried again. */
export const RETRY_AFTER_MS = 60_000;

export function isSpeechProvider(value: unknown): value is SpeechProviderId {
  return typeof value === 'string' && (SPEECH_PROVIDERS as readonly string[]).includes(value);
}

/** Whether the provider knows the person by a credential from the keyring. */
export function speechNeedsKey(provider: SpeechProviderId): provider is SpeechProviderId & SpeechVendor {
  return provider === 'mistral' || provider === 'elevenlabs';
}

/** Whether its audio is played as it arrives, raw, instead of as one file per sentence. */
function speechStreams(provider: SpeechProviderId): boolean {
  return provider === 'elevenlabs';
}

/**
 * Whether speech stays on this machine. A Pocket server on `localhost` does; one elsewhere on the network
 * does not, and neither does a hosted API.
 */
export function speechIsLocal(settings: SpeechProviderSettings): boolean {
  if (settings.provider === 'local') return true;
  if (settings.provider !== 'pocket' || !settings.url) return false;
  const host = /^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]*\]|[^/:?#]*)/i.exec(settings.url.trim())?.[1]?.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host ?? '');
}

/**
 * Which engine speaks a sentence: the server only when one is configured and the `voice` policy lets
 * the text go there. `off` never reaches this (`readAloudOffered`), but answers `local` to be safe.
 */
export function speechRoute(settings: SpeechProviderSettings, voice: VoicePolicy | null): 'local' | 'remote' {
  if (settings.provider === 'local') return 'local';
  if (settings.provider === 'pocket' && !settings.url) return 'local';
  if (settings.provider === 'elevenlabs' && !settings.voice) return 'local';
  if (voice === 'off') return 'local';
  if (voice === 'local-only' && !speechIsLocal(settings)) return 'local';
  return 'remote';
}

/** The expression tags the model of `settings` acts on; `null` where the vendor names none (ADR 0069, point 11). */
export function voiceTagsOf({ provider, model }: SpeechProviderSettings): VoiceTags | null {
  if (provider === 'elevenlabs')
    return speaksDialogue(model?.trim() || ELEVENLABS_SPEECH_MODEL) ? ELEVENLABS_TAGS : null;
  if (provider === 'mistral')
    return /^voxtral-(?:\w+-)?tts-3/.test(model?.trim() || MISTRAL_SPEECH_MODEL) ? VOXTRAL_TAGS : null;
  return null;
}

/** A problem with the setting itself, in the person's words; `null` when it can be used. */
export function speechSettingsProblem(settings: SpeechProviderSettings): string | null {
  if (settings.provider === 'elevenlabs' && !settings.voice)
    return _('Choose a voice. Until then the voice on this device speaks.');
  if (settings.provider !== 'pocket') return null;
  const url = settings.url?.trim() ?? '';
  if (url === '') return _('Type the address of the Pocket server.');
  if (!/^https?:\/\/[^/\s]+/i.test(url)) return _('The server address must start with http:// or https://.');
  return null;
}

export interface SpeechRequest {
  readonly url: string;
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Set where the key could follow a redirect to another host. */
  readonly redirect?: 'error';
}

/** What a sentence is said in the light of. */
export interface SpeechContext {
  /** The sentence before it in the same answer. */
  readonly previous?: string | undefined;
  /** ISO 639-1 code of the person's language. */
  readonly language?: string | undefined;
}

/** The HTTP request for one sentence. Throws when access is needed and there is none. */
export function speechRequest(
  settings: SpeechProviderSettings,
  text: string,
  access: SpeechAccess | null,
  context: SpeechContext = {},
): SpeechRequest {
  const voice = settings.voice?.trim() || undefined;
  const allowed = (vendor: SpeechVendor): SpeechAccess => access ?? speechAccess(vendor, 'not-connected');
  if (settings.provider === 'elevenlabs')
    return elevenLabsSpeechRequest(
      { text, voice: voice ?? '', model: settings.model, ...context },
      allowed('elevenlabs'),
    );
  if (settings.provider === 'pocket') {
    const base = (settings.url ?? '').trim().replace(/\/+$/, '');
    return {
      url: `${base}/tts`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, ...(voice ? { voice } : {}) }),
    };
  }
  if (settings.provider === 'mistral') {
    return {
      url: MISTRAL_SPEECH_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...allowed('mistral').headers },
      body: JSON.stringify({
        model: settings.model?.trim() || MISTRAL_SPEECH_MODEL,
        input: text,
        ...(voice ? { voice_id: voice } : {}),
        response_format: 'wav',
      }),
      redirect: 'error',
    };
  }
  throw new Error('the local voice makes no request');
}

/** What came back, as the host's HTTP client saw it. */
export interface SpeechResponse {
  readonly status: number;
  readonly contentType: string | null;
  /** Pocket's `X-Sample-Rate` header. */
  readonly sampleRate: string | null;
  readonly body: Uint8Array;
}

/**
 * The response as a WAV file, or a thrown error that names the status. Mistral answers JSON with
 * base64 `audio_data`; Pocket answers raw 16-bit mono PCM, which gets a WAV header here.
 */
export function speechAudio(provider: SpeechProviderId, response: SpeechResponse): Uint8Array {
  if (response.status === 503) throw new Error(_('the speech server is busy'));
  if (response.status === 401 || response.status === 403)
    throw new Error(fmt(_('the speech server refused the request ({status})'), { status: response.status }));
  if (response.status < 200 || response.status >= 300)
    throw new Error(fmt(_('the speech server answered {status}'), { status: response.status }));
  const type = (response.contentType ?? '').toLowerCase();
  if (type.includes('json')) {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(response.body));
    const data =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)['audio_data']
        : null;
    if (typeof data !== 'string') throw new Error(_('the speech server sent no audio'));
    return decodeBase64(data);
  }
  if (response.body.length === 0) throw new Error(_('the speech server sent no audio'));
  if (provider === 'pocket' && !type.includes('wav')) {
    const rate = Number.parseInt(response.sampleRate ?? '', 10);
    return pcm16ToWav(response.body, Number.isFinite(rate) && rate > 0 ? rate : POCKET_SAMPLE_RATE);
  }
  return response.body;
}

/** A 44-byte RIFF header in front of 16-bit little-endian mono PCM. An odd trailing byte is dropped. */
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const length = pcm.length - (pcm.length % 2);
  const out = new Uint8Array(44 + length);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + length, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, length, true);
  out.set(pcm.subarray(0, length), 44);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 (whitespace and padding tolerated). Here, not `atob`: core runs where that may be absent. */
export function decodeBase64(text: string): Uint8Array {
  const clean = text.replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of clean) {
    const digit = B64.indexOf(char);
    if (digit < 0) throw new Error('invalid base64');
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
}

// ── The engine ─────────────────────────────────────────────────────────────────────────────────

/** Raw 16-bit mono audio into the speakers, `ELEVENLABS_SAMPLE_RATE` samples a second. */
export interface PcmPlayer {
  /** Resolves when the player has taken it, which is before it is heard. Rejects when the player is gone. */
  write(pcm: Uint8Array): Promise<void>;
  /** No more will come: resolves when everything was heard. */
  end(): Promise<void>;
  /** Silence, now. Idempotent. */
  kill(): void;
}

/** Without a sink a player takes audio and never plays it: this much longer than the audio lasts, then it is given up. */
const PLAYER_STUCK_MS = 3_000;

export interface HostedSpeechOptions {
  /** The setting as it is now; read per sentence, so a change in Preferences applies at once. */
  readonly settings: () => SpeechProviderSettings;
  /** The chat's effective `voice` policy. */
  readonly voice: VoicePolicy | null;
  /** The local voice: the fallback, and the engine for `local` and `local-only`. */
  readonly local: SpeechEngine;
  /** Whether the local voice can speak (`VoiceSetup`). Absent: it can. */
  readonly setup?: VoiceSetup | undefined;
  /** One sentence to a WAV file: the host's HTTP round trip through `speechRequest`/`speechAudio`. */
  readonly synthesize: (
    settings: SpeechProviderSettings,
    text: string,
    signal: AbortSignal,
  ) => Promise<Uint8Array>;
  /** Play one WAV and resolve when it ends; rejects to abort. */
  readonly play: (wav: Uint8Array, signal: AbortSignal) => Promise<void>;
  /** One sentence as raw audio, piece by piece (`firstToSpeak` around the host's request). */
  readonly stream: (
    settings: SpeechProviderSettings,
    text: string,
    context: SpeechContext,
    signal: AbortSignal,
  ) => AsyncIterable<Uint8Array>;
  readonly openPlayer: () => PcmPlayer;
  /** A conversation begins: open the connection, so that the first sentence does not wait for it. Must not throw. */
  readonly connect?: (settings: SpeechProviderSettings) => void;
  /** The fallback, in the person's words, once per failure. */
  readonly onNotice?: (message: string) => void;
  readonly now?: () => number;
}

interface Pending {
  readonly utterance: SpeechUtteranceLike;
  /** What the server is asked to say of it. */
  readonly text: string;
  readonly settings: SpeechProviderSettings;
  readonly context: SpeechContext;
  audio?: Promise<Uint8Array>;
  pieces?: PieceBuffer;
}

export class HostedSpeech implements SpeechSynthesisLike {
  readonly #opts: HostedSpeechOptions;
  readonly #now: () => number;
  #queue: Pending[] = [];
  #current: Pending | null = null;
  #controller = new AbortController();
  /** Until when sentences skip the server after a failure. */
  #failedUntil = 0;
  #usedLocal = false;
  /** The player of the answer being said, and until when what it was given sounds. */
  #player: PcmPlayer | null = null;
  #soundsUntil = 0;
  /** Ends the wait for the last sound: another sentence has come. */
  #wake: (() => void) | null = null;
  /** The sentence queued last, while the answer goes on. */
  #previous: string | undefined;

  constructor(opts: HostedSpeechOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
  }

  get speaking(): boolean {
    return this.#current !== null || this.#opts.local.synthesis.speaking;
  }

  get pending(): boolean {
    return this.#queue.length > 0 || this.#opts.local.synthesis.pending === true;
  }

  /** What the voice that would speak now acts on. */
  get tags(): VoiceTags | null {
    const settings = this.#opts.settings();
    if (speechRoute(settings, this.#opts.voice) === 'local' || this.#now() < this.#failedUntil) return null;
    return voiceTagsOf(settings);
  }

  speak(utterance: SpeechUtteranceLike): void {
    const settings = this.#opts.settings();
    const idle = this.#current === null;
    // After a failure what was said before it is still sounding: this sentence waits its turn.
    if (speechRoute(settings, this.#opts.voice) === 'local' || (idle && this.#now() < this.#failedUntil)) {
      this.#speakLocally([utterance]);
      return;
    }
    const previous = idle ? undefined : this.#previous;
    this.#previous = withoutVoiceTags(utterance.text);
    const text = tagsFor(utterance.text, voiceTagsOf(settings));
    this.#queue.push({ utterance, text, settings, context: { previous } });
    this.#wake?.();
    if (!idle && this.#now() >= this.#failedUntil) this.#prefetch(this.#controller.signal);
    void this.#pump();
  }

  /** The sentence after the one playing is synthesised while that one plays. */
  #prefetch(signal: AbortSignal): void {
    const next = this.#queue[0];
    if (!next) return;
    if (!speechStreams(next.settings.provider)) void this.#fetch(next, signal);
    // Not before this one is heard: a slow service would get more requests at once, not fewer.
    else if (this.#player !== null) this.#pieces(next, signal);
  }

  cancel(): void {
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#queue = [];
    this.#current = null;
    this.#player?.kill();
    this.#player = null;
    this.#wake?.();
    if (this.#usedLocal) {
      this.#usedLocal = false;
      this.#opts.local.synthesis.cancel();
    }
  }

  #speakLocally(utterances: readonly SpeechUtteranceLike[]): void {
    const local = this.#opts.local;
    for (const { text, onerror } of utterances) {
      const utterance = local.utterance(withoutVoiceTags(text));
      if (onerror) utterance.onerror = onerror;
      local.synthesis.speak(utterance);
    }
    this.#usedLocal = true;
  }

  /** Start the request for `item` once; a rejection is handled where it is awaited, never unhandled. */
  #fetch(item: Pending, signal: AbortSignal): Promise<Uint8Array> {
    if (!item.audio) {
      item.audio = this.#opts.synthesize(item.settings, item.text, signal);
      item.audio.catch(() => undefined);
    }
    return item.audio;
  }

  #pieces(item: Pending, signal: AbortSignal): PieceBuffer {
    return (item.pieces ??= new PieceBuffer(
      this.#opts.stream(item.settings, item.text, item.context, signal),
    ));
  }

  async #pump(): Promise<void> {
    if (this.#current !== null || this.#queue.length === 0) return;
    const item = this.#queue.shift()!;
    this.#current = item;
    const { signal } = this.#controller;
    try {
      if (speechStreams(item.settings.provider)) await this.#sayPieces(item, signal);
      else {
        const audio = this.#fetch(item, signal);
        this.#prefetch(signal);
        const wav = await audio;
        await this.#endPlayer();
        if (signal.aborted) return;
        await this.#opts.play(wav, signal);
      }
    } catch (error) {
      if (signal.aborted) return;
      await this.#fail(item, error);
      return;
    }
    if (signal.aborted || this.#current !== item) return;
    this.#current = null;
    void this.#pump();
  }

  async #sayPieces(item: Pending, signal: AbortSignal): Promise<void> {
    const pieces = this.#pieces(item, signal);
    for (let piece = await pieces.next(); piece !== null; piece = await pieces.next()) {
      if (signal.aborted) return;
      const first = this.#player === null;
      const player = (this.#player ??= this.#opts.openPlayer());
      const at = this.#now();
      const lasts = (piece.length * 1000) / (2 * ELEVENLABS_SAMPLE_RATE);
      this.#soundsUntil = (first ? at : Math.max(at, this.#soundsUntil)) + lasts;
      this.#prefetch(signal);
      await within(player.write(piece), this.#soundsUntil - at + PLAYER_STUCK_MS, stuck);
      if (signal.aborted) return;
    }
    // The player stays for a sentence that comes while this one still sounds: no gap, no new process.
    while (this.#queue.length === 0 && this.#player !== null) {
      const left = this.#soundsUntil - this.#now();
      if (left <= 0) return this.#endPlayer();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#wake = () => {
          clearTimeout(timer);
          this.#wake = null;
          resolve();
        };
      });
      if (signal.aborted) return;
    }
  }

  /** Let the player finish what it was given. */
  async #endPlayer(): Promise<void> {
    const player = this.#player;
    if (!player) return;
    const left = Math.max(0, this.#soundsUntil - this.#now());
    try {
      await within(player.end(), left + PLAYER_STUCK_MS, stuck);
    } finally {
      player.kill();
      if (this.#player === player) this.#player = null;
    }
  }

  async #fail(item: Pending, error: unknown): Promise<void> {
    this.#controller.abort();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    this.#failedUntil = this.#now() + RETRY_AFTER_MS;
    // The sentences before this one still sound, and the local voice must not talk over them.
    await this.#endPlayer().catch(() => undefined);
    const ready = await this.#localReady();
    if (signal.aborted || this.#current !== item) return;
    const unsaid = [item.utterance, ...this.#queue.map((p) => p.utterance)];
    this.#queue = [];
    this.#current = null;
    const reason = error instanceof Error ? error.message : String(error);
    this.#opts.onNotice?.(
      fmt(
        ready
          ? _('Speaking with the local voice: {reason}.')
          : _('Lotsman cannot read this aloud: {reason}. There is no voice on this device to take over.'),
        { reason },
      ),
    );
    if (ready) this.#speakLocally(unsaid);
    else for (const { onerror } of unsaid) onerror?.(undefined as never);
  }

  async #localReady(): Promise<boolean> {
    try {
      return !this.#opts.setup || (await this.#opts.setup.availability()).kind === 'ready';
    } catch {
      return false;
    }
  }
}

const stuck = (): Error => new Error(_('the sound cannot be played'));

/**
 * The app's engine: the local voice where nothing is bound (the safe default), and a `HostedSpeech`
 * per chat through `bind`, which knows the chat's policy and notice sink.
 */
export function hostedSpeechEngine(
  local: SpeechEngine,
  options: Omit<HostedSpeechOptions, 'voice' | 'local' | 'onNotice'>,
): SpeechEngine {
  return {
    ...local,
    bind: ({ voice, onNotice }) => {
      const remote = (): boolean => speechRoute(options.settings(), voice) === 'remote';
      const { setup } = options;
      const synthesis = new HostedSpeech({ ...options, voice, local, onNotice });
      return {
        synthesis,
        tags: () => synthesis.tags,
        utterance: (text: string) => ({ text }),
        // The voice on this machine is loaded only when it is the one that will speak.
        prepare: () => (remote() ? options.connect?.(options.settings()) : local.prepare?.()),
        ...(local.release ? { release: local.release } : {}),
        // And only then is its download asked for.
        ...(setup
          ? {
              setup: {
                availability: async () => (remote() ? { kind: 'ready' as const } : setup.availability()),
                install: (onProgress, signal) => setup.install(onProgress, signal),
              } satisfies VoiceSetup,
            }
          : {}),
      };
    },
  };
}
