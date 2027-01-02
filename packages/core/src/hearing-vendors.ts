/**
 * The services that can hear a conversation (ADR 0069), in the order they are offered: one built in Europe first.
 */

import { elbicHearing } from './elbic-hearing.ts';
import { elevenLabsHearing } from './elevenlabs-hearing.ts';
import type { HearingProtocol } from './hearing-protocol.ts';
import { mistralHearing } from './mistral-hearing.ts';
import type { SpeechVendor } from './speech-vendor.ts';

export const HEARING_VENDORS = ['elbic', 'mistral', 'elevenlabs'] as const satisfies readonly SpeechVendor[];
export type HearingVendor = (typeof HEARING_VENDORS)[number];

/** Who hears, chosen per device. Absent: this device. What is never kept here is the credential. */
export interface HearingSettings {
  readonly provider: HearingVendor;
  /** The person has said that it may write down what they dictate. Absent: they are asked at the first hold. */
  readonly dictation?: boolean;
}

export const isHearingVendor = (value: unknown): value is HearingVendor =>
  (HEARING_VENDORS as readonly unknown[]).includes(value);

/** `api`: a stand-in's address instead of the service's own. */
export function hearingProtocol(vendor: HearingVendor, api?: string): HearingProtocol {
  switch (vendor) {
    case 'elbic':
      return elbicHearing(api);
    case 'mistral':
      return mistralHearing(api);
    case 'elevenlabs':
      return elevenLabsHearing(api);
  }
}
