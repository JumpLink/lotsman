/**
 * What a hearing service must be able to say and understand, whoever it is (ADR 0069). One object per vendor in a
 * file of its own, pure: messages in and out as text, no socket, no clock, no key.
 */

import { _, fmt } from './i18n.ts';
import { type SpeechAccess, type SpeechVendor } from './speech-vendor.ts';
import type { Patience } from './turn-end.ts';

/** What a message of the service means. */
export type HearingEvent =
  /** It is there and has nothing new. */
  | { readonly kind: 'alive' }
  /** It takes audio from now on. Only from one that `waits`. */
  | { readonly kind: 'ready' }
  /** To be sent back. */
  | { readonly kind: 'answer'; readonly message: string }
  /** The whole utterance so far; replaces the one before. */
  | { readonly kind: 'partial'; readonly text: string }
  /** The person has probably finished. Nothing that cannot be undone may follow from it. */
  | { readonly kind: 'eager-end' }
  /** They went on after all. */
  | { readonly kind: 'resumed' }
  /** The turn is over, its last words are still on their way: a `turn` follows, or `late()` is asked. */
  | { readonly kind: 'ending' }
  | { readonly kind: 'turn'; readonly text: string }
  /** `SpeechRefused`: asking again changes nothing. */
  | { readonly kind: 'failed'; readonly error: Error };

export interface HearingHow {
  readonly patience: Patience;
  /** ISO 639-1. Absent, or one the service does not know: it finds out. */
  readonly language?: string | undefined;
  readonly project?: SpeechAccess['project'];
}

/** How a connection ended: the HTTP status when it was refused, the close code when it was open. */
export interface HearingEnd {
  readonly status?: number | undefined;
  readonly code?: number | undefined;
}

export interface HearingProtocol {
  readonly vendor: SpeechVendor;
  /** The vendor's name, for a sentence. */
  readonly service: string;
  readonly sampleRate: number;
  /** It speaks first, as soon as it is connected. */
  readonly greets: boolean;
  /** With audio coming in it says something at least every second, also when nobody speaks. */
  readonly signsOfLife: boolean;
  /** The silence after which the service ends a turn however it sounds. */
  silenceMs(patience: Patience): number;
  /** Where to connect. What proves the person's account is added as headers by the caller. */
  address(how: HearingHow): string;
  /** What is said over one connection. */
  talk(how: HearingHow): HearingTalk;
  ended(end: HearingEnd): Error;
  /** A whole recording at once, for dictating: one POST of a form, answered with a `text`. */
  readonly recording: {
    readonly url: string;
    /** What the form says besides the recording. */
    fields(how: Pick<HearingHow, 'language' | 'project'>): Readonly<Record<string, string>>;
    /** Takes bare 16-bit audio at `sampleRate`, not a WAV file. */
    readonly raw?: boolean;
    /** Where the status alone does not say what a refusal means. Absent: `ended`. */
    refused?(status: number, body: string): Error;
  };
}

/** One connection's messages, with what has to be remembered between them. */
export interface HearingTalk {
  /** Audio only after the event `ready`. */
  readonly waits: boolean;
  /** Sent as soon as the connection stands. */
  open(): readonly string[];
  audio(samples: Float32Array): string;
  /**
   * The utterance ends with this audio, whatever the service thinks; it answers with a `turn`. Absent where a
   * service has no such message: then what was taken is taken off what it says next.
   */
  cut?(samples: Float32Array): readonly string[];
  read(message: string): readonly HearingEvent[];
  /** A `turn` has been missing for `lateMs` after `ending` or `cut`: what there is, is it. */
  late?(): readonly HearingEvent[];
  readonly lateMs?: number;
}

/** A connection that ended without saying why. */
export const brokeOff = (service: string): Error => new Error(fmt(_('{service} broke off'), { service }));
export const notReached = (service: string): Error =>
  new Error(fmt(_('{service} cannot be reached'), { service }));

/** It is there and says nothing. */
export const noAnswer = (service: string): Error =>
  new Error(fmt(_('{service} does not answer'), { service }));

/** A message as an object; anything else is an empty one. */
export function parsed(message: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(message);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 16 bit, little-endian. */
export function pcm16(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(value * 32767), true);
  });
  return bytes;
}

/** `pcm16` as the text all of them take it in. */
export function pcm16Text(samples: Float32Array): string {
  const bytes = pcm16(samples);
  let text = '';
  for (let from = 0; from < bytes.length; from += 0x2000)
    text += String.fromCharCode(...bytes.subarray(from, from + 0x2000));
  return btoa(text);
}
