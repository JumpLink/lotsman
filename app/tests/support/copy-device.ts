/** A device as copying settings sees it (ADR 0070): a settings file in a throwaway folder and a keyring in memory. */

import { join } from 'node:path';

import type { CopyCall, SpeechVendor } from '@lotsman/core';

import type { CopyCard, CopyYes } from '../../src/core/settings-copy-desk.ts';
import { readSettings, saveSettings, type Settings } from '../../src/core/settings.ts';
import { settingsCopyHost } from '../../src/frontends/gui/settings-copy-host.ts';
import { cachedKeyring, type SpeechSlot } from '../../src/frontends/gui/speech-keyring.ts';

/** Synthetic, and easy to find in whatever should not hold one. */
export const key = (name: string): string => `synthetic-key-${name}`;

export function copyDevice(
  dir: string,
  here: string,
  setup: {
    readonly settings?: Partial<Settings>;
    readonly keys?: Partial<Record<SpeechVendor, string>>;
    readonly call: CopyCall;
    readonly hasKeyring?: boolean;
    readonly now?: () => number;
    readonly answer?: (card: CopyCard) => CopyYes | null | Promise<CopyYes | null>;
  },
) {
  const file = join(dir, 'settings.json');
  saveSettings(file, { version: 1, agent: null, ...setup.settings });
  const ring = new Map<SpeechSlot, string>(Object.entries(setup.keys ?? {}) as [SpeechVendor, string][]);
  const cards: CopyCard[] = [];
  const said: string[] = [];
  const log: string[] = [];
  /** What the keyring refuses to store or to remove. */
  const refuses = new Set<SpeechSlot>();
  const host = settingsCopyHost({
    stateDir: dir,
    here,
    read: () => readSettings(file),
    save: (next) => void saveSettings(file, next),
    keys: cachedKeyring(() =>
      setup.hasKeyring === false
        ? Promise.reject(new Error('no typelib'))
        : Promise.resolve({
            lookup: async (slot) => ring.get(slot) ?? null,
            store: async (slot, text) => {
              if (refuses.has(slot)) throw new Error(`refused ${text}`);
              ring.set(slot, text);
            },
            clear: async (slot) => {
              if (refuses.has(slot)) throw new Error('refused');
              ring.delete(slot);
            },
          }),
    ),
    call: setup.call,
    ...(setup.now ? { now: setup.now } : {}),
    window: () => ({
      askForCopy: async (card) => {
        cards.push(card);
        return setup.answer ? setup.answer(card) : { replaceKeys: [] };
      },
      say: (heading, body) => void said.push(`${heading}: ${body}`),
    }),
    log: (line) => void log.push(line),
  });
  return { host, file, ring, cards, said, log, refuses, settings: () => readSettings(file).settings };
}
