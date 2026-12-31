/** Which chats go into the archive by themselves, and how the time is counted (ADR 0067). Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';

import { agedSessions, countedSince, lookAt, parseAgeClock, type AgeClock } from '@lotsman/core';
import type { SessionHead } from '@lotsman/session';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-06-30T12:00:00.000Z');
const ago = (days: number): string => new Date(NOW - days * DAY).toISOString();
const head = (id: string, days: number, more: Partial<SessionHead> = {}): SessionHead =>
  ({ id, updatedAt: ago(days), ...more }) as SessionHead;
/** Looked at for longer than anything here is old. */
const SEEN: AgeClock = { lookedAt: NOW, away: [] };
const aged = (heads: readonly SessionHead[], stays: readonly string[] = [], clock = SEEN): string =>
  agedSessions(heads, clock, 7 * DAY, (id) => stays.includes(id)).join();

/** A look every `every` days for `days` days, from `clock` on. */
const looks = (clock: AgeClock | null, days: number, every = 0.125): AgeClock => {
  let at = clock ?? lookAt(null, NOW);
  const end = at.lookedAt + days * DAY;
  while (at.lookedAt < end) at = lookAt(at, at.lookedAt + every * DAY);
  return at;
};

export default async () => {
  await describe('chats nobody touched', async () => {
    const table: readonly [string, readonly SessionHead[], readonly string[], string][] = [
      ['an old one goes, a young one stays', [head('a', 8), head('b', 6)], [], 'a'],
      ['the longest untouched first', [head('a', 8), head('b', 20)], [], 'b,a'],
      ['one that was opened lately stays', [head('a', 30, { touchedAt: ago(2) })], [], ''],
      ['opened long ago changes nothing', [head('a', 30, { touchedAt: ago(8) })], [], 'a'],
      ['a favourite stays', [head('a', 30, { favouriteAt: ago(29) })], [], ''],
      ['what is held back stays', [head('a', 30)], ['a'], ''],
      ['what is archived is not touched', [head('a', 30, { archivedAt: ago(1) })], [], ''],
      ['a tree goes by its top', [head('a', 30), head('b', 9, { parent: 'a' })], [], 'a'],
      ['one young session keeps its tree', [head('a', 30), head('b', 1, { parent: 'a' })], [], ''],
      [
        'also a deep one',
        [head('a', 30), head('b', 30, { parent: 'a' }), head('c', 1, { parent: 'b' })],
        [],
        '',
      ],
      ['one held back keeps its tree', [head('a', 30), head('b', 30, { parent: 'a' })], ['b'], ''],
      ['a child of nobody here is a top', [head('b', 30, { parent: 'gone' })], [], 'b'],
      [
        'so is one another device started',
        [head('b', 30, { parent: 'a', parentDevice: 'd' }), head('a', 1)],
        [],
        'b',
      ],
      ['a subagent never goes alone', [head('b', 30, { parent: 'gone', agentChild: true })], [], ''],
      ['a time nobody can read keeps it', [head('a', 30, { updatedAt: 'x' })], [], ''],
      ['and its tree', [head('a', 30), head('b', 30, { parent: 'a', updatedAt: 'x' })], [], ''],
      ['a circle stays', [head('a', 30, { parent: 'b' }), head('b', 30, { parent: 'a' })], [], ''],
      ['a time ahead of the clock stays', [head('a', -400)], [], ''],
    ];
    for (const [what, heads, stays, gone] of table)
      await it(what, () => {
        expect(aged(heads, stays)).toBe(gone);
        // The order of the records decides nothing.
        expect(aged([...heads].reverse(), stays)).toBe(gone);
      });

    await it('looks through many of them at once', () => {
      const heads = Array.from({ length: 5000 }, (_none, i) =>
        head(`s${i}`, 30, i % 5 === 0 ? {} : { parent: `s${i - 1}` }),
      );
      expect(agedSessions(heads, SEEN, 7 * DAY, () => false).length).toBe(1000);
    });
  });

  await describe('the time that counts', async () => {
    await it('begins at the first look, however old the chats are', () => {
      const first = lookAt(null, NOW);
      expect(aged([head('a', 300)], [], first)).toBe('');
      expect(aged([head('a', 300)], [], looks(first, 6.5))).toBe('');
      expect(aged([head('a', 300)], [], looks(first, 7))).toBe('a');
    });

    await it('counts one day of the weeks a computer was off', () => {
      const back = lookAt({ lookedAt: NOW - 40 * DAY, away: [] }, NOW);
      expect(countedSince(back, NOW - 42 * DAY)).toBe(3 * DAY);
      expect(aged([head('a', 42)], [], back)).toBe('');
      // Of what was old before that, enough had been seen.
      expect(aged([head('a', 47)], [], back)).toBe('a');
    });

    await it('counts a night, a weekend of it one day', () => {
      expect(countedSince(lookAt({ lookedAt: NOW - 0.6 * DAY, away: [] }, NOW), NOW - 2 * DAY)).toBe(2 * DAY);
      expect(countedSince(lookAt({ lookedAt: NOW - 3 * DAY, away: [] }, NOW), NOW - 3 * DAY)).toBe(DAY);
    });

    await it('does not believe a clock that jumps ahead, nor one that is set back', () => {
      const ahead = lookAt(SEEN, NOW + 365 * DAY);
      expect(aged([head('a', 1)], [], ahead)).toBe('');
      const right = lookAt(ahead, NOW + DAY / 24);
      expect(right.away.length).toBe(0);
      expect(aged([head('a', 1), head('b', 8)], [], right)).toBe('b');
      expect(countedSince(right, NOW + 9 * DAY)).toBe(0);
    });

    await it('forgets a gap only once enough time was seen after it', () => {
      // Seen for a day, off for forty: what was there before the first look is not old by that.
      const clock = looks(lookAt(looks(null, 1), NOW + 41 * DAY), 1);
      expect(aged([head('a', 300)], [], clock)).toBe('');
      expect(looks(clock, 32).away.length).toBe(0);
    });

    await it('keeps the clock short, also of a computer that is used once a week', () => {
      const weekly = looks(null, 7 * 200, 7);
      expect(weekly.away.length < 40).toBe(true);
      expect(countedSince(weekly, weekly.lookedAt - 21 * DAY)).toBe(3 * DAY);
    });

    await it('takes nothing for a clock that is none', () => {
      expect(parseAgeClock(JSON.parse(JSON.stringify(lookAt(null, NOW))))).toStrictEqual(lookAt(null, NOW));
      for (const no of [
        null,
        5,
        {},
        { lookedAt: 'x', away: [] },
        { lookedAt: 1, away: [[2, 1]] },
        { lookedAt: 1 },
      ])
        expect(parseAgeClock(no)).toBe(null);
    });
  });
};
