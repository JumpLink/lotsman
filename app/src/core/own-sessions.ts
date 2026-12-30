/**
 * This person's own sessions in the store, for whoever lists them again and again: paired devices (`s.list`,
 * `s.read`, ADR 0034), the session tools, the window's list. **Nothing here reads a transcript whole**: a list
 * gets heads, a reader that polls gets the end. Who needs one conversation asks the store for it (`get`).
 */

import { READ_WINDOW, type SessionSource } from '@lotsman/core';
import {
  forList,
  forPrincipal,
  isAgentChild,
  labelOf,
  LOCAL_PRINCIPAL,
  type ListedSession,
  type SessionRecord,
  type SessionStore,
  type TailWindow,
  type TranscriptEntry,
  type TranscriptTail,
} from '@lotsman/session';

export interface OwnSessions extends Pick<SessionSource, 'heads' | 'tail'> {
  page(id: string, name: string): string | null;
  head(id: string): ListedSession | undefined;
  /** The last lines of one session: how its last turn ended. */
  ending(id: string): readonly TranscriptEntry[];
}

/** `flush`: write what this process holds back first (`TurnWriter`), so that a reader sees what was said. */
export function ownSessions(
  store: Pick<SessionStore, 'heads' | 'head' | 'tail' | 'page'>,
  flush: () => void = () => undefined,
): OwnSessions {
  const isOwn = (head: Pick<SessionRecord, 'principal'>): boolean => head.principal === LOCAL_PRINCIPAL;
  const tail = (id: string, window: TailWindow): TranscriptTail | undefined => {
    flush();
    const found = store.tail(id, window);
    return found && isOwn(found.head) ? found : undefined;
  };
  return {
    heads: () => {
      flush();
      return forPrincipal(store.heads(), LOCAL_PRINCIPAL);
    },
    head: (id) => {
      flush();
      const head = store.head(id);
      return head && isOwn(head) ? head : undefined;
    },
    tail,
    page: (id, name) => {
      const head = store.head(id);
      return head && isOwn(head) ? store.page(id, name) : null;
    },
    ending: (id) => tail(id, { max: READ_WINDOW })?.entries ?? [],
  };
}

/**
 * The list of a window brought up to date with the store: `known` as it was read before, `heads` as they are
 * now. A conversation is read (`load`) only where a row could not be drawn from what is there: its name comes from
 * lines the window has not seen. **No transcript is in the list**: it stays for as long as the window, and with
 * every session's it held several hundred megabytes, which each collection of the JS engine walked again.
 */
export function refreshedList(
  known: readonly SessionRecord[],
  heads: readonly ListedSession[],
  load: (id: string) => SessionRecord | undefined,
): SessionRecord[] {
  const byId = new Map(known.map((record) => [record.id, record]));
  return heads.flatMap(({ label, ...head }) => {
    if (isAgentChild(head)) return [{ ...head, turns: [] }];
    const record = { ...head, turns: byId.get(head.id)?.turns ?? [] };
    if (labelOf(record) === label) return [record];
    const read = load(head.id);
    return read ? forList(read) : [];
  });
}
