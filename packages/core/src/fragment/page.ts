/**
 * The page of a fragment (ADR 0066 point 6): how an agent hands one over, and how it is read. The agent writes a
 * small one into the call and names a file for a larger one.
 *
 * **A file is read once, at the call, and by us.** What is shown later is what it held then. It has to lie in the
 * session's own folders: the agent can read more than that, but what it names here is copied and kept, so a wrong
 * path must not take a file of the person's along. Links are resolved first, and what was opened is compared with
 * what the path leads to afterwards, so one that is changed in between does not lead out either.
 *
 * What is said about a mistake is for a model, in English and not translated.
 */

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

import { currentSandboxFacts, isSandboxed } from '../agents/sandbox.ts';
import type { Checker } from './checker.ts';

/** The most a page may have, in bytes of UTF-8. */
export const PAGE_MAX_BYTES = 2 * 1024 * 1024;
/** What of that may stand in the call itself. An agent tells its calls several times, each with all of its input. */
export const PAGE_INLINE_BYTES = 64 * 1024;
const PATH_MAX = 4096;

/** What an agent gives: the page, or where it is. */
export type PageSource = { readonly html: string } | { readonly file: string };

export const PAGE_FORMAT =
  '{"kind":"page","file":"/path/to/report.html"} ' +
  `(or "html":"<!doctype html>…" instead of "file", up to ${PAGE_INLINE_BYTES / 1024} KB; once in a fragment. One HTML ` +
  'page with a layout or a behaviour of its own, for what the other kinds cannot show. The file: absolute path, ends ' +
  `in .html, at most ${PAGE_MAX_BYTES / 1024 / 1024} MB, in the working folder or $TMPDIR, read now and kept as it is. ` +
  'The card has a button that opens it in a window of its own; nothing opens by itself. It runs shut in: everything ' +
  'has to be inside the one file, scripts, styles and data: pictures too; no network, no files, no storage. It gets ' +
  'light or dark by prefers-color-scheme and may be 360 px narrow. A link asks the person first. ' +
  'parent.postMessage({"jsonrpc":"2.0","method":"ui/message","params":{"role":"user","content":[{"type":"text",' +
  '"text":"…"}]}},"*") puts text into the person\'s message, which they send or not. A screen reader cannot read the ' +
  'page, and some devices do not open it: what matters goes into the summary)';

const isPage = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'page';

/**
 * `value` without the contents of its pages, and the blocks that had them: a page is not measured, looked through or
 * kept with the data.
 */
export function withoutPages(value: unknown): {
  readonly rest: unknown;
  readonly pages: readonly GivenPage[];
} {
  const blocks = (value as { blocks?: unknown } | null | undefined)?.blocks;
  if (!Array.isArray(blocks) || !blocks.some(isPage)) return { rest: value, pages: [] };
  const pages: GivenPage[] = [];
  const lean = blocks.map((block: unknown, index) => {
    if (!isPage(block)) return block;
    pages.push({ path: `blocks[${index}]`, block });
    return { kind: 'page' };
  });
  return { rest: { ...(value as object), blocks: lean }, pages };
}

export interface GivenPage {
  readonly path: string;
  readonly block: Readonly<Record<string, unknown>>;
}

/** Reads what the agent wrote into its page block. What is wrong goes to `checker`. */
export function readPageSource(checker: Checker, { path, block }: GivenPage): PageSource | null {
  const { html, file } = checker.fields(block, path, ['kind', 'html', 'file']) ?? {};
  if ((html === undefined) === (file === undefined)) {
    checker.problem(path, 'needs either "html" or "file"');
    return null;
  }
  if (html !== undefined) {
    if (typeof html !== 'string' || html.trim() === '') {
      checker.problem(`${path}.html`, 'must be an HTML page');
      return null;
    }
    const bytes = Buffer.byteLength(html);
    if (bytes > PAGE_INLINE_BYTES) {
      const many = `has ${bytes} bytes, at most ${PAGE_INLINE_BYTES} are possible in the call`;
      checker.problem(`${path}.html`, `${many}: write it to a file and give "file"`);
      return null;
    }
    return { html };
  }
  if (typeof file !== 'string' || file.length > PATH_MAX || file.includes('\0') || !isAbsolute(file)) {
    checker.problem(`${path}.file`, 'must be an absolute path');
    return null;
  }
  if (!/\.html?$/i.test(file)) {
    checker.problem(`${path}.file`, 'must end in .html');
    return null;
  }
  return { file };
}

/** The name a page is kept under (`isPageName`). */
export const pageName = (html: string): string =>
  createHash('sha256').update(html).digest('hex').slice(0, 32);

/** Whether `real` lies in `folder`; both without links. */
function isIn(real: string, folder: string): boolean {
  const way = relative(folder, real);
  return way !== '' && way !== '..' && !way.startsWith('../') && !isAbsolute(way);
}

const realFolders = (folders: readonly string[]): string[] =>
  folders.flatMap((folder) => {
    try {
      return [realpathSync(folder)];
    } catch {
      return [];
    }
  });

/** Where `file` really is, or what is wrong with it. `folders`: it has to lie in one of them; `null`: not known here. */
function look(
  file: string,
  folders: readonly string[] | null,
): { readonly real: string; readonly ino: number } | { readonly problem: string } {
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    // The agent may be outside the Flatpak, and `/tmp` there is another one than in here.
    const isHidden = file.startsWith('/tmp/') && isSandboxed(currentSandboxFacts());
    return {
      problem: isHidden
        ? 'this app cannot see /tmp; put the file in the working folder, or give the page as html'
        : 'there is no such file',
    };
  }
  // Before anything else is said about it: what lies outside is not described.
  if (folders !== null && !realFolders(folders).some((folder) => isIn(real, folder)))
    return { problem: `must lie in ${folders.join(' or ')}, also after its links are followed` };
  try {
    const { size, ino, ...stat } = lstatOf(real);
    if (!stat.isFile) return { problem: 'must be an ordinary file' };
    if (size === 0) return { problem: 'is empty' };
    if (size > PAGE_MAX_BYTES)
      return { problem: `has ${size} bytes, at most ${PAGE_MAX_BYTES} are possible` };
    return { real, ino };
  } catch {
    return { problem: 'cannot be read' };
  }
}

function lstatOf(path: string): { isFile: boolean; size: number; ino: number } {
  const stat = lstatSync(path);
  return { isFile: stat.isFile(), size: stat.size, ino: stat.ino };
}

/** What is wrong with the file of a page, for the agent; `null` for nothing. It is looked at and not read. */
export function pageFileProblem(file: string, folders: readonly string[] | null): string | null {
  const found = look(file, folders);
  return 'problem' in found ? found.problem : null;
}

/** The page in `file`, or `null`. Never more than the limit is read, and never from outside `folders`. */
export function readPageFile(file: string, folders: readonly string[]): string | null {
  const found = look(file, folders);
  if ('problem' in found) return null;
  let handle: number | null = null;
  try {
    // Not through a link put there since, and without waiting for a pipe.
    handle = openSync(found.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(handle);
    if (!stat.isFile() || stat.ino !== found.ino) return null;
    const room = Buffer.alloc(PAGE_MAX_BYTES + 1);
    let size = 0;
    while (size < room.length) {
      const read = readSync(handle, room, size, room.length - size, null);
      if (read === 0) break;
      size += read;
    }
    // A folder on the way may have become a link after the look: then the path leads elsewhere now, or did.
    const now = look(file, folders);
    if ('problem' in now || now.real !== found.real || now.ino !== found.ino) return null;
    const html = size > PAGE_MAX_BYTES ? '' : room.toString('utf8', 0, size);
    // Bytes that are no UTF-8 become three each, and then it may be too large after all.
    return html.trim() === '' || Buffer.byteLength(html) > PAGE_MAX_BYTES ? null : html;
  } catch {
    return null;
  } finally {
    if (handle !== null) closeSync(handle);
  }
}
