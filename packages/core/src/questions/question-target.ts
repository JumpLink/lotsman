/**
 * Where a question is answered: one navigation target for every question, local or from another device
 * (ADR 0034).
 *
 * A question waits in a session's transcript as a card (a permission card or an `lotsman_ask_person`
 * card). A notification, the sidebar's question list and any later surface jump to that card through
 * the same target: the device the session runs on, the session, and the question's id **on that
 * device**. A question asked here has `device: null`; a mirror names its origin and the origin's id, so
 * the card on a remote transcript and the card in the origin's own window are found by the same key.
 *
 * Pure: no widget, no clock. The window resolves a target with `routeTarget` and opens what it says.
 */

import type { Question } from './question.ts';
import { WINDOW_ID_PREFIX, WINDOW_USER } from './window-publish.ts';

export interface QuestionTarget {
  /** The device the session runs on; `null` for this one. */
  readonly device: string | null;
  /** The session the card is in, as its device knows it. */
  readonly sessionId: string;
  /** The question's id on that device (`W3`): the key of its card. */
  readonly question: string;
}

/**
 * The target of a stored question, or `null` when it has no card to go to: a `listen` task's question
 * (no window transcript) or a mirror whose origin did not say which session asked.
 */
export function targetOf(question: Question): QuestionTarget | null {
  if (question.origin !== undefined) {
    // Only window questions have a card on the origin; a task question there is answered in a dialog.
    if (question.sessionId === '' || !question.origin.id.startsWith(WINDOW_ID_PREFIX)) return null;
    return { device: question.origin.device, sessionId: question.sessionId, question: question.origin.id };
  }
  if (question.user !== WINDOW_USER || !question.id.startsWith(WINDOW_ID_PREFIX)) return null;
  if (question.sessionId === '') return null;
  return { device: null, sessionId: question.sessionId, question: question.id };
}

const SEPARATOR = '\u001f';

/** One string for a `GVariant` action target. */
export function encodeTarget(target: QuestionTarget): string {
  return [target.device ?? '', target.sessionId, target.question].join(SEPARATOR);
}

/** The inverse of `encodeTarget`; anything else is `null`. */
export function decodeTarget(text: string): QuestionTarget | null {
  const parts = text.split(SEPARATOR);
  if (parts.length !== 3) return null;
  const [device, sessionId, question] = parts as [string, string, string];
  if (sessionId === '' || !/^[A-Za-z]\d{1,6}$/.test(question)) return null;
  return { device: device === '' ? null : device, sessionId, question };
}

/** Whether two targets name the same card. */
export function sameTarget(a: QuestionTarget, b: QuestionTarget): boolean {
  return a.device === b.device && a.sessionId === b.sessionId && a.question === b.question;
}

/** What the window knows when it routes: its own sessions and the sessions it can show of other devices. */
export interface RouteContext {
  /** Sessions of this device (records and live chats). */
  hasLocal(sessionId: string): boolean;
  /** Sessions of another device this window can show; absent: none. */
  hasRemote?(device: string, sessionId: string): boolean;
}

export type Route =
  | { readonly kind: 'local'; readonly sessionId: string; readonly question: string }
  | {
      readonly kind: 'remote';
      readonly device: string;
      readonly sessionId: string;
      readonly question: string;
    }
  /** No session to open: present the window and nothing else. */
  | { readonly kind: 'none' };

/** Where a target leads, given what the window can show. */
export function routeTarget(target: QuestionTarget | null, context: RouteContext): Route {
  if (target === null) return { kind: 'none' };
  if (target.device === null) {
    return context.hasLocal(target.sessionId)
      ? { kind: 'local', sessionId: target.sessionId, question: target.question }
      : { kind: 'none' };
  }
  return context.hasRemote?.(target.device, target.sessionId) === true
    ? { kind: 'remote', device: target.device, sessionId: target.sessionId, question: target.question }
    : { kind: 'none' };
}
