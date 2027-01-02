/** What a page may cost. Pure: the numbers of ADR 0066 and the checks that need nothing else. */

import { PAGE_MAX_BYTES } from '@lotsman/core';

const MIB = 1024 ** 2;

/** The page as a file, in bytes of UTF-8. An agent hears the same number (`@lotsman/core`). */
export { PAGE_MAX_BYTES };

/** Everything of the page together: the viewer, WebKit's processes and bubblewrap. No swap on top. */
export const PAGE_MEMORY_MAX = 1024 * MIB;

/**
 * No less, whatever the device has. A page of 2 MB, a long table, needs 530 MB on a phone's screen and ends at 512; a
 * small form needs 150 (measured 2026-12-30).
 */
export const PAGE_MEMORY_MIN = 640 * MIB;

/**
 * What one page may use on a device with `totalBytes`: an eighth. A page that runs away is at its limit in a second,
 * before anybody looks at the memory, so on 6 GB it must not be able to take what is usually free there.
 */
export function pageMemoryMax(totalBytes: number): number {
  const share = Math.floor(totalBytes / 8 / MIB) * MIB;
  return Math.min(PAGE_MEMORY_MAX, Math.max(PAGE_MEMORY_MIN, share));
}

/** Processes and threads. A page in WebKit has about 80; a fork loop ends here. */
export const PAGE_TASKS_MAX = 256;

/** One message between the page and its host, as JSON text. */
export const MESSAGE_MAX_CHARS = 64 * 1024;

/** One line from a viewer. JSON may write a character as six, and nothing a viewer says is longer than a message. */
export const LINE_MAX_CHARS = 6 * MESSAGE_MAX_CHARS + 1024;

/** What an address may be long, in a report of a link or of a way out that was refused. */
export const ADDRESS_MAX_CHARS = 2048;

export type SizeProblem = 'empty' | 'too-large';

/** What is wrong with the page before anything is started, or `null`. */
export function sizeProblem(html: string): SizeProblem | null {
  if (html.trim() === '') return 'empty';
  // UTF-8 is never shorter than the string: a huge one is not encoded to be measured.
  if (html.length > PAGE_MAX_BYTES) return 'too-large';
  return new TextEncoder().encode(html).length > PAGE_MAX_BYTES ? 'too-large' : null;
}

/**
 * A line of text from somebody else, for our own header bar: one line, no control characters, none that turn the
 * direction of the text around, and an end.
 */
export function barText(text: string, max = 120): string {
  const plain = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = [...plain];
  return characters.length <= max ? plain : `${characters.slice(0, max - 1).join('')}…`;
}
