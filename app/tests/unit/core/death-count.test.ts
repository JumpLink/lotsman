/**
 * Who is to blame when Lotsman dies again and again (ADR 0045), played through with the real records: many
 * sessions, one of which takes the process down a while after it was continued. Synthetic ids, no real time.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { blamed, MAX_DEATHS, oneByOne, TRIAL_MS } from '../../../src/core/death-count.ts';
import { TurnJournal, takeTurns } from '../../../src/core/host-turns.ts';
import { InterruptedJournal, readInterruption } from '../../../src/core/interrupted.ts';

const MINUTE = 60_000;

/** One life of the process: what goes on, and how it writes down that it did. */
interface Life {
  /** On by themselves, those that wait for each other last. */
  readonly go: readonly string[];
  readonly single: ReadonlySet<string>;
  readonly still: readonly string[];
  begin(id: string, now: number): void;
  look(working: readonly string[], now: number): void;
}

/** The window's own record. */
function window(dir: string, now: number): Life {
  const left = readInterruption(dir, { now });
  const journal = new InterruptedJournal(dir, 'v1');
  journal.carry(left.go, now);
  for (const { entry, why } of left.skipped) journal.stand(entry, why, now);
  return {
    go: left.go.map(({ id }) => id),
    single: left.oneByOne,
    still: left.skipped.map(({ entry }) => entry.id),
    begin: (id, at) => journal.continuing(id, at),
    look: (working, at) =>
      journal.sync(
        working.map((id) => ({ id, turn: true, tasks: false, messages: '', auto: false, gone: false })),
        undefined,
        null,
        at,
      ),
  };
}

/** The record of a `lotsman listen` that goes on alone. */
function listen(dir: string): Life {
  const turns = takeTurns(dir);
  const journal = new TurnJournal(dir);
  journal.hold(turns);
  return {
    go: turns.flatMap((turn) => (turn.blamed ? [] : [turn.id])),
    single: oneByOne(turns),
    still: turns.flatMap((turn) => (turn.blamed ? turn.id : [])),
    begin: (id, at) => journal.continuing(id, at),
    look: (working, at) =>
      journal.sync(
        working.map((id) => ({
          controller: { turnSessionId: id, snapshot: { sessionId: id, attachment: { status: 'attached' } } },
        })),
        at,
      ),
  };
}

/**
 * `count` sessions work, the process dies once, and from then on whenever `s7` has run for `killsAfter`.
 * Nobody's turn ends. Returns how often it died and who stands still in the end.
 */
function play(live: (dir: string, now: number) => Life, count: number, killsAfter: number) {
  const dir = mkdtempSync(join(tmpdir(), 'deaths-'));
  try {
    const all = Array.from({ length: count }, (_, n) => `s${n}`);
    let now = 0;
    live(dir, now).look(all, now);
    let deaths = 1;
    for (; deaths < 60; deaths++) {
      now += MINUTE;
      const life = live(dir, now);
      const working: string[] = [];
      const start = now;
      const begins = [
        ...life.go.filter((id) => !life.single.has(id)).map((id) => ({ id, at: start })),
        ...life.go.filter((id) => life.single.has(id)).map((id, n) => ({ id, at: start + n * TRIAL_MS })),
      ];
      const kills = (begins.find(({ id }) => id === 's7')?.at ?? Infinity) + killsAfter;
      // The record is written when one begins and, for the last time, just before the death.
      const end = Math.min(kills, start + (count + 1) * TRIAL_MS);
      for (now of [...new Set([...begins.map(({ at }) => at), end - 1])].filter((at) => at < end)) {
        for (const { id } of begins.filter(({ id, at }) => at <= now && !working.includes(id))) {
          life.begin(id, now);
          working.push(id);
        }
        life.look(working, now);
      }
      if (kills === Infinity) return { deaths, still: life.still, working: working.length };
      now = kills;
    }
    return { deaths, still: [], working: 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('death-count: one of many takes Lotsman down', async () => {
    for (const [name, live] of [
      ['window', window],
      ['listen', listen],
    ] as const) {
      await it(`${name}: exactly that one stands still, the others work`, async () => {
        for (const seconds of [1, 299]) {
          const end = play(live, 20, seconds * 1000);
          expect(end.still).toStrictEqual(['s7']);
          expect(end.working).toBe(19);
          expect(end.deaths).toBe(3);
        }
      });

      await it(`${name}: a slow one comes to an end too`, async () => {
        const end = play(live, 20, 8 * MINUTE);
        expect(end.still).toContain('s7');
        expect(end.deaths <= MAX_DEATHS + 1).toBe(true);
        // It outlives its trial, so whoever had just started when it struck is taken for it. Most still go on.
        expect(end.working > end.still.length).toBe(true);
      });
    }

    await it('alone, it stands still at the second death in a row', async () => {
      expect([...blamed([{ id: 'a', deaths: 1, trial: true }])]).toStrictEqual([]);
      expect([...blamed([{ id: 'a', deaths: 2, trial: true }])]).toStrictEqual(['a']);
    });

    await it('of several on trial nobody is blamed, and they go on one at a time', async () => {
      const both = ['a', 'b'].map((id) => ({ id, deaths: 2, trial: true as const }));
      expect(blamed(both).size).toBe(0);
      expect([...oneByOne([...both, { id: 'c', deaths: 1 }])]).toStrictEqual(['a', 'b']);
      // Once one is found nobody else has to wait for each other.
      expect(oneByOne([both[0]!, { id: 'b', deaths: 3 }]).size).toBe(0);
    });
  });
};
