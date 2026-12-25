import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionService, type LeftTurn, type PublishedQuestion } from '@lotsman/core';

import { leftTurnsText, type AskedTurn } from '../../../src/core/left-turns-question.ts';
import { CLEAR_MS, TRIAL_MS } from '../../../src/core/death-count.ts';
import { AGENT_GONE_GRACE_MS } from '../../../src/core/interrupted.ts';
import {
  TurnJournal,
  LeftTurns,
  journalFile,
  takeTurns,
  type TurnSource,
} from '../../../src/core/host-turns.ts';

/** Everything the last host left, by id. */
const takeInterrupted = (dir: string): string[] => takeTurns(dir).map(({ id }) => id);
/** The same as the turns themselves, without what a death adds to each. */
const takeLeft = (dir: string) => takeTurns(dir).map(({ deaths: _deaths, died: _died, ...turn }) => turn);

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
        expect(takeInterrupted(dir).join()).toBe('b');
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('a session at rest that waits for background work is found again, until that work ends', async () => {
      withDir((dir) => {
        const waiting = (tasksRunning: boolean): TurnSource[] => [
          {
            controller: {
              turnSessionId: null,
              tasksRunning,
              permissionMode: 'auto',
              snapshot: { sessionId: 'a', attachment: { status: 'attached' } },
            },
          },
        ];
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.sync(waiting(true), 2000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 1000, ranAuto: true, tasksOnly: true }]);
        journal.sync(waiting(false), 4000);
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('a session stopped for memory is off the record at once', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a', 'b'), 1000);
        journal.sync([...died('a'), ...died('b', true)], 1001);
        expect(takeInterrupted(dir).join()).toBe('a');
      });
    });

    await it('nothing is written once frozen: ending the agents at a stop must not clear it', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.freeze();
        journal.sync([], 2000);
        expect(takeInterrupted(dir).join()).toBe('a');
      });
    });

    await it('a death is counted on what worked, a stop on nothing', async () => {
      withDir((dir) => {
        const first = new TurnJournal(dir);
        first.sync(running('a'), 1000);
        first.freeze();
        expect(takeTurns(dir)).toStrictEqual([{ id: 'a', at: 1000 }]);
        const second = new TurnJournal(dir);
        second.hold([{ id: 'a', at: 1000 }]);
        second.continuing('a', 2000);
        second.sync(running('a'), 2100);
        // It had just been continued, and still: the stop says nothing about it.
        second.freeze();
        expect(takeTurns(dir)).toStrictEqual([{ id: 'a', at: 2000 }]);
        const third = new TurnJournal(dir);
        third.continuing('a', 3000);
        third.sync(running('a'), 3100);
        const [died] = takeTurns(dir);
        expect(died).toStrictEqual({ id: 'a', at: 3000, trial: true, deaths: 1, died: true });
        // The first death, however soon after the restart it came: it goes on.
      });
    });

    await it('what waits for its place is not counted, over a second death either', async () => {
      withDir((dir) => {
        new TurnJournal(dir).sync(running('a'), 1000);
        new TurnJournal(dir).hold(takeTurns(dir));
        expect(takeTurns(dir)).toStrictEqual([{ id: 'a', at: 1000, deaths: 1 }]);
      });
    });

    await it('the count is gone once a continued turn has run well', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.hold([{ id: 'a', at: 0, deaths: 2, died: true }]);
        journal.continuing('a', 1000);
        journal.sync(running('a'), 1000 + TRIAL_MS);
        const raw = () => JSON.parse(readFileSync(journalFile(dir), 'utf8')).a;
        expect(raw()).toStrictEqual({ at: 1000, deaths: 2 });
        journal.sync(running('a'), 1000 + CLEAR_MS);
        expect(raw()).toStrictEqual({ at: 1000 });
      });
    });

    await it('a turn after a finished continuation is an ordinary one', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.continuing('a');
        journal.sync([], 1000);
        journal.sync(running('a'), 2000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 2000 }]);
      });
    });

    await it('a continuation that takes the host down at once a second time is to blame', async () => {
      withDir((dir) => {
        new TurnJournal(dir).continuing('a', 1000);
        const once = takeTurns(dir);
        expect(once[0]?.blamed).toBe(undefined);
        const next = new TurnJournal(dir);
        next.hold(once);
        next.continuing('a', 2000);
        const twice = takeTurns(dir);
        expect(twice[0]?.blamed).toBe(true);
        // It stays so while it waits for the person, whatever the host dies of next.
        const third = new TurnJournal(dir);
        third.hold(twice);
        third.sync(running('b'), 3000);
        expect(takeTurns(dir).map(({ id, blamed, trial }) => [id, blamed, trial])).toStrictEqual([
          ['a', true, undefined],
          ['b', undefined, undefined],
        ]);
        // Woken by a message, its count goes on.
        const fourth = new TurnJournal(dir);
        fourth.hold(twice);
        fourth.sync(running('a'), 4000);
        expect(takeTurns(dir).map(({ deaths, blamed }) => [deaths, blamed])).toStrictEqual([[3, true]]);
      });
    });

    await it('an agent that a stop of the control group ended first leaves its turn on record', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.sync(running('a'), 1000);
        journal.sync(died('a'), 2000);
        journal.freeze();
        expect(takeInterrupted(dir).join()).toBe('a');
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

    await it('an old entry is kept for a window, which says so, and never gone on with here', async () => {
      withDir((dir) => {
        new TurnJournal(dir).sync(running('a'), 0);
        expect(takeInterrupted(dir)).toStrictEqual(['a']);
      });
      await withTurns([], { turns: [{ id: 'a', at: 0 }] }, async ({ left, prompts }) => {
        left.begin(0);
        await wait(20);
        expect(prompts.length).toBe(0);
        expect(left.offer().length).toBe(1);
      });
    });

    await it('a turn that waits for its place stays on record, whatever runs meanwhile', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.hold([
          { id: 'a', at: 1000 },
          { id: 'b', at: 1000 },
        ]);
        journal.continuing('a', 1100);
        journal.sync(running('a'), 2000);
        expect(takeTurns(dir).map(({ id, deaths }) => [id, deaths])).toStrictEqual([
          ['a', 1],
          ['b', undefined],
        ]);
      });
    });

    await it('it says which turns ran in Auto, as they are now', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        const inMode = (permissionMode: string): TurnSource[] => [
          { controller: { ...running('a')[0]!.controller, permissionMode } },
        ];
        journal.sync(inMode('manual'), 1000);
        journal.sync(inMode('auto'), 2000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 1000, ranAuto: true }]);
        journal.sync(inMode('manual'), 4000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 1000 }]);
      });
    });

    await it('it says what a turn had asked the person, as long as that is open', async () => {
      withDir((dir) => {
        const asking = (waitingQuestion: string | null): TurnSource[] =>
          running('a').map(({ controller }) => ({ controller: { ...controller, waitingQuestion } }));
        const journal = new TurnJournal(dir);
        journal.sync(asking('Bash'), 1000);
        journal.sync(died('a'), 1001);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 1000, asked: 'Bash' }]);
        const next = new TurnJournal(dir);
        next.sync(asking('Bash'), 3000);
        next.sync(asking(null), 3001);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 3000 }]);
      });
    });

    await it('a turn a window goes on with is a continuation, the one after it is not', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.hold([{ id: 'a', at: 1000 }]);
        journal.handOver('a');
        expect(existsSync(journalFile(dir))).toBe(false);
        journal.sync(running('a'), 2000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 2000, trial: true }]);
        journal.sync([], 4000);
        journal.sync(running('a'), 5000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 5000 }]);
      });
    });

    await it('continues each session with no viewer, in Manual, and skips one that cannot be opened', async () => {
      await withTurns(['moved', 'a'], {}, async ({ left, prompts, service, log, dir }) => {
        left.begin(0);
        await until(() => prompts.length === 1 && left.left === 0);
        // Marked before its prompt went out, and the one that could not be opened is off the record.
        expect(takeTurns(dir).map(({ id, trial }) => [id, trial])).toStrictEqual([['a', true]]);
        expect(prompts).toStrictEqual(['a manual: go on, a']);
        expect(service.all.length).toBe(1);
        expect(service.all[0]!.viewers).toBe(0);
        expect(log.some((line) => line.includes('it continues elsewhere'))).toBe(true);
      });
    });

    await it('starts none whose folder is gone and leaves it to a window', async () => {
      const folderGone = (id: string) => id === 'lost';
      await withTurns(['lost', 'a'], { folderGone }, async ({ left, prompts, log, dir }) => {
        left.begin(0);
        await until(() => prompts.length === 1 && log.some((line) => line.includes('folder is gone')));
        expect(prompts).toStrictEqual(['a manual: go on, a']);
        expect(left.offer().map(({ id }) => id)).toStrictEqual(['lost']);
        expect(takeInterrupted(dir).includes('lost')).toBe(true);
      });
    });

    await it('a chat opened in Auto and not spoken to is gone on with, in Manual', async () => {
      await withTurns(['a'], {}, async ({ left, prompts, service }) => {
        const { view } = service.host({ permissionMode: 'auto', events: SILENT } as never);
        view.bind({ id: 'a' } as never);
        left.begin(0);
        await until(() => prompts.length === 1);
        expect(prompts).toStrictEqual(['a manual: go on, a']);
        expect(service.all.length).toBe(1);
      });
    });

    await it('with the person’s choice, those that ran in Auto go on in it and no other', async () => {
      const turns = [
        { id: 'a', ranAuto: true as const },
        { id: 'b' },
        { id: 'held', ranAuto: true as const },
      ];
      const at = Date.now();
      for (const chosen of [true, false])
        await withTurns(
          [],
          { turns: turns.map((turn) => ({ ...turn, at })), autoAfterRestart: () => chosen },
          async ({ left, prompts }) => {
            left.begin(0);
            await until(() => prompts.length === 3);
            const a = chosen ? 'auto' : 'manual';
            // `held` is supervised: its host never puts it into Auto.
            expect([...prompts].sort()).toStrictEqual([
              `a ${a}: go on, a`,
              'b manual: go on, b',
              'held manual: go on, held',
            ]);
          },
        );
    });

    await it('a continuation keeps on record that it ran in Auto', async () => {
      withDir((dir) => {
        const journal = new TurnJournal(dir);
        journal.hold([{ id: 'a', at: 1000, ranAuto: true }]);
        journal.continuing('a', 2000);
        expect(takeLeft(dir)).toStrictEqual([{ id: 'a', at: 2000, ranAuto: true, trial: true }]);
      });
    });
  });

  await describe('host-turns: a window takes them over', async () => {
    await it('it gets all of them, and the host starts none', async () => {
      await withTurns(['a', 'b'], {}, async ({ left, prompts, dir }) => {
        left.begin(20);
        expect(left.offer().map(({ id }) => id)).toStrictEqual(['a', 'b']);
        // A second window finds nothing while the first one has not answered.
        expect(left.offer().length).toBe(0);
        await wait(60);
        expect(prompts.length).toBe(0);
        // Still on this record: a host that ends now loses none.
        expect(existsSync(journalFile(dir))).toBe(true);
        left.taken();
        expect(existsSync(journalFile(dir))).toBe(false);
        await wait(20);
        expect(prompts.length).toBe(0);
        expect(left.offer().length).toBe(0);
      });
    });

    await it('a window that goes away before it has them gives them back', async () => {
      await withTurns(['a'], {}, async ({ left, prompts }) => {
        left.begin(20);
        left.offer();
        await wait(40);
        left.back();
        await until(() => prompts.length === 1);
      });
    });

    await it('a window that comes late gets what still waits', async () => {
      await withTurns(['a'], { room: () => false }, async ({ left, prompts }) => {
        left.begin(0);
        await wait(20);
        expect(left.offer().map(({ id }) => id)).toStrictEqual(['a']);
        left.taken();
        expect(prompts.length).toBe(0);
      });
    });

    await it('the default profile never goes on alone, and hands them over all the same', async () => {
      await withTurns(['a'], { alone: false }, async ({ left, prompts }) => {
        left.begin(0);
        await wait(20);
        expect(prompts.length).toBe(0);
        expect(left.offer().length).toBe(1);
        left.back();
        await wait(20);
        expect(prompts.length).toBe(0);
      });
    });

    await it('the one Lotsman dies of is only handed over; the others go on at once', async () => {
      const at = Date.now();
      const turns = [
        { id: 'bad', at, deaths: 2, blamed: true as const },
        { id: 'a', at, deaths: 1, died: true as const },
        { id: 'b', at, deaths: 3, died: true as const },
      ];
      const told: number[] = [];
      const tell = (count: number) => void told.push(count);
      await withTurns([], { turns, tell }, async ({ left, prompts }) => {
        left.begin(0);
        await until(() => prompts.length === 2);
        await wait(20);
        expect(prompts.length).toBe(2);
        expect(told).toStrictEqual([1]);
        expect(left.offer()).toStrictEqual([turns[0]]);
      });
    });

    await it('nobody knows which one it is: they go on one at a time', async () => {
      const at = Date.now();
      const turns = ['a', 'b'].map((id) => ({
        id,
        at,
        deaths: 2,
        trial: true as const,
        died: true as const,
      }));
      await withTurns([], { turns }, async ({ left, prompts, service }) => {
        const find = service.find.bind(service);
        // The first one's turn goes on for as long as the test says.
        let runs = true;
        service.find = (id) =>
          id === 'a' && prompts.length > 0 ? ({ controller: { turnRunning: runs } } as never) : find(id);
        left.begin(0);
        await until(() => prompts.length === 1);
        await wait(50);
        expect(prompts.length).toBe(1);
        expect(left.left).toBe(1);
        runs = false;
        left.stop();
        left.begin(0);
        await until(() => prompts.length === 2);
      });
    });

    await it('with nobody to go on with them, somebody is told how many stand still, once', async () => {
      const told: number[] = [];
      const tell = (count: number) => void told.push(count);
      await withTurns(['a', 'b'], { alone: false, tell }, async ({ left }) => {
        left.begin(0);
        await until(() => told.length > 0);
        left.offer();
        left.back();
        await wait(20);
        expect(told).toStrictEqual([2]);
      });
      // A window that came in time shows them itself.
      told.length = 0;
      await withTurns(['a'], { alone: false, tell }, async ({ left }) => {
        left.begin(20);
        left.offer();
        left.taken();
        await wait(50);
        expect(told.length).toBe(0);
      });
    });
  });

  await describe('host-turns: no window, so the paired devices are asked', async () => {
    /** Devices that are asked, and whose answer the test gives. `there`: somebody can be asked. */
    const devices = () => {
      const made = {
        there: true,
        asked: [] as string[],
        closed: 0,
        answer: (_answer: 'yes' | 'no'): void => undefined,
        ask: (turns: readonly LeftTurn[]): PublishedQuestion | null => {
          if (!made.there) return null;
          made.asked.push(turns.map(({ id }) => id).join());
          return {
            id: 'W1',
            watch: (onAnswer) => {
              made.answer = onAnswer;
              return () => undefined;
            },
            settle: () => void (made.closed += 1),
          };
        },
      };
      return made;
    };

    await it('one question for all of them; a yes goes on with each, in Manual', async () => {
      const asks = devices();
      await withTurns(['a', 'b'], { alone: false, ask: asks.ask }, async ({ left, prompts, dir }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        left.look();
        expect(asks.asked).toStrictEqual(['a,b']);
        expect(prompts.length).toBe(0);
        // On record while it is open: a second restart asks again and loses none.
        expect(takeTurnsKept(dir)).toStrictEqual(['a', 'b']);
        asks.answer('yes');
        await until(() => prompts.length === 2);
        expect([...prompts].sort()).toStrictEqual(['a manual: go on, a', 'b manual: go on, b']);
        left.look();
        expect(asks.asked.length).toBe(1);
      });
    });

    await it('a no leaves them for good, for a window and the next start too', async () => {
      const asks = devices();
      await withTurns(['a'], { alone: false, ask: asks.ask }, async ({ left, prompts, dir }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        asks.answer('no');
        left.look();
        await wait(20);
        expect(prompts.length).toBe(0);
        expect(asks.asked.length).toBe(1);
        expect(left.offer().length).toBe(0);
        expect(existsSync(journalFile(dir))).toBe(false);
      });
    });

    await it('while nobody can be asked it looks again', async () => {
      const asks = devices();
      asks.there = false;
      await withTurns(['a'], { alone: false, ask: asks.ask }, async ({ left }) => {
        left.begin(0);
        await wait(20);
        left.look();
        expect(asks.asked.length).toBe(0);
        asks.there = true;
        left.look();
        expect(asks.asked).toStrictEqual(['a']);
      });
    });

    await it('a session the person went on with is not gone on with a second time', async () => {
      const asks = devices();
      await withTurns(['a', 'b'], { alone: false, ask: asks.ask }, async ({ left, prompts, journal }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        journal.sync(running('a'));
        journal.sync([]);
        asks.answer('yes');
        await until(() => prompts.length === 1);
        await wait(20);
        expect(prompts).toStrictEqual(['b manual: go on, b']);
      });
    });

    await it('the question closes when nothing is left to go on with', async () => {
      const asks = devices();
      await withTurns(['a'], { alone: false, ask: asks.ask }, async ({ left, journal }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        left.look();
        expect(asks.closed).toBe(0);
        journal.sync(running('a'));
        left.look();
        expect(asks.closed).toBe(1);
        expect(left.offer().length).toBe(0);
      });
    });

    await it('a window that comes takes them and the question closes; gone again, they are asked about', async () => {
      const asks = devices();
      await withTurns(['a'], { alone: false, ask: asks.ask }, async ({ left, prompts }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        expect(left.offer().length).toBe(1);
        expect(asks.closed).toBe(1);
        left.look();
        expect(asks.asked.length).toBe(1);
        left.back();
        expect(asks.asked.length).toBe(2);
        left.offer();
        left.taken();
        left.look();
        expect(asks.asked.length).toBe(2);
        expect(prompts.length).toBe(0);
      });
    });

    await it('it names none that is to blame, and none older than a day', async () => {
      const asks = devices();
      const turns = [
        { id: 'bad', at: Date.now(), deaths: 2, blamed: true as const },
        { id: 'old', at: 1 },
        { id: 'a', at: Date.now() },
      ];
      await withTurns([], { turns, alone: false, ask: asks.ask }, async ({ left }) => {
        left.begin(0);
        await until(() => asks.asked.length === 1);
        expect(asks.asked).toStrictEqual(['a']);
      });
    });

    await it('a host that goes on alone asks nobody', async () => {
      const asks = devices();
      await withTurns(['a'], { ask: asks.ask }, async ({ left, prompts }) => {
        left.begin(0);
        await until(() => prompts.length === 1);
        left.look();
        expect(asks.asked.length).toBe(0);
      });
    });
  });

  await describe('host-turns: what the question says', async () => {
    const turn = (title: string, more: Partial<AskedTurn> = {}): AskedTurn => ({
      title,
      child: false,
      auto: false,
      ...more,
    });

    await it('how many, where, in which mode, and their names', async () => {
      expect(leftTurnsText([turn('Tidy up')], 'box')).toBe(
        '1 session on box was cut off by a restart. Go on with it, in Manual?\n• Tidy up',
      );
      expect(leftTurnsText([turn('A', { auto: true }), turn('B', { auto: true })], 'box')).toBe(
        '2 sessions on box were cut off by a restart. Go on with them, in Auto as before?\n• A\n• B',
      );
      expect(leftTurnsText([turn('A', { auto: true }), turn('B')], 'box').split('\n')[0]).toBe(
        '2 sessions on box were cut off by a restart. Go on with them, 1 in Auto as before?',
      );
    });

    await it('a long list names the person’s own sessions first and counts the rest', async () => {
      const children = Array.from({ length: 9 }, (_, n) => turn(`child ${n}`, { child: true }));
      const lines = leftTurnsText([...children, turn('mine')], 'box').split('\n');
      expect(lines[0]!.startsWith('10 sessions')).toBe(true);
      expect(lines[1]).toBe('• mine');
      expect(lines.length).toBe(10);
      expect(lines.at(-1)).toBe('• 2 more');
    });
  });
};

/** The ids on record, left there. */
const takeTurnsKept = (dir: string): string[] =>
  Object.keys(JSON.parse(readFileSync(journalFile(dir), 'utf8')));

const SILENT = { onSnapshot: () => undefined, onEntries: () => undefined };
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
async function until(ready: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !ready(); await wait(5))
    if (Date.now() > end) throw new Error('waited in vain');
}

/** The turns of `ids` left to a host whose chats only write down what they are told, and in which mode. */
async function withTurns(
  ids: readonly string[],
  options: Partial<
    Pick<
      ConstructorParameters<typeof LeftTurns>[1],
      'room' | 'alone' | 'folderGone' | 'autoAfterRestart' | 'ask' | 'tell'
    >
  > & {
    readonly turns?: readonly LeftTurn[];
  },
  run: (made: {
    left: LeftTurns;
    prompts: string[];
    service: SessionService;
    log: string[];
    dir: string;
    journal: TurnJournal;
  }) => Promise<void>,
): Promise<void> {
  const { turns, ...ports } = options;
  const prompts: string[] = [];
  const log: string[] = [];
  const service = new SessionService({
    build: ({ permissionMode }) => {
      const chat = {
        snapshot: { sessionId: null as string | null, attachment: { status: 'attached' } },
        turnRunning: false,
        permissionMode: permissionMode ?? 'manual',
        bind: (session: { id: string }) => (chat.snapshot.sessionId = session.id),
        setSessionMode: (mode: 'manual' | 'auto') => (chat.permissionMode = mode),
        prompt: async (text: string) =>
          void prompts.push(`${chat.snapshot.sessionId} ${chat.permissionMode}: ${text}`),
      };
      return chat as never;
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'turns-'));
  const journal = new TurnJournal(dir);
  const left = new LeftTurns(turns ?? ids.map((id) => ({ id, at: Date.now() })), {
    service,
    journal,
    optionsFor: () => ({}) as never,
    resume: (id) => {
      if (id === 'moved') throw new Error('it continues elsewhere');
      return { spec: {} as never, session: { id, ...(id === 'held' ? { supervised: true } : {}) } as never };
    },
    text: (id) => `go on, ${id}`,
    room: () => true,
    alone: true,
    log: (line) => log.push(line),
    ...ports,
  });
  try {
    await run({ left, prompts, service, log, dir, journal });
  } finally {
    left.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}
