import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionService } from '@lotsman/core';

import { AGENT_GONE_GRACE_MS } from '../../../src/core/interrupted.ts';
import {
  claimTurns,
  TurnJournal,
  continueTurns,
  journalFile,
  takeInterrupted,
  type TurnSource,
} from '../../../src/core/host-turns.ts';

const running = (...ids: string[]): TurnSource[] =>
  ids.map((id) => ({
    controller: { turnSessionId: id, snapshot: { sessionId: id, attachment: { status: 'attached' } } },
  }));

const died = (id: string, forMemory?: true): TurnSource[] => [
  {
    controller: {
      turnSessionId: null,
      snapshot: { sessionId: id, attachment: { status: 'gone', ...(forMemory ? { forMemory } : {}) } },
    },
  },
];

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
        journal.sync(running('a', 'b'), 1000);
        journal.sync(running('b'), 2000);
        expect(takeInterrupted(dir, 3000).join()).toBe('b');
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('a session stopped for memory is off the record at once', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a', 'b'), 1000);
        journal.sync([...died('a'), ...died('b', true)], 1001);
        expect(takeInterrupted(dir, 1002).join()).toBe('a');
      });
    });

    await it('nothing is written once frozen: ending the agents at a stop must not clear it', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.freeze();
        journal.sync([], 2000);
        expect(takeInterrupted(dir, 3000).join()).toBe('a');
      });
    });

    await it('a continuation that is cut off again is not continued a second time', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.continuing('a');
        journal.sync(running('a'), 1000);
        expect(takeInterrupted(dir, 2000).length).toBe(0);
      });
    });

    await it('a turn after a finished continuation is an ordinary one', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.continuing('a');
        journal.sync([], 1000);
        journal.sync(running('a'), 2000);
        expect(takeInterrupted(dir, 3000).join()).toBe('a');
      });
    });

    await it('a continuation that takes the host down at once is not continued a second time', async () => {
      withDir((dir) => {
        new TurnJournal(dir).continuing('a', 1000);
        expect(takeInterrupted(dir, 2000).length).toBe(0);
      });
    });

    await it('an agent that a stop of the control group ended first leaves its turn on record', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.sync(died('a'), 2000);
        journal.freeze();
        expect(takeInterrupted(dir, 3000).join()).toBe('a');
      });
    });

    await it('an agent that died while the host lived on is not continued by a later restart', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.sync(died('a'), 2000);
        journal.sync(died('a'), 2000 + AGENT_GONE_GRACE_MS);
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('an old entry is left alone', async () => {
      withDir((dir) => {
        new TurnJournal(dir).sync(running('a'), 0);
        expect(takeInterrupted(dir, 25 * 60 * 60 * 1000).length).toBe(0);
      });
    });

    await it('a turn that waits for its place stays on record, whatever runs meanwhile', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.hold(['a', 'b'], 1000);
        journal.continuing('a', 1100);
        journal.sync(running('a'), 2000);
        expect(takeInterrupted(dir, 3000)).toStrictEqual(['b']);
      });
    });

    await it('a window that hosts takes over only what is still there', async () => {
      withDir((dir) => {
        new TurnJournal(dir).sync(running('a'), 1000);
        expect(claimTurns(dir, ['a', 'ended'], 2000)).toStrictEqual(['a']);
        expect(claimTurns(dir, ['a'], 2000)).toStrictEqual([]);
      });
    });

    await it('continues each session with no viewer, and skips one that cannot be opened', async () => {
      const prompts: string[] = [];
      let bound = '';
      const service = new SessionService({
        build: () =>
          ({
            snapshot: { sessionId: null, attachment: { status: 'attached' } },
            bind: (session: { id: string }) => (bound = session.id),
            prompt: async (text: string) => void prompts.push(`${bound}: ${text}`),
          }) as never,
      });
      const log: string[] = [];
      const dir = mkdtempSync(join(tmpdir(), 'turns-'));
      try {
        const queue = continueTurns(['moved', 'a'], {
          service,
          journal: new TurnJournal(dir),
          optionsFor: () => ({}) as never,
          resume: (id) => {
            if (id === 'moved') throw new Error('it continues elsewhere');
            return { spec: {} as never, session: { id } as never };
          },
          text: (id) => `go on, ${id}`,
          room: () => true,
          log: (line) => log.push(line),
        });
        while (queue.left > 0) await new Promise<void>((done) => setTimeout(done, 5));
        // Marked before its prompt went out, and the one that could not be opened is off the record.
        expect(takeInterrupted(dir)).toStrictEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      expect(prompts.join()).toBe('a: go on, a');
      expect(service.all.length).toBe(1);
      expect(service.all[0]!.viewers).toBe(0);
      expect(log.some((line) => line.includes('it continues elsewhere'))).toBe(true);
    });
  });
};
