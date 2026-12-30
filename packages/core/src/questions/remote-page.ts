/**
 * The page of a card on another device (ADR 0066), fetched when the person presses "Open Page" or "Save as File…" and
 * never before.
 *
 * **On the wire.** `s.page {id, page, at}` answers one piece, `{size, at, data}`: the bytes from `at` on as base64, and how
 * many the whole page has. A sibling of `s.read` with the same right, `view`, checked for every piece. The name is that
 * of a line of session `id`; the origin has a file for it exactly as long as a line has it (`SessionStore.page`).
 *
 * **In pieces**, for a message on the channel holds 1 MiB and a chat shares the channel: over a slow relay its events wait
 * for one piece and not for a page.
 *
 * **Nothing the other device says is taken on trust.** The size is checked before the next piece is asked for, and the
 * whole has to have the SHA-256 the page is named after. What arrives is a string in memory; no file is written.
 *
 * No `gi://`.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import { base64ToBytes, bytesToBase64 } from '../bytes-base64.ts';
import { PAGE_MAX_BYTES } from '../fragment/page.ts';
import { _, fmt } from '../i18n.ts';

export const METHOD_PAGE = 's.page';

/** Of the page, before base64. */
export const PAGE_PIECE_BYTES = 128 * 1024;
/** What a newer origin may send at once. */
const PIECE_MAX_BYTES = 512 * 1024;
const PIECE_MAX_CHARS = Math.ceil(PIECE_MAX_BYTES / 3) * 4;

export interface WirePagePiece {
  /** Bytes of the whole page. */
  readonly size: number;
  readonly at: number;
  /** Base64. */
  readonly data: string;
}

/** The piece from byte `at` on, or `null` when the page has none there. */
export function toWirePagePiece(html: string, at: number): WirePagePiece | null {
  const bytes = Buffer.from(html, 'utf8');
  if (at >= bytes.length || bytes.length > PAGE_MAX_BYTES) return null;
  return { size: bytes.length, at, data: bytesToBase64(bytes.subarray(at, at + PAGE_PIECE_BYTES)) };
}

/**
 * Why there is no page. `refused`: that device does not let this one look. `gone`: it has no such page. `old`: its Lotsman
 * is from before this. `old-host`: the background process of this device is. `damaged`: what came is not that page.
 * `broken`: no answer.
 */
export type PageProblemThere = 'refused' | 'gone' | 'old' | 'old-host' | 'damaged' | 'broken';

export class RemotePageError extends Error {
  readonly problem: PageProblemThere;
  constructor(problem: PageProblemThere) {
    super(`no page: ${problem}`);
    this.problem = problem;
  }
}

/** The code a `devices.page` fails with when the process that holds the link does not know the call. */
export const OLD_HOST = 'old-host';

const PROBLEMS: Readonly<Record<string, PageProblemThere>> = {
  forbidden: 'refused',
  'unknown-session': 'gone',
  'unknown-page': 'gone',
  'unknown-method': 'old',
  [OLD_HOST]: 'old-host',
};

function readPiece(value: unknown, at: number, size: number | null): { size: number; bytes: Uint8Array } {
  const piece = (typeof value === 'object' ? value : null) as Partial<
    Record<keyof WirePagePiece, unknown>
  > | null;
  const whole = piece?.size;
  const data = piece?.data;
  if (
    !Number.isSafeInteger(whole) ||
    (whole as number) < 1 ||
    (whole as number) > PAGE_MAX_BYTES ||
    (size !== null && whole !== size) ||
    piece?.at !== at ||
    typeof data !== 'string' ||
    data.length > PIECE_MAX_CHARS
  )
    throw new RemotePageError('damaged');
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(data);
  } catch {
    throw new RemotePageError('damaged');
  }
  if (bytes.length === 0 || at + bytes.length > (whole as number)) throw new RemotePageError('damaged');
  return { size: whole as number, bytes };
}

/**
 * Fetch the page `name` piece by piece through `ask`. `isWanted` is asked before each piece: when nobody waits for the page
 * any more, no more of it is fetched and the result is `null`. Throws a `RemotePageError`.
 */
export async function fetchPage(
  name: string,
  ask: (at: number) => Promise<unknown>,
  isWanted: () => boolean = () => true,
): Promise<string | null> {
  const pieces: Uint8Array[] = [];
  let size: number | null = null;
  for (let at = 0; size === null || at < size;) {
    if (!isWanted()) return null;
    let answer: unknown;
    try {
      answer = await ask(at);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      throw new RemotePageError(
        (typeof code === 'string' && Object.hasOwn(PROBLEMS, code) && PROBLEMS[code]) || 'broken',
      );
    }
    const piece = readPiece(answer, at, size);
    size = piece.size;
    pieces.push(piece.bytes);
    at += piece.bytes.length;
  }
  const whole = Buffer.concat(pieces);
  if (createHash('sha256').update(whole).digest('hex').slice(0, name.length) !== name)
    throw new RemotePageError('damaged');
  return whole.toString('utf8');
}

/** The sentence for the card. */
export function remotePageText(error: unknown, device: string): string {
  const problem = error instanceof RemotePageError ? error.problem : 'broken';
  const texts: Readonly<Record<PageProblemThere, string>> = {
    refused: _('{device} does not show its sessions to this device.'),
    gone: _('The page is not on {device} any more.'),
    old: _('Lotsman on {device} is too old to send pages. Update it there.'),
    'old-host': _('The background service of Lotsman on this device is older than this window. Restart it.'),
    damaged: _('What {device} sent is not this page.'),
    broken: _('The page did not arrive from {device}. Check the connection and try again.'),
  };
  return fmt(texts[problem], { device });
}
