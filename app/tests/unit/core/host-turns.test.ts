import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionService } from '@lotsman/core';

import { TurnJournal, continueTurns, journalFile, takeInterrupted } from '../../../src/core/host-turns.ts';

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'turns-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('host-turns: turns that a restart of the host cut off', async () => {
    await it('a running turn is found again, an ended one is not', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(['a', 'b'], 1000);
        journal.sync(['b'], 2000);
        expect(takeInterrupted(dir, 3000).join()).toBe('b');
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('nothing is written once frozen: ending the agents at a stop must not clear it', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(['a'], 1000);
        journal.freeze();
        journal.sync([], 2000);
        expect(takeInterrupted(dir, 3000).join()).toBe('a');
      });
    });

    await it('a continuation that is cut off again is not continued a second time', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.continuing('a');
        journal.sync(['a'], 1000);
        expect(takeInterrupted(dir, 2000).length).toBe(0);
      });
    });

    await it('an old entry is left alone', async () => {
      withDir((dir) => {
        new TurnJournal(dir).sync(['a'], 0);
        expect(takeInterrupted(dir, 25 * 60 * 60 * 1000).length).toBe(0);
      });
    });

    await it('continues each session with no viewer, and skips one that cannot be opened', async () => {
      const prompts: string[] = [];
      let bound = '';
      const service = new SessionService({
        build: () =>
          ({
            snapshot: { sessionId: null },
            bind: (session: { id: string }) => (bound = session.id),
            prompt: async (text: string) => void prompts.push(`${bound}: ${text}`),
          }) as never,
      });
      const log: string[] = [];
      withDir((dir) => {
        continueTurns(['moved', 'a'], {
          service,
          journal: new TurnJournal(dir),
          optionsFor: () => ({}) as never,
          resume: (id) => {
            if (id === 'moved') throw new Error('it continues elsewhere');
            return { spec: {} as never, session: { id } as never };
          },
          text: 'go on',
          log: (line) => log.push(line),
        });
      });
      expect(prompts.join()).toBe('a: go on');
      expect(service.all.length).toBe(1);
      expect(service.all[0]!.viewers).toBe(0);
      expect(log.some((line) => line.includes('it continues elsewhere'))).toBe(true);
    });
  });
};
