/** Which sessions stand under the talk view of the main session's page (ADR 0061, point 7). */
import { describe, expect, it } from '@gjsify/unit';

import { pageSessions } from '../../../src/core/page-sessions.ts';

const at = (id: string, day: number) => ({ id, updatedAt: `2026-01-0${day}T08:00:00.000Z` });
const ids = (marks: Record<string, string>, own: string[], count: number) =>
  pageSessions(
    [at('old', 1), at('new', 5), at('mine', 2), at('last', 4)],
    (id) => marks[id],
    (id) => own.includes(id),
    count,
  )
    .map(({ id }) => id)
    .join();

export default async function run(): Promise<void> {
  await describe('the sessions on the page', async () => {
    await it('what waits first, then what works, then what moved last', async () => {
      expect(ids({ old: 'waiting', mine: 'running' }, [], 4)).toBe('old,mine,new,last');
      expect(ids({ new: 'background', last: 'stuck' }, [], 2)).toBe('last,new');
    });

    await it('its own before others of the same state, but only at work', async () => {
      expect(ids({ new: 'running', mine: 'running' }, ['mine'], 2)).toBe('mine,new');
      expect(ids({ old: 'waiting', mine: 'running' }, ['mine'], 1)).toBe('old');
      expect(ids({}, ['mine'], 4)).toBe('new,last,mine,old');
    });

    await it('a turn that failed long ago is no state here', async () => {
      expect(ids({ old: 'failed' }, [], 1)).toBe('new');
    });
  });
}
