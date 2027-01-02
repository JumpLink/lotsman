/**
 * Getting a key for a hosted speech service (ADR 0069): where the vendor makes one, what it must be allowed to do,
 * and whether the vendor accepts it. Addresses and permissions as in the vendors' docs on 2027-01-02.
 *
 * **The check costs nothing and sends nothing but the key.** It reads a list. elbic's list of models is public and
 * proves nothing, so it is the voices there.
 *
 * **A key that may do little is not a bad key.** One made for hearing alone is refused the list of voices, and that
 * refusal is the proof that the vendor knows it.
 */

import { ELBIC_API } from './elbic-hearing.ts';
import { ELEVENLABS_API } from './elevenlabs.ts';
import { _ } from './i18n.ts';
import { MISTRAL_API } from './mistral-hearing.ts';
import type { SpeechVendor } from './speech-vendor.ts';

/** What the person chose the service for. */
export interface KeyUse {
  readonly hearing: boolean;
  readonly voice: boolean;
}

/** elbic's docs name the dashboard and "API keys" in its sidebar, and no address for the page itself. */
export const KEY_PAGES: Readonly<Record<SpeechVendor, string>> = {
  elbic: 'https://www.elbic.com/dashboard',
  mistral: 'https://console.mistral.ai/api-keys',
  elevenlabs: 'https://elevenlabs.io/app/developers/api-keys',
};

export const KEY_CHECKS: Readonly<Record<SpeechVendor, string>> = {
  elbic: `${ELBIC_API}/v1/voices?limit=1`,
  mistral: `${MISTRAL_API}/v1/models`,
  elevenlabs: `${ELEVENLABS_API}/v1/voices`,
};

/** One sentence: what to allow the key, for what is chosen and no more. */
export function keyNeeds(vendor: SpeechVendor, use: KeyUse): string {
  switch (vendor) {
    case 'elbic':
      return _('Under “API keys” there. It only needs the permission “Speech to text”.');
    case 'mistral':
      return _('Any key will do: there are no permissions to choose.');
    case 'elevenlabs':
      if (!use.voice) return _('It only needs the permission “Speech to Text”.');
      return use.hearing
        ? _('It needs the permissions “Speech to Text”, “Text to Speech” and “Voices” (read).')
        : _('It needs the permissions “Text to Speech” and “Voices” (read).');
  }
}

/** `no-voices`: a good key that may not read the voices, which choosing one needs. */
export type KeyVerdict = 'works' | 'refused' | 'no-voices' | 'unreachable';

/** What the answer to `KEY_CHECKS` means. `body` is only searched for known codes. */
export function keyVerdict(vendor: SpeechVendor, use: KeyUse, status: number, body = ''): KeyVerdict {
  if (status >= 200 && status < 300) return 'works';
  const known =
    vendor === 'elbic'
      ? /PERMISSION_DENIED/.test(body)
      : vendor === 'elevenlabs' && /missing_permissions|insufficient_permissions/.test(body);
  if (known) return vendor === 'elevenlabs' && use.voice ? 'no-voices' : 'works';
  return status === 401 || status === 403 ? 'refused' : 'unreachable';
}
