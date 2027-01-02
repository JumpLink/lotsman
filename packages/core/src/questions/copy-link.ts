/**
 * Copying settings to another device (ADR 0070): the three requests on the device channel, and who may send them.
 *
 * - `copy.offer` (sender to receiver): a ticket, settings and the names of keys. Answered at once: the person is
 *   asked, or why not. It needs `start` on the receiver, because a copied MCP server is a command that runs there.
 * - `copy.take` (receiver to sender), after the yes there: the answer holds the keys, once.
 * - `copy.done` (receiver to sender): what came of it.
 *
 * **Nothing here reads what is in them.** A window on each side does; this file checks who asks and how much it
 * is, and carries the rest. A key may be in an answer, so no answer and no error that is not ours is ever logged
 * or passed on as text.
 */

import { RpcError, type Device } from '@gjsify/peer';

import { knownRights } from '../devices.ts';
import { _, fmt } from '../i18n.ts';
import { noWindow, startRightProblem } from './offer-link.ts';
import { WindowRelay } from './window-relay.ts';

export const COPY_METHODS = ['copy.offer', 'copy.take', 'copy.done'] as const;
export type CopyMethod = (typeof COPY_METHODS)[number];

/** The largest request and answer, as JSON in UTF-16 units. */
export const COPY_MAX = 64 * 1024;

export const isCopyMethod = (value: unknown): value is CopyMethod =>
  (COPY_METHODS as readonly unknown[]).includes(value);

/** One request as the window gets it: who sends it, by this device's own list, and what was sent. */
export interface CopyRequest {
  readonly device: string;
  readonly name: string;
  readonly method: CopyMethod;
  readonly params: unknown;
}

/** The window's answer, or its no as a sentence for the person at the other device. */
export type CopyReply = { readonly value: unknown } | { readonly refused: string };

/** One request to a connected device; rejects with a sentence. Its own node's, or `listen`'s over the link. */
export type CopyCall = (device: string, method: CopyMethod, params: unknown) => Promise<unknown>;

/** What a device says that knows no copies. */
export function copyTooOld(name: string): string {
  return fmt(_('Lotsman on {device} is too old to take settings. Update it there.'), { device: name });
}

const size = (value: unknown): number => JSON.stringify(value)?.length ?? 0;

/**
 * Serve a `copy.*` request. `device` is the sender as this device's list has it now, `here` this device's name.
 * `receive` absent: no window here.
 */
export async function serveCopy(
  method: CopyMethod,
  params: unknown,
  device: Device | undefined,
  here: string,
  receive: ((request: CopyRequest) => Promise<CopyReply>) | undefined,
): Promise<unknown> {
  if (!device || device.revokedAt !== undefined) throw new RpcError('forbidden', 'device is revoked');
  // `copy.take` and `copy.done` need none: the person here chose that device, and the ticket says for what.
  if (method === 'copy.offer' && !knownRights(device).includes('start'))
    throw new RpcError('forbidden', startRightProblem(here));
  if (size(params) > COPY_MAX) throw new RpcError('malformed', 'these are too many settings');
  const failed = (): RpcError =>
    new RpcError('failed', fmt(_('Lotsman on {device} could not do that.'), { device: here }));
  let reply: CopyReply;
  try {
    reply = receive
      ? await receive({ device: device.id, name: device.name, method, params })
      : { refused: noWindow(here).message };
  } catch {
    // Not its text: it may quote what it could not handle.
    throw failed();
  }
  if ('refused' in reply) throw reply.refused === '' ? failed() : new RpcError('refused', reply.refused);
  return reply.value;
}

export type CopyRelay = WindowRelay<CopyRequest, CopyReply>;

/** `listen`'s side: it hands the requests to its window and keeps nothing of them. */
export function copyRelay(here: string, waitMs?: number): CopyRelay {
  return new WindowRelay<CopyRequest, CopyReply>({
    nobody: () => ({ refused: noWindow(here).message }),
    silent: () => ({
      refused: fmt(_('The Lotsman window on {device} did not answer.'), { device: here }),
    }),
    waitMs,
  });
}

/** A request as it crosses the local link, checked; `null` when it is none. */
export function parseCopyRequest(value: unknown): CopyRequest | null {
  const { device, name, method, params } = (value ?? {}) as Record<string, unknown>;
  if (typeof device !== 'string' || device === '' || typeof name !== 'string') return null;
  return isCopyMethod(method) ? { device, name, method, params } : null;
}

/** A window's answer as it crosses the local link. What is no answer is a no without words: `serveCopy` has them. */
export function parseCopyReply(value: unknown): CopyReply {
  const reply = (value ?? {}) as Record<string, unknown>;
  if (typeof reply['refused'] === 'string') return { refused: reply['refused'].slice(0, 1000) };
  if ('value' in reply && size(reply['value']) <= COPY_MAX) return { value: reply['value'] };
  return { refused: '' };
}
