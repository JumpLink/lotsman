/**
 * The hosted speech services and how a request proves whose it is (ADR 0069).
 *
 * **An engine gets headers, never a key.** What the person has is a key they typed, or later a sign-in through the
 * browser whose token is refreshed; `speechAccess` makes the headers of either. A source is asked before every
 * request, and may say that there is nothing to use.
 */

import { _, fmt } from './i18n.ts';

/** One credential each in the keyring, for hearing and voice alike. */
export type SpeechVendor = 'elbic' | 'mistral' | 'elevenlabs';

export const VENDOR_NAMES: Readonly<Record<SpeechVendor, string>> = {
  elbic: 'elbic',
  mistral: 'Mistral',
  elevenlabs: 'ElevenLabs',
};

/** Why there is no credential: never given, or a sign-in that has ended. */
export type NoAccess = 'not-connected' | 'sign-in-again';

/** The service said no, or there is nothing to ask it with: asking once more changes nothing. */
export class SpeechRefused extends Error {
  override readonly name = 'SpeechRefused';
  readonly noAccess: NoAccess | undefined;
  constructor(message: string, noAccess?: NoAccess) {
    super(message);
    this.noAccess = noAccess;
  }
}

export type SpeechCredential = ({ readonly key: string } | { readonly token: string }) & {
  /** The vendor's number for a project, where a credential is not bound to one (elbic). */
  readonly project?: number | undefined;
};

/** What a request carries. */
export interface SpeechAccess {
  readonly headers: Readonly<Record<string, string>>;
  readonly project?: number | undefined;
}

/** Asked anew for every request or connection. Rejects with `SpeechRefused` when there is no access. */
export type SpeechAccessSource<V extends SpeechVendor = SpeechVendor> = (vendor: V) => Promise<SpeechAccess>;

/** Throws in words of our own: an HTTP client may quote a header it rejects. */
export function speechAccess(vendor: SpeechVendor, credential: SpeechCredential | NoAccess): SpeechAccess {
  const service = VENDOR_NAMES[vendor];
  if (credential === 'not-connected')
    throw new SpeechRefused(fmt(_('no API key is stored for {service}'), { service }), credential);
  if (credential === 'sign-in-again')
    throw new SpeechRefused(
      fmt(_('the sign-in at {service} has ended, please sign in again'), { service }),
      credential,
    );
  const project = credential.project === undefined ? {} : { project: credential.project };
  if ('token' in credential)
    return { headers: { Authorization: `Bearer ${clean(credential.token)}` }, ...project };
  const key = clean(credential.key);
  if (vendor === 'elevenlabs') return { headers: { 'xi-api-key': key }, ...project };
  // elbic's own libraries take `eu-` before a key as the choice of the server. The service does not know it.
  const plain = vendor === 'elbic' ? key.replace(/^eu-/, '') : key;
  return { headers: { Authorization: `Bearer ${plain}` }, ...project };
}

function clean(secret: string): string {
  if (!/^[\x21-\x7e]+$/.test(secret)) throw new SpeechRefused(_('the stored API key is not valid'));
  return secret;
}

/** What an HTTP status other than success means, for any of them. `null`: nothing that is known to last. */
export function speechRefusal(service: string, status: number | undefined): SpeechRefused | null {
  switch (status) {
    case 401:
      return new SpeechRefused(fmt(_('{service} does not accept the API key'), { service }));
    case 402:
      return creditUsedUp(service);
    case 403:
      return new SpeechRefused(fmt(_('the API key does not allow this at {service}'), { service }));
    case 429:
      return new SpeechRefused(fmt(_('too many requests to {service} at once'), { service }));
    default:
      return status !== undefined && status >= 400 && status < 500 ? requestRefused(service) : null;
  }
}

export const creditUsedUp = (service: string): SpeechRefused =>
  new SpeechRefused(fmt(_('the credit of the {service} account is used up'), { service }));

export const requestRefused = (service: string): SpeechRefused =>
  new SpeechRefused(fmt(_('{service} refused the request'), { service }));
