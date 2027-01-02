/**
 * `frontends/gui/speech-keyring.ts` — the one secret lotsman keeps: the API key of a hosted speech
 * service, for its voice and its hearing alike, in the desktop keyring through libsecret (ADR 0009 point 6,
 * ADR 0022).
 *
 * **Never in a file, never in a log.** The key goes from the password row straight into the keyring and
 * comes back only to build a request header. In a Flatpak libsecret talks to the Secret portal; on a
 * desktop without a keyring (or on Node, macOS, Windows) `loadKeyring` rejects and Preferences says the
 * key cannot be stored, so a hosted provider then falls back to the local voice with a notice.
 *
 * `gi://Secret` is imported dynamically so the bundle starts on a host without libsecret's typelib.
 */

import { speechAccess, type SpeechAccess, type SpeechVendor } from '@lotsman/core';

/**
 * An entry: a service's key, or beside it what a copy from another device replaced, for as long as that can be
 * undone (ADR 0070).
 */
export type SpeechSlot = SpeechVendor | `undo:${SpeechVendor}`;

/** The part of the keyring the app needs; a map in the tests. */
export interface SpeechKeyring {
  lookup(provider: SpeechSlot): Promise<string | null>;
  store(provider: SpeechSlot, key: string): Promise<void>;
  clear(provider: SpeechSlot): Promise<void>;
}

const SCHEMA_NAME = 'eu.jumplink.Lotsman.SpeechKey';

export async function loadKeyring(): Promise<SpeechKeyring> {
  const Secret = (await import('gi://Secret?version=1')).default;
  const schema = Secret.Schema.new(SCHEMA_NAME, Secret.SchemaFlags.NONE, {
    provider: Secret.SchemaAttributeType.STRING,
  });
  const call = <T>(
    start: (done: (_source: unknown, result: unknown) => void) => void,
    finish: (r: unknown) => T,
  ) =>
    new Promise<T>((resolve, reject) => {
      start((_source, result) => {
        try {
          resolve(finish(result));
        } catch (error) {
          reject(error);
        }
      });
    });
  return {
    lookup: (provider) =>
      call(
        (done) => Secret.password_lookup(schema, { provider }, null, done),
        (result) => Secret.password_lookup_finish(result) ?? null,
      ),
    store: (provider, key) =>
      call(
        (done) =>
          Secret.password_store(
            schema,
            { provider },
            Secret.COLLECTION_DEFAULT,
            `Lotsman speech key (${provider})`,
            key,
            null,
            done,
          ),
        (result) => {
          Secret.password_store_finish(result);
        },
      ),
    clear: (provider) =>
      call(
        (done) => Secret.password_clear(schema, { provider }, null, done),
        (result) => {
          Secret.password_clear_finish(result);
        },
      ),
  };
}

/**
 * The keyring with the key cached after the first lookup, so a sentence does not wait for D-Bus. A store
 * or clear updates the cache; a keyring that cannot load answers `null` and rejects writes.
 */
export function cachedKeyring(load: () => Promise<SpeechKeyring> = loadKeyring): SpeechKeyring & {
  readonly available: () => Promise<boolean>;
  /** What is stored now, past the cache. Rejects when the keyring does not answer, where `lookup` says `null`. */
  readonly fresh: (slot: SpeechSlot) => Promise<string | null>;
} {
  let keyring: Promise<SpeechKeyring | null> | null = null;
  const cache = new Map<SpeechSlot, string | null>();
  const get = () => (keyring ??= load().catch(() => null));
  return {
    available: async () => (await get()) !== null,
    async fresh(slot) {
      const ring = await get();
      if (!ring) throw new Error('no keyring is available on this computer');
      const key = await ring.lookup(slot);
      cache.set(slot, key);
      return key;
    },
    async lookup(provider) {
      if (cache.has(provider)) return cache.get(provider) ?? null;
      const ring = await get();
      const key = ring ? await ring.lookup(provider).catch(() => null) : null;
      cache.set(provider, key);
      return key;
    },
    async store(provider, key) {
      const ring = await get();
      if (!ring) throw new Error('no keyring is available on this computer');
      await ring.store(provider, key);
      cache.set(provider, key);
    },
    async clear(provider) {
      const ring = await get();
      if (!ring) throw new Error('no keyring is available on this computer');
      await ring.clear(provider);
      cache.set(provider, null);
    },
  };
}

/** What an engine gets instead of a key: the headers of a request, asked for anew each time (ADR 0069). */
export const storedAccess =
  (keys: Pick<SpeechKeyring, 'lookup'>) =>
  async (vendor: SpeechVendor): Promise<SpeechAccess> => {
    const key = await keys.lookup(vendor);
    return speechAccess(vendor, key === null ? 'not-connected' : { key });
  };
