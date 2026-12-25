/**
 * Old temporary files (ADR 0057 point 17): look through the folders for temporary files, and remove what a
 * person said yes to. The rules are `@lotsman/core`'s `disk/old-files.ts`; this file runs the scripts, a few
 * hundred names at a time, so that neither a look nor a removal of very many is one long step.
 *
 * **The folders are always handed in**: the window passes `/tmp` and `/var/tmp`, a test one of its own.
 */

import {
  isInside,
  isPlainName,
  OLD_LIST_SCRIPT,
  OLD_LOOK_SCRIPT,
  OLD_REMOVE_SCRIPT,
  OLD_USE_SCRIPT,
  oldKeptBecause,
  oldLeftFrom,
  oldLooksFrom,
  oldNamesFrom,
  oldUseFrom,
  QUIET_MS,
  type OldFile,
  type OldKept,
  type OldRoot,
  type OldUse,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';

const LIST_MS = 20_000;
const USE_MS = 20_000;
/** One look at a few hundred names. One huge folder among them may take all of it, and is then kept. */
const PART_MS = 40_000;
/** The whole look. What was not reached by then is not shown, and the page says so. */
const LOOK_MS = 60_000;
const AT_ONCE = 400;
/** So little is removed between two looks at what programs do that the answer is a second old at most. */
const REMOVE_AT_ONCE = 200;
const REMOVE_FILES = 5000;

export interface OldFilesOptions {
  readonly roots: readonly string[];
  /** The folders sessions work in. */
  readonly folders: readonly string[];
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: number, total: number) => void;
  readonly now?: () => number;
}

export interface OldFilesLook {
  readonly roots: readonly OldRoot[];
  readonly files: readonly OldFile[];
  /** Programs that let nobody see what they use. Because of them nothing is offered. */
  readonly blind: readonly string[];
  /** There is more than was looked at. */
  readonly more: boolean;
}

export interface OldFilesRemoval {
  readonly removed: readonly OldFile[];
  readonly stayed: readonly OldFile[];
}

const lines = (...all: readonly string[]): string => `${all.join('\n')}\n`;

async function run(
  script: string,
  input: string,
  limitMs: number | null,
  signal?: AbortSignal,
): Promise<string> {
  const { stdout } = await runQuietly(['sh', '-c', script], {
    input,
    limitMs,
    ...(signal ? { signal } : {}),
  });
  return stdout;
}

const usedNow = async (roots: readonly string[], signal?: AbortSignal): Promise<OldUse | null> =>
  oldUseFrom(await run(OLD_USE_SCRIPT, lines(...roots), USE_MS, signal));

const nothing = { bytes: 0, files: 0, changedAt: 0, byHand: 0, handNames: [] } as const;

/** Look at `names` in `root` and judge each. One that is gone has no answer. */
async function judge(
  root: string,
  names: readonly string[],
  use: OldUse | null,
  { folders, signal, now = Date.now }: Omit<OldFilesOptions, 'roots' | 'onProgress'>,
): Promise<readonly OldFile[]> {
  const isUnknown = (name: string): OldFile => ({
    root,
    name,
    kind: 'other',
    ...nothing,
    because: ['unknown'] satisfies OldKept[],
  });
  const plain = names.filter(isPlainName);
  const odd = names.filter((name) => !isPlainName(name)).map(isUnknown);
  if (plain.length === 0) return odd;
  const looks = oldLooksFrom(await run(OLD_LOOK_SCRIPT, lines(root, ...plain), PART_MS, signal));
  if (looks === null) return [...odd, ...plain.map(isUnknown)];
  const isTold = use !== null && use.blind.length === 0;
  const files = looks.map((look): OldFile => {
    const { name, kind, bytes, files: count, changedAt, byHand, handNames } = look;
    const path = `${root}/${name}`;
    const used = use?.has(root, name) ? true : isTold ? false : null;
    const inSession = folders.some((folder) => isInside(folder, path));
    const because = oldKeptBecause(look, { used, inSession }, now());
    return { root, name, kind, bytes, files: count, changedAt, byHand, handNames, because };
  });
  return [...odd, ...files];
}

export async function lookAtOldFiles(options: OldFilesOptions): Promise<OldFilesLook> {
  const { signal, onProgress } = options;
  const begun = Date.now();
  const found = oldNamesFrom(await run(OLD_LIST_SCRIPT, lines(...options.roots), LIST_MS, signal));
  if (found === null) throw new Error('the folders for temporary files could not be listed');
  const use = await usedNow(
    found.map(({ path }) => path),
    signal,
  );
  const total = found.reduce((sum, { names }) => sum + names.length, 0);
  const files: OldFile[] = [];
  let done = 0;
  for (const { path, names } of found) {
    for (let at = 0; at < names.length; at += AT_ONCE) {
      if (signal?.aborted || Date.now() - begun > LOOK_MS) break;
      const part = names.slice(at, at + AT_ONCE);
      files.push(...(await judge(path, part, use, options)));
      done += part.length;
      onProgress?.(done, total);
    }
  }
  return {
    roots: found.map(({ path, inMemory }) => ({ path, inMemory })),
    files,
    blind: use?.blind ?? [],
    more: done < total,
  };
}

/** Parts small enough that what was seen right before is still true at their end. */
export function* partsOf(chosen: readonly OldFile[]): Generator<readonly OldFile[]> {
  let part: OldFile[] = [];
  let count = 0;
  for (const file of chosen) {
    if (
      part.length > 0 &&
      (part.length >= REMOVE_AT_ONCE || count + file.files > REMOVE_FILES || part[0]!.root !== file.root)
    ) {
      yield part;
      part = [];
      count = 0;
    }
    part.push(file);
    count += file.files;
  }
  if (part.length > 0) yield part;
}

/**
 * Remove `chosen`, which a person said yes to. Right before each few, everything is looked at again: the programs,
 * what is in them, their age. Whatever gives a reason now stays, and is handed back with it.
 */
export async function removeOldFiles(
  chosen: readonly OldFile[],
  options: Omit<OldFilesOptions, 'folders' | 'signal'> & { readonly folders: () => readonly string[] },
): Promise<OldFilesRemoval> {
  const now = options.now ?? Date.now;
  // Only what a look at these very folders can have shown.
  const roots = (oldNamesFrom(await run(OLD_LIST_SCRIPT, lines(...options.roots), LIST_MS)) ?? []).map(
    ({ path }) => path,
  );
  const removed: OldFile[] = [];
  const stayed: OldFile[] = [];
  const wanted = [...chosen].sort((a, b) => a.root.localeCompare(b.root));
  let done = 0;
  for (const part of partsOf(wanted)) {
    const root = part[0]!.root;
    const isKnown = roots.includes(root);
    const again = isKnown
      ? await judge(
          root,
          part.map(({ name }) => name),
          await usedNow([root]),
          { folders: options.folders(), now },
        )
      : part.map((file): OldFile => ({ ...file, because: ['unknown'] }));
    stayed.push(...again.filter(({ because }) => because.length > 0));
    const free = again.filter(({ because }) => because.length === 0);
    if (free.length > 0) {
      const limit = String(Math.floor((now() - QUIET_MS) / 1000));
      // No limit in time: ended halfway, half a folder would be left.
      const said = await run(OLD_REMOVE_SCRIPT, lines(root, limit, ...free.map(({ name }) => name)), null);
      const left = oldLeftFrom(said);
      for (const file of free) {
        if (left !== null && !left.has(file.name)) removed.push(file);
        else stayed.push({ ...file, because: ['unknown'] });
      }
    }
    done += part.length;
    options.onProgress?.(done, wanted.length);
  }
  return { removed, stayed };
}
