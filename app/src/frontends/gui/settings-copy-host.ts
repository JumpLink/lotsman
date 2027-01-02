/** Copying settings between devices (ADR 0070), put together for a window: its keyring, its file, its dialogs. */

import { join } from 'node:path';

import type { CopyCall, CopyReply, CopyRequest } from '@lotsman/core';

import type { AgentsHere } from '../../core/copied-agents.ts';
import { mcpKeyParts, type CopyKey } from '../../core/copied-servers.ts';
import type { GlobalMcpServer } from '../../core/global-mcp.ts';
import { SettingsCopyDesk, type CopyCard, type CopyYes } from '../../core/settings-copy-desk.ts';
import { CopyUndo, type UndoKeys } from '../../core/settings-copy-undo.ts';
import type { Settings, SettingsRead } from '../../core/settings.ts';
import type { DevicesPageActions } from './devices-page.ts';
import type { mcpSecrets } from './mcp-keyring.ts';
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
  /** The MCP servers packages brought to this computer. */
  readonly systemServers: () => readonly GlobalMcpServer[];
  /** The agents of this device and their models. */
  readonly agents: AgentsHere;
  /** Whether a command is found where sessions run. */
  readonly finds: (command: string) => Promise<boolean>;
  /** A copy or an undo is done, settings and keys: the next session gets the servers as they are now. */
  readonly applied: () => void;
  readonly keys: ReturnType<typeof cachedKeyring>;
  readonly secrets: ReturnType<typeof mcpSecrets>;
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

/** Both schemas of the keyring as one: the speech services' keys, and what the headers of MCP servers carry. */
function keyringOf({ keys, secrets }: SettingsCopyHostOptions): UndoKeys {
  const at = <T>(
    key: CopyKey,
    speech: (vendor: Parameters<typeof keys.fresh>[0]) => T,
    mcp: (server: string, header: string) => T,
    isKept = false,
  ): T => {
    const parts = mcpKeyParts(key);
    // No header is called `undo:…`: a colon ends the name of one.
    if (parts) return mcp(parts.server, isKept ? `undo:${parts.header}` : parts.header);
    return speech((isKept ? `undo:${key}` : key) as Parameters<typeof keys.fresh>[0]);
  };
  return {
    available: () => keys.available(),
    read: (key) => at(key, keys.fresh, secrets.fresh),
    store: (key, value) =>
      at(
        key,
        (slot) => keys.store(slot, value),
        (server, header) => secrets.store(server, header, value),
      ),
    clear: (key) => at(key, keys.clear, secrets.clear),
    readKept: (key) => at(key, keys.fresh, secrets.fresh, true),
    storeKept: (key, text) =>
      at(
        key,
        (slot) => keys.store(slot, text),
        (server, header) => secrets.store(server, header, text),
        true,
      ),
    clearKept: (key) => at(key, keys.clear, secrets.clear, true),
  };
}

export function settingsCopyHost(options: SettingsCopyHostOptions): SettingsCopyHost {
  const { here, read, save, call, systemServers, agents, finds, applied } = options;
  const ring = keyringOf(options);
  const now = options.now ?? (() => Date.now());
  const undo = new CopyUndo({
    file: join(options.stateDir, 'settings-copy.json'),
    now,
    read,
    save,
    keys: ring,
  });
  const desk = new SettingsCopyDesk({
    here,
    now,
    read,
    save,
    undo,
    call,
    systemServers,
    agents,
    finds,
    applied,
    keys: ring,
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
      undo: async () => {
        const undone = await undo.run();
        applied();
        return undone;
      },
    },
    close: () => desk.close(),
  };
}
