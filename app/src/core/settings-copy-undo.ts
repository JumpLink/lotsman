/**
 * The way back after settings came from another device (ADR 0070, point 10): for seven days, or until the next
 * copy. `settings-copy.json` in the state directory says which settings changed, from what to what; no secret is among
 * them. **A key that was replaced stays in the keyring**, in an entry of its own together with the one that came:
 * so a key the person changed since is told from the copied one, and is left alone. An MCP server and its keys are
 * taken back together or not at all: a key must not end up with an address it was not meant for. So a server somebody
 * signed in to since, or gave another key, stays with it.
 */

import { readFileSync, rmSync } from 'node:fs';

import { isVendorKey, mcpKeyParts, storedFor, withServer, type CopyKey } from './copied-servers.ts';
import { isOverride, parseGlobalMcp, type GlobalMcpEntry } from './global-mcp.ts';
import { writePrivateFile } from './private-file.ts';
import { isCopyField, type CopyField } from './settings-copy.ts';
import { parseSettings, withGlobalMcp, type Settings, type SettingsRead } from './settings.ts';

export const COPY_UNDO_MS = 7 * 24 * 60 * 60_000;

export interface KeptCopy {
  readonly from: string;
  readonly fields: readonly {
    readonly field: CopyField;
    readonly before: unknown;
    readonly after: unknown;
  }[];
  /** The person's own entries of these names; `null`: there was none. */
  readonly servers: readonly {
    readonly name: string;
    readonly before: GlobalMcpEntry | null;
    readonly after: GlobalMcpEntry;
  }[];
  /** Every place of the servers above is among them, also one that stayed as it was. */
  readonly keys: readonly ({ readonly key: CopyKey } & KeptKey)[];
}

/** What was in the keyring and what the copy put there; `null`: nothing. */
interface KeptKey {
  readonly before: string | null;
  readonly after: string | null;
}

/** The last copy, as the Devices page names it. */
export interface LastCopy {
  readonly from: string;
  readonly at: number;
}

/** What was kept because the person changed it after the copy. */
export interface UndoneCopy {
  readonly keptFields: readonly CopyField[];
  readonly keptServers: readonly string[];
  readonly keptKeys: readonly CopyKey[];
}

/** The keyring: a key as it is now, and the entry beside it. Each asks anew and rejects when it cannot. */
export interface UndoKeys {
  available(): Promise<boolean>;
  read(key: CopyKey): Promise<string | null>;
  store(key: CopyKey, value: string): Promise<void>;
  clear(key: CopyKey): Promise<void>;
  readKept(key: CopyKey): Promise<string | null>;
  storeKept(key: CopyKey, text: string): Promise<void>;
  clearKept(key: CopyKey): Promise<void>;
}

export interface CopyUndoOptions {
  readonly file: string;
  readonly now: () => number;
  readonly read: () => SettingsRead;
  readonly save: (settings: Settings) => void;
  readonly keys: UndoKeys;
}

interface UndoFile extends LastCopy {
  readonly fields: KeptCopy['fields'];
  readonly servers: KeptCopy['servers'];
  readonly keys: readonly CopyKey[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class CopyUndo {
  readonly #options: CopyUndoOptions;

  constructor(options: CopyUndoOptions) {
    this.#options = options;
  }

  /** The copy that can be undone; `null` without one, or when it is too old. */
  last(): LastCopy | null {
    const file = this.#read();
    return file && !this.#isOld(file) ? { from: file.from, at: file.at } : null;
  }

  /** Remember what a copy is about to change, instead of the copy before it. */
  async keep({ from, fields, servers, keys }: KeptCopy): Promise<void> {
    await this.#forget();
    const file: UndoFile = {
      from,
      at: this.#options.now(),
      fields,
      servers,
      keys: keys.map(({ key }) => key),
    };
    // First the file, so that an entry in the keyring is never there without something that names it.
    writePrivateFile(
      this.#options.file,
      `${JSON.stringify({ version: 1, ...file }, null, 2)}\n`,
      'settings-copy',
    );
    try {
      for (const { key, before, after } of keys)
        await this.#options.keys.storeKept(key, JSON.stringify({ before, after }));
    } catch (error) {
      // That copy does not happen, so there is nothing to offer an undo for.
      await this.#forget().catch(() => undefined);
      throw error;
    }
  }

  /** Put back what the last copy changed; `null` when there is none. Also after a copy, or an undo, that broke off. */
  async run(): Promise<UndoneCopy | null> {
    const file = this.#read();
    if (!file) return null;
    const { keys, read, save } = this.#options;
    const { settings, problem } = read();
    if (problem !== null) throw new Error(problem);
    const keptFields: CopyField[] = [];
    const next: Record<string, unknown> = { ...settings };
    for (const { field, before, after } of file.fields) {
      // A failed copy is taken back with the settings still as they were.
      if (same(settings[field], before)) continue;
      if (!same(settings[field], after)) keptFields.push(field);
      else if (before === undefined) delete next[field];
      else next[field] = before;
    }
    const parsed = parseSettings(JSON.stringify(next));
    if ('problem' in parsed) throw new Error(parsed.problem);
    const keptServers: string[] = [];
    let servers = settings.mcpServers ?? [];
    for (const { name, before, after } of file.servers) {
      const now = servers.find((entry) => entry.name === name) ?? null;
      if (same(now, before)) continue;
      const places = [after, ...(before ? [before] : [])].flatMap((entry) =>
        isOverride(entry) ? [] : storedFor(entry),
      );
      const all = [...places, ...file.keys.filter((key) => mcpKeyParts(key)?.server === name)];
      if (same(now, after) && !(await this.#isKeyChanged(all))) servers = withServer(servers, name, before);
      else keptServers.push(name);
    }
    const keptKeys: CopyKey[] = [];
    const back: { key: CopyKey; before: string | null }[] = [];
    for (const key of file.keys) {
      const server = mcpKeyParts(key)?.server;
      if (server !== undefined && keptServers.includes(server)) continue;
      const kept = readKept(await keys.readKept(key));
      if (!kept) continue;
      const now = await keys.read(key);
      if (now === kept.before) continue;
      // An empty place is one that was cleared on the way, or a copied key the person threw out.
      if (now === kept.after || now === null) back.push({ key, before: kept.before });
      else keptKeys.push(key);
    }
    // First out with the keys, then the settings, then the earlier keys: no server is there with another one's key.
    for (const { key } of back) await keys.clear(key);
    // Somebody may have changed a setting while the keyring was asked. A second try puts the keys back as well.
    if (!same(read().settings, settings)) throw new Error('the settings changed meanwhile');
    const after = withGlobalMcp(parsed.settings, servers);
    if (!same(after, settings)) save(after);
    for (const { key, before } of back) if (before !== null) await keys.store(key, before);
    await this.#forget();
    return { keptFields, keptServers, keptKeys };
  }

  /** Whether one of these places holds something that neither was there before the copy nor came with it. */
  async #isKeyChanged(places: readonly CopyKey[]): Promise<boolean> {
    const { keys } = this.#options;
    if (!(await keys.available())) return false;
    for (const key of new Set(places)) {
      const now = await keys.read(key);
      const kept = readKept(await keys.readKept(key));
      if (now !== null && now !== kept?.before && now !== kept?.after) return true;
    }
    return false;
  }

  /** Remove what is too old. Called at start. */
  async expire(): Promise<void> {
    const file = this.#read();
    if (file && this.#isOld(file)) await this.#forget();
  }

  #isOld({ at }: LastCopy): boolean {
    const age = this.#options.now() - at;
    return age > COPY_UNDO_MS || age < -COPY_UNDO_MS;
  }

  /** The entries go before the file that names them. */
  async #forget(): Promise<void> {
    const file = this.#read();
    if (!file) return;
    for (const key of file.keys) await this.#options.keys.clearKept(key);
    rmSync(this.#options.file, { force: true });
  }

  #read(): UndoFile | null {
    try {
      // `vendors`: what the first version called `keys`, before there were servers.
      const {
        version,
        from,
        at,
        fields,
        servers = [],
        vendors,
        keys = vendors,
      } = JSON.parse(readFileSync(this.#options.file, 'utf8')) as {
        version?: unknown;
        vendors?: unknown;
      } & Partial<UndoFile>;
      if (version !== 1 || typeof from !== 'string' || typeof at !== 'number') return null;
      if (!Array.isArray(fields) || !Array.isArray(servers) || !Array.isArray(keys)) return null;
      return {
        from,
        at,
        fields: fields.filter((entry) => typeof entry?.field === 'string' && isCopyField(entry.field)),
        servers: servers.filter(isKeptServer),
        keys: keys.filter(
          (key) => typeof key === 'string' && (isVendorKey(key) || mcpKeyParts(key as CopyKey) !== null),
        ),
      };
    } catch {
      return null;
    }
  }
}

/** An entry of this file, which a hand may have changed: what goes back into the settings is checked. */
function isKeptServer(entry: Partial<KeptCopy['servers'][number]> | null): boolean {
  const { name, before, after } = entry ?? {};
  const isEntry = (value: unknown): boolean => Array.isArray(parseGlobalMcp([value], true));
  return typeof name === 'string' && isEntry(after) && (before === null || isEntry(before));
}

function readKept(text: string | null): KeptKey | null {
  if (text === null) return null;
  try {
    const { before, after } = JSON.parse(text) as { before?: unknown; after?: unknown };
    const isText = (value: unknown): value is string | null => value === null || typeof value === 'string';
    return isText(before) && isText(after) ? { before, after } : null;
  } catch {
    return null;
  }
}
