/**
 * The record of unfinished work (ADR 0045): what is in it, what a crash, a restart and a quit make of it,
 * and the seed that fills it from outside. Synthetic ids and temp directories only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assertScopeIsNotAuthority } from '@lotsman/acp';

import { CLEAR_MS, TRIAL_MS } from '../../../src/core/death-count.ts';
import {
  AGENT_GONE_GRACE_MS,
  agentDied,
  INTERRUPTED_MAX_AGE_MS,
  InterruptedJournal,
  interruptedFile,
  legacyMarkerFile,
  readInterruption,
  REFRESH_MS,
  seedInterrupted,
  withRestarted,
  type InterruptedEntry,
  type Interruption,
  type LiveWork,
} from '../../../src/core/interrupted.ts';

const live = (id: string, over: Partial<LiveWork> = {}): LiveWork => ({
  id,
  turn: true,
  tasks: false,
  messages: '',
  auto: false,
  gone: false,
  ...over,
});
const idle = (id: string, over: Partial<LiveWork> = {}) => live(id, { turn: false, ...over });
/** Who is not continued, and why. */
const skips = (left: Interruption) => left.skipped.map(({ entry, why }) => [entry.id, why]);
const ids = (entries: readonly { readonly id: string }[]) => entries.map(({ id }) => id);

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'interrupted-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function thrown(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

export default async () => {
  await describe('interrupted: what is on record', async () => {
    await it('every working session, a child and a hidden one alike, the open one first', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a'), live('child'), idle('done'), live('open')], undefined, 'open', 1000);
        const left = readInterruption(dir, { now: 2000 });
        expect(left.ended).toBe('died');
        expect(ids(left.go)).toStrictEqual(['open', 'a', 'child']);
        expect(left.offer.length).toBe(0);
      });
    });

    await it('a session whose turn ended but whose background work or messages still wait', async () => {
      withDir((dir) => {
        new InterruptedJournal(dir, 'v1').sync(
          [
            idle('tasks', { tasks: true }),
            idle('queue', { messages: '[From session "x" on this device]\nhi' }),
          ],
          undefined,
          null,
          1000,
        );
        const { go } = readInterruption(dir, { now: 1000 });
        expect(go[0]!.work).toStrictEqual(['tasks']);
        expect(go[1]!.work).toStrictEqual(['messages']);
        expect(go[1]!.messages).toContain('hi');
      });
    });

    await it('is private, holds no grant, and is gone once nothing works', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a', { auto: true })], undefined, null, 1000);
        const file = interruptedFile(dir);
        expect(statSync(file).mode & 0o777).toBe(0o600);
        const value = JSON.parse(readFileSync(file, 'utf8')) as {
          sessions: Record<string, unknown>[];
        } & Record<string, unknown>;
        assertScopeIsNotAuthority(value);
        for (const entry of value.sessions) assertScopeIsNotAuthority(entry);
        expect(Object.keys(value.sessions[0]!).sort()).toStrictEqual(['at', 'id', 'ranAuto', 'work']);
        journal.sync([idle('a')], undefined, null, 1500);
        expect(existsSync(file)).toBe(false);
      });
    });

    await it('is written again when another copy took it, and its time is renewed under a long turn', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a')], undefined, null, 1000);
        rmSync(interruptedFile(dir));
        journal.sync([live('a')], undefined, null, 1500);
        expect(existsSync(interruptedFile(dir))).toBe(true);
        const late = 1500 + INTERRUPTED_MAX_AGE_MS;
        for (let now = 1500; now < late + REFRESH_MS; now += REFRESH_MS)
          journal.sync([live('a')], undefined, null, now);
        expect(ids(readInterruption(dir, { now: late + REFRESH_MS }).go)).toStrictEqual(['a']);
      });
    });

    await it('agents that a logout ended before the window stay on record, a dead one does not', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a')], undefined, null, 1000);
        journal.sync([idle('a', { gone: true })], undefined, null, 2000);
        expect(ids(readInterruption(dir, { now: 2000 }).go)).toStrictEqual(['a']);
        journal.sync([idle('a', { gone: true })], undefined, null, 2000 + AGENT_GONE_GRACE_MS);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('a session with only a background script stays as long when its agent dies', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([idle('a', { tasks: true })], undefined, null, 1000);
        // The agent is seen dead first, then its task ends.
        journal.sync([idle('a', { tasks: true, gone: true })], undefined, null, 2000);
        journal.sync([idle('a', { gone: true })], undefined, null, 2001);
        const { go } = readInterruption(dir, { now: 2001 });
        expect(go.map(({ id, work }) => [id, work])).toStrictEqual([['a', ['tasks']]]);
        journal.sync([idle('a', { gone: true })], undefined, null, 2001 + AGENT_GONE_GRACE_MS);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('an agent stopped for memory is not one a shutdown ended', async () => {
      expect(agentDied({ status: 'gone' })).toBe(true);
      expect(agentDied({ status: 'gone', forMemory: true })).toBe(false);
      expect(agentDied({ status: 'attached' })).toBe(false);
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a')], undefined, null, 1000);
        const gone = agentDied({ status: 'gone', forMemory: true });
        journal.sync([idle('a', { gone })], undefined, null, 1001);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('keeps what the desk owes: awaited sub-sessions and notices', async () => {
      withDir((dir) => {
        const desk = {
          awaited: ['child'],
          notices: { parent: ['Session x: finished.'] },
          autoHolders: ['parent'],
        };
        new InterruptedJournal(dir, 'v1').sync([], desk, null, 1000);
        const left = readInterruption(dir, { now: 1000 });
        expect(left.awaited).toStrictEqual(['child']);
        expect(left.autoHolders).toStrictEqual(['parent']);
        expect(left.notices).toStrictEqual({ parent: ['Session x: finished.'] });
      });
    });
  });

  await describe('interrupted: crash, restart, quit', async () => {
    await it('a restart keeps the record while the agents shut down; one that fails reopens it', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([live('a')], undefined, 'a', 1000);
        journal.end('restart', 1100);
        journal.sync([idle('a')], undefined, null, 1200);
        journal.end('quit', 1300);
        const left = readInterruption(dir, { now: 1400 });
        expect(left.ended).toBe('restart');
        expect(ids(left.go)).toStrictEqual(['a']);
        journal.resume(1500);
        journal.sync([idle('a')], undefined, null, 1600);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('after a quit everything waits for the tap, what had not had its turn yet included', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.carry([{ id: 'waiting', at: 900, work: ['turn'] }], 1000);
        journal.sync([live('a')], undefined, null, 1000);
        journal.end('quit', 1100);
        const left = readInterruption(dir, { now: 1200 });
        expect(left.go.length).toBe(0);
        expect(ids(left.offer)).toStrictEqual(['a', 'waiting']);
        // Still offered by the copy after that, if nobody answered.
        const next = new InterruptedJournal(dir, 'v2');
        next.carry(left.offer, 1300);
        next.sync([], undefined, null, 1400);
        expect(ids(readInterruption(dir, { now: 1500 }).offer)).toStrictEqual(['a', 'waiting']);
        next.drop('a');
        next.drop('waiting');
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    /** Entries that waited, taken over by a new copy. */
    const taken = (dir: string, go: readonly InterruptedEntry[], now: number) => {
      const journal = new InterruptedJournal(dir, 'v1');
      journal.carry(go, now);
      return journal;
    };

    await it('a continuation that takes the copy down again stands still, one that waited does not', async () => {
      withDir((dir) => {
        new InterruptedJournal(dir, 'v1').sync([live('a'), live('b')], undefined, null, 900);
        const first = readInterruption(dir, { now: 950 });
        expect(ids(first.go)).toStrictEqual(['a', 'b']);
        const journal = taken(dir, first.go, 1000);
        // On disk before the prompt goes out.
        journal.continuing('a', 1000);
        const before = readInterruption(dir, { now: 1000 });
        expect(skips(before)).toStrictEqual([['a', 'crash']]);
        expect(ids(before.go)).toStrictEqual(['b']);
        expect(before.go[0]!.deaths).toBe(1);
        // Its agent is still coming up: no turn seen, and the count stays.
        journal.sync([idle('a')], undefined, null, 1100);
        expect(readInterruption(dir, { now: 1100 }).skipped.length).toBe(1);
        journal.sync([live('a')], undefined, null, 1200);
        journal.settled('a');
        expect(readInterruption(dir, { now: 1200 }).skipped.length).toBe(1);
        // Its turn ended: the next one is an ordinary turn again.
        journal.sync([idle('a')], undefined, null, 1300);
        journal.sync([live('a')], undefined, null, 1400);
        expect(ids(readInterruption(dir, { now: 1400 }).go)).toStrictEqual(['a', 'b']);
      });
    });

    await it('the first death after a restart or a quit is the first, however soon it comes', async () => {
      for (const end of ['restart', 'quit'] as const)
        withDir((dir) => {
          const first = new InterruptedJournal(dir, 'v1');
          first.sync([live('a'), live('b')], undefined, null, 1000);
          first.end(end, 1100);
          const left = readInterruption(dir, { now: 1200 });
          const second = taken(dir, [...left.go, ...left.offer], 1200);
          for (const id of ['a', 'b']) second.continuing(id, 1300);
          second.sync([live('a'), live('b')], undefined, null, 1400);
          const { go, oneByOne, skipped } = readInterruption(dir, { now: 1500 });
          expect(ids(go)).toStrictEqual(['a', 'b']);
          expect(oneByOne.size + skipped.length).toBe(0);
        });
    });

    await it('one that ran well starts from zero, one that only got through its trial does not', async () => {
      withDir((dir) => {
        const journal = taken(dir, [{ id: 'a', at: 900, work: ['turn'], deaths: 2 }], 1000);
        journal.continuing('a', 1000);
        const at = (ms: number) => {
          journal.sync([live('a')], undefined, null, 1000 + ms);
          const { go, skipped } = readInterruption(dir, { now: 1000 + ms });
          return skipped.length > 0 ? 'blamed' : go[0]?.deaths;
        };
        expect(at(TRIAL_MS - 1)).toBe('blamed');
        expect(at(TRIAL_MS)).toBe(3);
        expect(at(CLEAR_MS)).toBe(1);
      });
    });

    await it('an older copy’s `continued` is no evidence', async () => {
      withDir((dir) => {
        const entry = { id: 'a', at: 1000, work: ['turn'], continued: true };
        const file = { version: 1, from: 'v0', at: 1000, ended: 'died', open: null, sessions: [entry] };
        writeFileSync(interruptedFile(dir), JSON.stringify(file));
        expect(ids(readInterruption(dir, { now: 1100 }).go)).toStrictEqual(['a']);
      });
    });

    await it('what stands still is on record until it is dropped or works again, over a quit too', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        const entry = (id: string): InterruptedEntry => ({ id, at: 900, work: ['turn'], deaths: 2 });
        journal.stand(entry('a'), 'crash', 1000);
        journal.stand(entry('b'), 'failed', 1000);
        journal.end('quit', 1100);
        const left = readInterruption(dir, { now: 1200 });
        expect(left.offer.length + left.go.length).toBe(0);
        expect(left.skipped).toStrictEqual([
          { entry: entry('a'), why: 'crash', known: true },
          { entry: entry('b'), why: 'failed', known: true },
        ]);
        const next = new InterruptedJournal(dir, 'v2');
        for (const { entry: one, why } of left.skipped) next.stand(one, why, 1300);
        next.sync([live('a')], undefined, null, 1400);
        next.sync([idle('a')], undefined, null, 1500);
        expect(skips(readInterruption(dir, { now: 1600 }))).toStrictEqual([['b', 'failed']]);
        next.drop('b');
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('one it kept dying with stands still again at the next death, whoever woke it', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.stand({ id: 'a', at: 900, work: ['turn'], deaths: 2 }, 'crash', 1000);
        journal.sync([live('a'), live('b')], undefined, null, 1100);
        const left = readInterruption(dir, { now: 1200 });
        expect(skips(left)).toStrictEqual([['a', 'crash']]);
        expect(ids(left.go)).toStrictEqual(['b']);
      });
    });

    await it('a restart somebody asked for continues a continuation', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.continuing('a', 1000);
        journal.sync([live('a')], undefined, null, 1100);
        journal.end('restart', 1200);
        expect(ids(readInterruption(dir, { now: 1300 }).go)).toStrictEqual(['a']);
      });
    });

    await it('a start that failed leaves the record', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.continuing('a', 1000);
        journal.settled('a');
        journal.sync([idle('a')], undefined, null, 1100);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('nothing older than a day, counted from the interruption', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.carry([{ id: 'old', at: 0, work: ['turn'] }], INTERRUPTED_MAX_AGE_MS);
        const left = readInterruption(dir, { now: INTERRUPTED_MAX_AGE_MS + 1 });
        expect(left.go.length).toBe(0);
        expect(skips(left)).toStrictEqual([['old', 'old']]);
      });
    });

    await it('a damaged file is nothing', async () => {
      withDir((dir) => {
        for (const text of [
          '{',
          '[]',
          '{"version":2,"at":1}',
          '{"version":1,"at":1,"sessions":[{"id":3}]}',
        ]) {
          writeFileSync(interruptedFile(dir), text);
          expect(readInterruption(dir, { now: 2 }).go.length).toBe(0);
        }
      });
    });
  });

  await describe('interrupted: a question the person had not answered', async () => {
    const asks = (id: string, over: Partial<LiveWork> = {}) => live(id, { asked: 'EnterWorktree', ...over });
    const LOST = { id: 'gone', asked: 'EnterWorktree', why: 'Its folder is gone.', at: 500 };

    await it('is on record with its session, and only while it is open', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([asks('a'), live('b')], undefined, null, 1000);
        expect(readInterruption(dir, { now: 1001 }).go.map(({ asked }) => asked)).toStrictEqual([
          'EnterWorktree',
          undefined,
        ]);
        journal.sync([live('a'), live('b')], undefined, null, 2000);
        expect(readInterruption(dir, { now: 2001 }).go.some(({ asked }) => asked !== undefined)).toBe(false);
      });
    });

    await it('stays when the agent dies before the window', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.sync([asks('a')], undefined, null, 1000);
        journal.sync([idle('a', { gone: true })], undefined, null, 1500);
        expect(readInterruption(dir, { now: 1501 }).go[0]?.asked).toBe('EnterWorktree');
      });
    });

    await it('is still known when the continuation is cut off as well', async () => {
      withDir((dir) => {
        const first = new InterruptedJournal(dir, 'v1');
        first.sync([asks('a')], undefined, null, 1000);
        const second = new InterruptedJournal(dir, 'v2');
        second.carry(readInterruption(dir, { now: 1100 }).go, 1100);
        second.continuing('a', 1200);
        const [skipped] = readInterruption(dir, { now: 1300 }).skipped;
        expect([skipped?.why, skipped?.entry.asked]).toStrictEqual(['crash', 'EnterWorktree']);
      });
    });

    await it('comes with a turn that listen left', async () => {
      withDir((dir) => {
        const left = readInterruption(dir, { now: 1100, turns: [{ id: 'a', at: 1000, asked: 'Bash' }] });
        expect(left.go[0]?.asked).toBe('Bash');
      });
    });

    await it('one that was lost stays over restarts until it is dealt with', async () => {
      withDir((dir) => {
        const first = new InterruptedJournal(dir, 'v1');
        first.keepLost([LOST], 1000);
        first.sync([live('a')], undefined, null, 1100);
        first.end('quit', 1200);
        const left = readInterruption(dir, { now: 1300 });
        expect(left.lost).toStrictEqual([LOST]);
        const second = new InterruptedJournal(dir, 'v2');
        second.keepLost(left.lost, 1400);
        expect(readInterruption(dir, { now: 1500 }).lost).toStrictEqual([LOST]);
        second.keepLost([], 1600);
        expect(existsSync(interruptedFile(dir))).toBe(false);
      });
    });

    await it('is an observation in the file, never a grant', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'v1');
        journal.keepLost([LOST], 1000);
        journal.sync([asks('a')], undefined, null, 1100);
        const file = JSON.parse(readFileSync(interruptedFile(dir), 'utf8'));
        for (const entry of [...file.sessions, ...file.lost]) assertScopeIsNotAuthority(entry);
        expect(statSync(interruptedFile(dir)).mode & 0o777).toBe(0o600);
      });
    });
  });

  await describe('interrupted: one side only continues', async () => {
    const hosted = (dir: string) =>
      new InterruptedJournal(dir, 'v1', true).sync([live('a'), live('b')], undefined, null, 1000);

    await it('what listen ran and did not hand over is not continued here', async () => {
      withDir((dir) => {
        hosted(dir);
        expect(readInterruption(dir, { now: 1000 }).go.length).toBe(0);
        expect(readInterruption(dir, { now: 1000, turns: [] }).go.length).toBe(0);
      });
    });

    await it('what it handed over is, and is this window’s from then on', async () => {
      withDir((dir) => {
        hosted(dir);
        const left = readInterruption(dir, { now: 1000, turns: [{ id: 'b', at: 900, ranAuto: true }] });
        expect(left.go).toStrictEqual([{ id: 'b', at: 1000, work: ['turn'], ranAuto: true }]);
        // Waiting on this copy's record, it is found by the next one although `listen` offers nothing then.
        new InterruptedJournal(dir, 'v1', true).carry(left.go, 1000);
        expect(ids(readInterruption(dir, { now: 1000 }).go)).toStrictEqual(['b']);
      });
    });

    await it('its mode is what `listen` says, not what the last window wrote', async () => {
      withDir((dir) => {
        new InterruptedJournal(dir, 'v0', true).sync(
          [{ id: 'a', turn: true, tasks: false, messages: '', auto: true, gone: false }],
          undefined,
          null,
          900,
        );
        const left = readInterruption(dir, { now: 1000, turns: [{ id: 'a', at: 950 }] });
        expect(left.go.map(({ id, ranAuto }) => [id, ranAuto])).toStrictEqual([['a', undefined]]);
      });
    });

    await it('a session no chat of the last window held is handed over as well', async () => {
      withDir((dir) => {
        const left = readInterruption(dir, { now: 1000, turns: [{ id: 'hidden', at: 900, ranAuto: true }] });
        expect(left.go).toStrictEqual([{ id: 'hidden', at: 900, work: ['turn'], ranAuto: true }]);
      });
    });

    await it('one at rest whose background work ended with listen goes on, and is told what it was', async () => {
      withDir((dir) => {
        const journal = new InterruptedJournal(dir, 'test', true);
        journal.sync(
          [{ id: 'a', turn: false, tasks: true, messages: '', auto: false, gone: false }],
          undefined,
          null,
          900,
        );
        // Left to `listen`, which did not hand it over: it still runs there.
        expect(readInterruption(dir, { now: 1000 }).go.length).toBe(0);
        const left = readInterruption(dir, { now: 1000, turns: [{ id: 'a', at: 950, tasksOnly: true }] });
        expect(left.go.map(({ id, work }) => [id, work])).toStrictEqual([['a', ['tasks']]]);
      });
    });

    await it('one that `listen` died of twice is not continued', async () => {
      withDir((dir) => {
        const turn = { id: 'a', at: 900, deaths: 2, trial: true as const, died: true as const };
        const left = readInterruption(dir, { now: 1000, turns: [turn] });
        expect(left.go.length).toBe(0);
        expect(skips(left)).toStrictEqual([['a', 'crash']]);
      });
    });

    await it('a window that lives on counts what it continued itself, if `listen` died', async () => {
      const again = (turn: { readonly died?: true; readonly deaths?: number }) => {
        let left: Interruption | null = null;
        withDir((dir) => {
          const journal = new InterruptedJournal(dir, 'v1', true);
          const waiting = (id: string): InterruptedEntry => ({ id, at: 900, work: ['turn'], deaths: 1 });
          journal.carry([waiting('a'), waiting('b')], 1000);
          journal.continuing('a', 1100);
          journal.sync([live('a')], undefined, null, 1200);
          // The next `listen` knows of one death only: the one before was in the life of another.
          left = readInterruption(dir, { now: 1300, alive: true, turns: [{ id: 'a', at: 1150, ...turn }] });
        });
        return left as unknown as Interruption;
      };
      const died = again({ died: true, deaths: 1 });
      expect(skips(died)).toStrictEqual([['a', 'crash']]);
      // The one that waited in the window was not there when it happened.
      expect(died.go.map(({ id, deaths }) => [id, deaths])).toStrictEqual([['b', 1]]);
      const stopped = again({});
      expect(stopped.go.map(({ id, deaths }) => [id, deaths])).toStrictEqual([
        ['a', 1],
        ['b', 1],
      ]);
    });
  });

  await describe('interrupted: records of an older copy', async () => {
    await it('its one-session marker is read once', async () => {
      withDir((dir) => {
        writeFileSync(legacyMarkerFile(dir), JSON.stringify({ sessionId: 'a', from: 'v0', at: 1000 }));
        expect(ids(readInterruption(dir, { now: 2000 }).go)).toStrictEqual(['a']);
        expect(existsSync(legacyMarkerFile(dir))).toBe(false);
      });
    });

    await it('the session its restart names joins the seeded ones; a complete record is believed', async () => {
      withDir((dir) => {
        seedInterrupted(dir, ['a', 'b'], () => 'here', { now: 1000 });
        const left = withRestarted(readInterruption(dir, { now: 1500 }), 'asked', 1500);
        expect(ids(left.go)).toStrictEqual(['asked', 'a', 'b']);
        expect(left.ended).toBe('restart');
        rmSync(interruptedFile(dir));
        const own = new InterruptedJournal(dir, 'v1');
        own.sync([live('a')], undefined, 'idle', 1000);
        own.end('restart', 1000);
        const known = withRestarted(readInterruption(dir, { now: 1500 }), 'idle', 1500);
        expect(ids(known.go)).toStrictEqual(['a']);
        expect(known.open).toBe('idle');
      });
    });
  });

  await describe('interrupted: the seed', async () => {
    await it('writes a private record the next start reads like any other', async () => {
      withDir((dir) => {
        expect(seedInterrupted(dir, ['a', 'b', 'a'], () => 'here', { now: 1000, ranAuto: ['b'] })).toBe(2);
        expect(statSync(interruptedFile(dir)).mode & 0o777).toBe(0o600);
        const { go } = readInterruption(dir, { now: 1100 });
        expect(ids(go)).toStrictEqual(['a', 'b']);
        expect(go[0]!.ranAuto).toBe(undefined);
        expect(go[1]!.ranAuto).toBe(true);
      });
    });

    await it('refuses an unknown or moved id, and a record that is there, writing nothing', async () => {
      withDir((dir) => {
        const known = (id: string) => (id === 'a' ? 'here' : id === 'gone' ? 'moved' : 'unknown');
        expect(thrown(() => seedInterrupted(dir, ['a', 'typo'], known))).toContain('typo');
        expect(thrown(() => seedInterrupted(dir, ['gone'], known))).toContain('another device');
        expect(thrown(() => seedInterrupted(dir, [], known))).toContain('at least one');
        expect(existsSync(interruptedFile(dir))).toBe(false);
        seedInterrupted(dir, ['a'], known, { dryRun: true });
        expect(existsSync(interruptedFile(dir))).toBe(false);
        seedInterrupted(dir, ['a'], known);
        expect(thrown(() => seedInterrupted(dir, ['a'], known))).toContain('exists');
      });
    });
  });
};
