/** Records in memory as the store hands them out (`OwnSessions`): heads for a list, the end for a reader. */
import { listedOf, windowStart, type SessionRecord, type TailWindow } from '@lotsman/session';

import type { OwnSessions } from '../../src/core/own-sessions.ts';

export function tailOf(record: SessionRecord, window: TailWindow) {
  const { turns, ...head } = record;
  const from = windowStart(turns.length, window);
  return { head, total: turns.length, from, entries: turns.slice(from) };
}

export function sourceOf(
  records: () => readonly SessionRecord[],
  page: OwnSessions['page'] = () => null,
): OwnSessions {
  const find = (id: string) => records().find((record) => record.id === id);
  return {
    heads: () => records().map(listedOf),
    head: (id) => {
      const record = find(id);
      return record && listedOf(record);
    },
    tail: (id, window) => {
      const record = find(id);
      return record && tailOf(record, window);
    },
    page: (id, name) => (find(id) ? page(id, name) : null),
    ending: (id) => find(id)?.turns ?? [],
  };
}
