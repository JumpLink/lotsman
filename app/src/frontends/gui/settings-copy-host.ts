/** Copying settings between devices (ADR 0070), put together for a window: its keyring, its file, its dialogs. */

import { join } from 'node:path';

import type { CopyCall, CopyReply, CopyRequest } from '@lotsman/core';

import { SettingsCopyDesk, type CopyCard, type CopyYes } from '../../core/settings-copy-desk.ts';
import { CopyUndo } from '../../core/settings-copy-undo.ts';
import type { Settings, SettingsRead } from '../../core/settings.ts';
import type { DevicesPageActions } from './devices-page.ts';
import type { cachedKeyring } from './speech-keyring.ts';

/** The window on screen, as far as a copy needs it. */
export interface CopyWindow {
  askForCopy(card: CopyCard): Promise<CopyYes | null>;
  say(heading: string, body: string): void;
}

export interface SettingsCopyHostOptions {
  readonly stateDir: string;
  readonly here: string;
  readonly read: () => SettingsRead;
  /** Write the settings, and let what runs here know. */
  readonly save: (settings: Settings) => void;
  readonly keys: ReturnType<typeof cachedKeyring>;
  readonly call: CopyCall;
  readonly window: () => CopyWindow | null;
  readonly log: (line: string) => void;
  /** The clock; a test hands in its own. */
  readonly now?: () => number;
}

export interface SettingsCopyHost {
  receive(request: CopyRequest): Promise<CopyReply>;
  readonly page: NonNullable<DevicesPageActions['copy']>;
  close(): void;
}

export function settingsCopyHost(options: SettingsCopyHostOptions): SettingsCopyHost {
  const { here, read, save, keys, call } = options;
  const now = options.now ?? (() => Date.now());
  const undo = new CopyUndo({
    file: join(options.stateDir, 'settings-copy.json'),
    now,
    read,
    save,
    keys: {
      read: (vendor) => keys.fresh(vendor),
      store: (vendor, key) => keys.store(vendor, key),
      clear: (vendor) => keys.clear(vendor),
      readKept: (vendor) => keys.fresh(`undo:${vendor}`),
      storeKept: (vendor, text) => keys.store(`undo:${vendor}`, text),
      clearKept: (vendor) => keys.clear(`undo:${vendor}`),
    },
  });
  const desk = new SettingsCopyDesk({
    here,
    now,
    read,
    save,
    undo,
    call,
    keys: {
      available: () => keys.available(),
      read: (vendor) => keys.fresh(vendor),
      store: (vendor, key) => keys.store(vendor, key),
    },
    ask: async (card) => (await options.window()?.askForCopy(card)) ?? null,
    tell: (heading, body) => options.window()?.say(heading, body),
  });
  // Without the reason: what a keyring says is not ours to write down.
  undo.expire().catch(() => options.log('an old copy of settings could not be cleared from the keyring'));
  return {
    receive: (request) => desk.receive(request),
    page: {
      stock: () => desk.stock(),
      send: (device, name, stock) => desk.send(device, name, stock),
      last: () => undo.last(),
      undo: () => undo.run(),
    },
    close: () => desk.close(),
  };
}
