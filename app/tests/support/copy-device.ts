/** A device as copying settings sees it (ADR 0070): a settings file in a throwaway folder and a keyring in memory. */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Device } from '@gjsify/peer';
import { serveCopy, type CopyCall, type CopyMethod } from '@lotsman/core';

import type { CopyKey } from '../../src/core/copied-servers.ts';
import type { GlobalMcpServer } from '../../src/core/global-mcp.ts';
import type { CopyCard, CopyYes } from '../../src/core/settings-copy-desk.ts';
import { readSettings, saveSettings, type Settings } from '../../src/core/settings.ts';
import { settingsCopyHost } from '../../src/frontends/gui/settings-copy-host.ts';
import { mcpSecrets } from '../../src/frontends/gui/mcp-keyring.ts';
import { cachedKeyring } from '../../src/frontends/gui/speech-keyring.ts';

export const ANNA = { provider: 'elevenlabs', voice: 'voice-1', voiceName: 'Anna' } as const;
/** What the PC of `withPair` has unless a test says otherwise. */
export const SPOKEN: Partial<Settings> = {
  hearing: { provider: 'elbic', dictation: true },
  speech: ANNA,
  conversationPatience: 'short',
  lastCwd: '/synthetic/project',
};

/** Synthetic, and easy to find in whatever should not hold one. */
export const key = (name: string): string => `synthetic-key-${name}`;

export function copyDevice(
  dir: string,
  here: string,
  setup: {
    readonly settings?: Partial<Settings>;
    /** By the names of `CopyKey`, an MCP server's among them. */
    readonly keys?: Partial<Record<CopyKey, string>>;
    /** The agents here and the models each is known to offer. */
    readonly agents?: Readonly<Record<string, readonly string[] | null>>;
    readonly systemServers?: readonly GlobalMcpServer[];
    /** The commands found here. */
    readonly commands?: readonly string[];
    readonly call: CopyCall;
    readonly hasKeyring?: boolean;
    readonly now?: () => number;
    readonly answer?: (card: CopyCard) => CopyYes | null | Promise<CopyYes | null>;
  },
) {
  const file = join(dir, 'settings.json');
  saveSettings(file, { version: 1, agent: null, ...setup.settings });
  const ring = new Map<string, string>(Object.entries(setup.keys ?? {}) as [string, string][]);
  const cards: CopyCard[] = [];
  const said: string[] = [];
  const log: string[] = [];
  /** What the keyring refuses to store or to remove. */
  const refuses = new Set<string>();
  const load = <T>(ready: T): Promise<T> =>
    setup.hasKeyring === false ? Promise.reject(new Error('no typelib')) : Promise.resolve(ready);
  const keyring = {
    lookup: async (slot: string) => ring.get(slot) ?? null,
    store: async (slot: string, text: string) => {
      if (refuses.has(slot)) throw new Error(`refused ${text}`);
      ring.set(slot, text);
    },
    clear: async (slot: string) => {
      if (refuses.has(slot)) throw new Error('refused');
      ring.delete(slot);
    },
  };
  /** What the keyring held each time the servers for the next session were put together. */
  const applied: string[][] = [];
  /** And each time the settings changed. */
  const saved: string[][] = [];
  const host = settingsCopyHost({
    stateDir: dir,
    here,
    read: () => readSettings(file),
    save: (next) => {
      saved.push([...ring.keys()]);
      saveSettings(file, next);
    },
    systemServers: () => setup.systemServers ?? [],
    agents: {
      find: (id) => (setup.agents && id in setup.agents ? { id, source: 'host' } : null),
      offers: (id, model) => setup.agents?.[id]?.includes(model) ?? true,
    },
    finds: async (command) => (setup.commands ?? []).includes(command),
    applied: () => void applied.push([...ring.keys()]),
    keys: cachedKeyring(() => load(keyring)),
    secrets: mcpSecrets(() =>
      load({
        lookup: (server, header) => keyring.lookup(`mcp/${server}/${header}`),
        store: (server, header, value) => keyring.store(`mcp/${server}/${header}`, value),
        clear: (server, header) => keyring.clear(`mcp/${server}/${header}`),
      }),
    ),
    call: setup.call,
    ...(setup.now ? { now: setup.now } : {}),
    window: () => ({
      askForCopy: async (card) => {
        cards.push(card);
        return setup.answer
          ? setup.answer(card)
          : { raises: [], servers: card.servers.map(({ name }) => name), replaceKeys: [] };
      },
      say: (heading, body) => void said.push(`${heading}: ${body}`),
    }),
    log: (line) => void log.push(line),
  });
  return {
    host,
    file,
    ring,
    cards,
    said,
    log,
    refuses,
    applied,
    saved,
    settings: () => readSettings(file).settings,
    change: (over: Partial<Settings>) => void saveSettings(file, { ...readSettings(file).settings, ...over }),
  };
}

export type Setup = Partial<Omit<Parameters<typeof copyDevice>[2], 'call'>>;

/** Two devices on one wire: every request goes through `serveCopy`, as the node has it. `wire` is all that crossed. */
export async function withPair(
  setup: { pc?: Setup; phone?: Setup; rights?: string[] },
  body: (pair: {
    pc: ReturnType<typeof copyDevice>;
    phone: ReturnType<typeof copyDevice>;
    wire: { method: CopyMethod; text: string }[];
    dir: string;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-copy-'));
  const wire: { method: CopyMethod; text: string }[] = [];
  const to =
    (from: string, name: string, here: string, receiver: () => ReturnType<typeof copyDevice>): CopyCall =>
    async (_device, method, params) => {
      wire.push({ method, text: JSON.stringify(params) });
      const device = { id: from, name, rights: setup.rights ?? ['start'] } as unknown as Device;
      const value = await serveCopy(method, params, device, here, (request) =>
        receiver().host.receive(request),
      );
      wire.push({ method, text: JSON.stringify(value) });
      return value;
    };
  const folder = (name: string): string => {
    mkdirSync(join(dir, name));
    return join(dir, name);
  };
  const pc: ReturnType<typeof copyDevice> = copyDevice(folder('pc'), 'Test PC', {
    settings: SPOKEN,
    keys: { elbic: key('elbic'), elevenlabs: key('eleven') },
    ...setup.pc,
    call: to('dev_pc', 'Test PC', 'Test Phone', () => phone),
  });
  const phone: ReturnType<typeof copyDevice> = copyDevice(folder('phone'), 'Test Phone', {
    ...setup.phone,
    call: to('dev_phone', 'Test Phone', 'Test PC', () => pc),
  });
  try {
    await body({ pc, phone, wire, dir });
  } finally {
    pc.host.close();
    phone.host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const copyAll = async (pc: ReturnType<typeof copyDevice>) =>
  pc.host.page.send('dev_phone', 'Test Phone', await pc.host.page.stock());

export const outcomeOf = async (pc: ReturnType<typeof copyDevice>) => {
  const sent = await copyAll(pc);
  return sent.sent ? sent.outcome : sent;
};
