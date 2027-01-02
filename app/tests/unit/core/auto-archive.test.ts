/** Chats that go into the archive by themselves (ADR 0067), on a computer of the test's own. Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionHead } from '@lotsman/session';

import {
  AutoArchive,
  AutoArchiveState,
  firstLookMs,
  waitingSessions,
  type AutoArchiveOptions,
} from '../../../src/core/auto-archive.ts';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-06-30T12:00:00.000Z');
const old = (id: string): SessionHead =>
  ({ id, updatedAt: new Date(NOW - 30 * DAY).toISOString() }) as SessionHead;

interface World {
  readonly dir: string;
  readonly calls: string[][];
  readonly write: (file: string, value: unknown) => void;
  readonly pass: (more?: Partial<AutoArchiveOptions>) => Promise<readonly string[]>;
}

async function withWorld(heads: SessionHead[], run: (w: World) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-aging-'));
  const write = (file: string, value: unknown): void =>
    writeFileSync(join(dir, file), typeof value === 'string' ? value : JSON.stringify(value));
  // Somebody has looked all the time.
  write('auto-archive.json', { clock: { lookedAt: NOW - DAY / 24, away: [] }, told: false });
  const calls: string[][] = [];
  const pass: World['pass'] = (more = {}) =>
    new AutoArchive({
      stateDir: dir,
      state: new AutoArchiveState(dir),
      shelf: {
        archiveAged: (ids) => {
          calls.push([...ids]);
          for (const id of ids)
            heads.splice(
              heads.findIndex((one) => one.id === id),
              1,
            );
          return { done: ids, busy: [] };
        },
      },
      heads: () => heads,
      isOpen: () => false,
      days: () => 7,
      log: () => undefined,
      now: () => NOW,
      ...more,
    }).pass();
  try {
    await run({ dir, calls, write, pass });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const rejects = async (run: Promise<unknown>): Promise<boolean> =>
  run.then(
    () => false,
    () => true,
  );

export default async () => {
  await describe('chats that archive themselves', async () => {
    await it('go a few at a time, and one that works is not tried twice', async () => {
      await withWorld(
        Array.from({ length: 25 }, (_none, i) => old(`s${i}`)),
        async ({ calls, pass }) => {
          expect((await pass()).length).toBe(25);
          expect(calls.map(({ length }) => length)).toStrictEqual([10, 10, 5]);
        },
      );
      await withWorld([old('a')], async ({ calls, pass }) => {
        const shelf = {
          archiveAged: (ids: readonly string[]) => (calls.push([...ids]), { done: [], busy: ids }),
        };
        expect((await pass({ shelf })).length).toBe(0);
        expect(calls.length).toBe(1);
      });
    });

    await it('stay when the setting is Never, and the time counts on', async () => {
      await withWorld([old('a')], async ({ dir, calls, pass }) => {
        await pass({ days: () => 0 });
        expect(calls.length).toBe(0);
        const { clock } = JSON.parse(readFileSync(join(dir, 'auto-archive.json'), 'utf8'));
        expect(clock.lookedAt).toBe(NOW);
        expect(statSync(join(dir, 'auto-archive.json')).mode & 0o777).toBe(0o600);
      });
    });

    await it('stay while a window has them open, and at the first look ever', async () => {
      await withWorld([old('a'), old('b')], async ({ pass, write }) => {
        expect((await pass({ isOpen: (id) => id === 'a' })).join()).toBe('b');
        write('auto-archive.json', '{');
        expect((await pass()).length).toBe(0);
      });
    });

    await it('stay while something in them waits, by every file that says so', async () => {
      const ids = ['unsent', 'left', 'cut', 'lost', 'awaited', 'owed', 'main', 'free'];
      await withWorld(ids.map(old), async ({ dir, write, pass }) => {
        write('unsent.json', { unsent: 'half a sentence', ':new': 'x' });
        write('hosted-turns.json', { left: { at: 1 } });
        write('interrupted.json', {
          sessions: [{ id: 'cut', still: 'crash' }],
          lost: [{ id: 'lost' }],
          awaited: ['awaited'],
          notices: { owed: ['done'], '': ['x'] },
        });
        write('main-session.json', { version: 1, sessions: { default: 'main', work: 'other' } });
        expect(waitingSessions(dir).has('other')).toBe(true);
        expect((await pass()).join()).toBe('free');
      });
    });

    await it('stay while one of those files cannot be read', async () => {
      for (const file of ['unsent.json', 'hosted-turns.json', 'interrupted.json', 'main-session.json'])
        await withWorld([old('a')], async ({ calls, write, pass }) => {
          write(file, '{');
          expect(await rejects(pass())).toBe(true);
          expect(calls.length).toBe(0);
        });
    });

    await it('are told of once on a device', async () => {
      await withWorld([], ({ dir }) => {
        const state = new AutoArchiveState(dir);
        expect(state.isTold()).toBe(false);
        state.setTold();
        const later = new AutoArchiveState(dir);
        expect(later.isTold()).toBe(true);
        later.look(NOW);
        expect(new AutoArchiveState(dir).isTold()).toBe(true);
      });
    });

    await it('are looked for sooner only in a home of a test', () => {
      const usual = firstLookMs({});
      expect(usual >= 10 * 60_000).toBe(true);
      expect(firstLookMs({ LOTSMAN_AUTO_ARCHIVE_MS: '5' })).toBe(usual);
      expect(firstLookMs({ LOTSMAN_AUTO_ARCHIVE_MS: '5', LOTSMAN_DATA_DIR: '/x' })).toBe(5);
    });
  });
};
