/**
 * The folders a device browses in "Run where?" (#323): names of visible subfolders, nothing else —
 * no files, no sizes, no hidden entries. Asked under the `start` right, which already lets a device
 * run an agent in any of them.
 */

import { readdirSync } from 'node:fs';

export interface FolderList {
  /** The folder as asked. */
  readonly path: string;
  /** Its visible subfolders, sorted. */
  readonly dirs: readonly string[];
}

/** At most this many names; a huge folder is typed into, not scrolled. */
const MAX_DIRS = 500;

const usable = (name: string): boolean => name !== '' && !name.startsWith('.') && !name.includes('/');

/** The subfolders of `path` on this machine. Throws for a relative path or one that is no folder. */
export function listFolders(path: string): FolderList {
  if (!path.startsWith('/')) throw new Error('the folder is not an absolute path');
  const dirs = readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && usable(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_DIRS);
  return { path, dirs };
}

/** `folders`' answer, checked: malformed is `null`, odd names are dropped. */
export function parseFolderList(value: unknown): FolderList | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v['path'] !== 'string' || !Array.isArray(v['dirs'])) return null;
  return {
    path: v['path'],
    dirs: v['dirs'].filter((d): d is string => typeof d === 'string' && usable(d)),
  };
}

/** The folder above `path`, or null at the root. POSIX paths, as `listFolders` takes them. */
export function parentFolder(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '');
  if (trimmed === '') return null;
  const cut = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}

/** `dir` inside `path`. */
export function joinFolder(path: string, dir: string): string {
  return `${path.replace(/\/+$/, '')}/${dir}`;
}
