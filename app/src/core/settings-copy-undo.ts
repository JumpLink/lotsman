/**
 * The way back after settings came from another device (ADR 0070, point 10): for seven days, or until the next
 * copy. `settings-copy.json` in the state directory says which settings changed, from what to what; no secret is among
 * them. **A key that was replaced stays in the keyring**, in an entry of its own together with the one that came:
 * so a key the person changed since is told from the copied one, and is left alone.
 */

import { readFileSync, rmSync } from 'node:fs';

import { HEARING_VENDORS, type SpeechVendor } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';
import { isCopyField, type CopyField } from './settings-copy.ts';
import { parseSettings, type Settings, type SettingsRead } from './settings.ts';

export const COPY_UNDO_MS = 7 * 24 * 60 * 60_000;

export interface KeptCopy {
  readonly from: string;
  readonly fields: readonly {
    readonly field: CopyField;
    readonly before: unknown;
    readonly after: unknown;
  }[];
  readonly keys: readonly {
    readonly vendor: SpeechVendor;
    readonly before: string | null;
    readonly after: string;
  }[];
}

/** The last copy, as the Devices page names it. */
export interface LastCopy {
  readonly from: string;
  readonly at: number;
}

/** What was kept because the person changed it after the copy. */
export interface UndoneCopy {
  readonly keptFields: readonly CopyField[];
  readonly keptKeys: readonly SpeechVendor[];
}

/** The keyring: a key as it is now, and the entry beside it. Each asks anew and rejects when it cannot. */
export interface UndoKeys {
  read(vendor: SpeechVendor): Promise<string | null>;
  store(vendor: SpeechVendor, key: string): Promise<void>;
  clear(vendor: SpeechVendor): Promise<void>;
  readKept(vendor: SpeechVendor): Promise<string | null>;
  storeKept(vendor: SpeechVendor, text: string): Promise<void>;
  clearKept(vendor: SpeechVendor): Promise<void>;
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
  readonly vendors: readonly SpeechVendor[];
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
  async keep({ from, fields, keys }: KeptCopy): Promise<void> {
    await this.#forget();
    const file: UndoFile = {
      from,
      at: this.#options.now(),
      fields,
      vendors: keys.map(({ vendor }) => vendor),
    };
    // First the file, so that an entry in the keyring is never there without something that names it.
    writePrivateFile(
      this.#options.file,
      `${JSON.stringify({ version: 1, ...file }, null, 2)}\n`,
      'settings-copy',
    );
    try {
      for (const { vendor, before, after } of keys)
        await this.#options.keys.storeKept(vendor, JSON.stringify({ before, after }));
    } catch (error) {
      // That copy does not happen, so there is nothing to offer an undo for.
      await this.#forget().catch(() => undefined);
      throw error;
    }
  }

  /** Put back what the last copy changed; `null` when there is none. */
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
    const keptKeys: SpeechVendor[] = [];
    for (const vendor of file.vendors) {
      const kept = readKept(await keys.readKept(vendor));
      if (!kept) continue;
      const now = await keys.read(vendor);
      if (now === kept.before) continue;
      if (now !== kept.after) keptKeys.push(vendor);
      else if (kept.before === null) await keys.clear(vendor);
      else await keys.store(vendor, kept.before);
    }
    if (!same(next, settings)) save(parsed.settings);
    await this.#forget();
    return { keptFields, keptKeys };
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
    for (const vendor of file.vendors) await this.#options.keys.clearKept(vendor);
    rmSync(this.#options.file, { force: true });
  }

  #read(): UndoFile | null {
    try {
      const { version, from, at, fields, vendors } = JSON.parse(readFileSync(this.#options.file, 'utf8')) as {
        version?: unknown;
      } & Partial<UndoFile>;
      if (version !== 1 || typeof from !== 'string' || typeof at !== 'number') return null;
      if (!Array.isArray(fields) || !Array.isArray(vendors)) return null;
      return {
        from,
        at,
        fields: fields.filter((entry) => typeof entry?.field === 'string' && isCopyField(entry.field)),
        vendors: HEARING_VENDORS.filter((vendor) => vendors.includes(vendor)),
      };
    } catch {
      return null;
    }
  }
}

function readKept(text: string | null): { before: string | null; after: string } | null {
  if (text === null) return null;
  try {
    const { before, after } = JSON.parse(text) as { before?: unknown; after?: unknown };
    if (typeof after !== 'string' || (before !== null && typeof before !== 'string')) return null;
    return { before, after };
  } catch {
    return null;
  }
}
