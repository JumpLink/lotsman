// The processor watcher (ADR 0063): generated readings, no real load.

import { describe, expect, it } from '@gjsify/unit';

import {
  busyShare,
  busyUnits,
  overloadedNow,
  PROCESSOR_FINE,
  ProcessorLoad,
  processorPressureFrom,
  processorTimeFrom,
  processorUsers,
  ProcessorWatch,
  type ProcessorPressure,
  type ProcessorState,
  type ProcessorUser,
} from '@lotsman/core';

import { processorForAgents, processorNotice, stagedProcessor } from '../../../src/core/processor-notice.ts';
import { parseAgentSessions, processorNow, startProcessorWatch } from '../../../src/core/processor-watch.ts';

const FULL: ProcessorPressure = { avg60: 57, avg300: 41 };
const CALM: ProcessorPressure = { avg60: 6, avg300: 8 };

const USER = '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service';
const AGENTS = `${USER}/app.slice/app-example.slice`;
const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const SESSIONS = [
  { group: ONE, session: 'ses_one' },
  { group: TWO, session: 'ses_two' },
];

/** What `USE_SCRIPT` prints for units that used so many threads for ten seconds. */
function uses(threads: Readonly<Record<string, number>>): string {
  const look = (at: number, factor: number): string =>
    [
      `${at}.00 99.00`,
      ...Object.entries(threads).map(
        ([unit, used]) => `${unit}/cpu.stat:usage_usec ${1_000_000 + used * factor * 1e6}`,
      ),
    ].join('\n');
  return `${look(100, 0)}\n--\n${look(110, 10)}\n`;
}

/** What `OWNER_SCRIPT` prints: `[unit, pids]`, `[pid, parent, id?]`. */
function owners(
  units: readonly (readonly [string, readonly number[]])[],
  processes: readonly (readonly [number, number, string?])[],
): string {
  return [
    ...units.flatMap(([unit, pids]) => [`unit ${unit}`, ...pids.map(String)]),
    ...processes.flatMap(([pid, , id]) => (id ? [`/proc/${pid}/environ:LOTSMAN_AGENT_GROUP=${id}`] : [])),
    ...processes.map(([pid, parent]) => `/proc/${pid}/status:PPid:\t${parent}`),
  ].join('\n');
}

const usersOf = (threads: Readonly<Record<string, number>>, printed: string): readonly ProcessorUser[] =>
  processorUsers(busyUnits(uses(threads)), printed, SESSIONS);

/** A device whose numbers and clock the test sets. */
function device() {
  const state = {
    now: 0,
    pressure: CALM as ProcessorPressure | null,
    /** Percent busy since the look before. */
    busy: 100,
    active: true,
    reads: { pressure: 0, time: 0, users: 0 },
    shown: [] as ProcessorState[],
  };
  const time = { busy: 0, total: 0 };
  const watch = new ProcessorWatch({
    pressure: () => (state.reads.pressure++, state.pressure),
    time: () => {
      state.reads.time++;
      time.busy += state.busy;
      time.total += 100;
      return { ...time };
    },
    users: async () => (state.reads.users++, [{ kind: 'container', threads: 15 }]),
    active: () => state.active,
    onState: (next) => void state.shown.push(next),
    now: () => state.now,
  });
  const looks = async (count: number): Promise<void> => {
    for (let at = 0; at < count; at++) {
      state.now += 30_000;
      watch.look();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { state, watch, looks };
}

export default async () => {
  await describe('processor: what is read', async () => {
    await it('takes the pressure of the last minute and the last five', async () => {
      const text =
        'some avg10=63.48 avg60=22.06 avg300=10.04 total=1990861040\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n';
      expect(processorPressureFrom(text)).toStrictEqual({ avg60: 22.06, avg300: 10.04 });
    });

    await it('says nothing where the kernel does not', async () => {
      expect(processorPressureFrom('')).toBe(null);
      expect(processorTimeFrom('')).toBe(null);
    });

    await it('does not count waiting for a disk as work', async () => {
      const before = processorTimeFrom('cpu  100 0 0 100 0 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\n')!;
      const after = processorTimeFrom('cpu  150 10 20 110 10 0 0 0 40 0\n')!;
      expect(after).toStrictEqual({ busy: 180, total: 300 });
      expect(busyShare(before, after)).toBe(80);
      expect(busyShare(after, after)).toBe(null);
    });
  });

  await describe('processor: overloaded or not', async () => {
    await it('needs minutes of waiting and a busy device', async () => {
      expect(overloadedNow(FULL, 99)).toBe(true);
      // A build that has only just begun.
      expect(overloadedNow({ avg60: 80, avg300: 22 }, 100)).toBe(false);
      // Loops held to a quota wait for that, while half of the device is idle.
      expect(overloadedNow({ avg60: 63, avg300: 60 }, 51)).toBe(false);
      expect(overloadedNow(FULL, null)).toBe(false);
    });

    await it('does not flicker between its two marks', async () => {
      const load = new ProcessorLoad();
      expect(load.look(FULL, 99)).toBe(true);
      const between = { avg60: 25, avg300: 28 };
      for (let look = 0; look < 10; look++) expect(load.look(between, 85)).toBe(true);
      expect(load.look(CALM, 40)).toBe(true);
      expect(load.look(CALM, 40)).toBe(true);
      // Back up once: it counts from the beginning.
      expect(load.look(between, 85)).toBe(true);
      expect(load.look(CALM, 40)).toBe(true);
      expect(load.look(CALM, 40)).toBe(true);
      expect(load.look(CALM, 40)).toBe(false);
      for (let look = 0; look < 10; look++) expect(load.look(between, 85)).toBe(false);
    });

    await it('ends when only something with a quota still waits', async () => {
      const load = new ProcessorLoad();
      load.look(FULL, 99);
      load.look(FULL, 30);
      load.look(FULL, 30);
      expect(load.look(FULL, 30)).toBe(false);
    });
  });

  await describe('processor: the watcher', async () => {
    await it('reads one small file while it is calm, and nothing without an agent', async () => {
      const { state, looks } = device();
      await looks(5);
      expect(state.reads).toStrictEqual({ pressure: 5, time: 0, users: 0 });
      state.active = false;
      await looks(5);
      expect(state.reads.pressure).toBe(5);
      expect(state.shown).toStrictEqual([]);
    });

    await it('says it once, names who uses it every two minutes, and says when it is over', async () => {
      const { state, watch, looks } = device();
      state.pressure = FULL;
      // The first look has nothing to compare the processors with.
      await looks(1);
      expect(watch.state.overloaded).toBe(false);
      await looks(1);
      expect(state.shown).toStrictEqual([
        { overloaded: true, since: 60_000, users: [] },
        { overloaded: true, since: 60_000, users: [{ kind: 'container', threads: 15 }] },
      ]);
      await looks(4);
      expect(state.reads.users).toBe(2);
      state.pressure = CALM;
      // Also when the last agent has ended meanwhile.
      state.active = false;
      await looks(3);
      expect(watch.state).toStrictEqual(PROCESSOR_FINE);
      expect(state.shown.at(-1)).toStrictEqual(PROCESSOR_FINE);
    });

    await it('says nothing about a scope at its own limit', async () => {
      const { state, looks } = device();
      state.pressure = { avg60: 90, avg300: 90 };
      state.busy = 45;
      await looks(20);
      expect(state.shown).toStrictEqual([]);
    });

    await it('stays quiet when the numbers go away', async () => {
      const { state, looks } = device();
      state.pressure = null;
      await looks(3);
      expect(state.shown).toStrictEqual([]);
    });

    await it('is off with LOTSMAN_PROCESSOR_WATCH=0', async () => {
      const ports = { active: () => true, users: async () => [] };
      expect(startProcessorWatch(ports, { LOTSMAN_PROCESSOR_WATCH: '0' })).toBe(null);
      expect(await processorNow({ pressure: () => FULL }, { LOTSMAN_PROCESSOR_WATCH: 'false' })).toBe(null);
    });
  });

  await describe('processor: who uses it', async () => {
    const agent = `${AGENTS}/lotsman-agent-1-a-1.scope`;
    const build = `${USER}/app.slice/run-p10-i11.scope`;
    const container = `${USER}/user.slice/libpod-${'a'.repeat(64)}.scope`;

    await it('adds a scope and a container to the session that started them', async () => {
      const printed = owners(
        [
          [agent, [100, 101]],
          [build, [200, 201]],
          [container, [300, 301]],
        ],
        [
          [100, 1, ONE],
          [101, 100, ONE],
          // `systemd-run` hands the environment on, a compiler below it may not.
          [200, 1, ONE],
          [201, 200],
          // A container's environment is its own; its parent is `conmon`, and that was started by `podman`.
          [299, 1, ONE],
          [300, 299],
          [301, 300],
        ],
      );
      const found = usersOf({ [agent]: 1, [build]: 4, [container]: 10 }, printed);
      expect(found).toStrictEqual([{ kind: 'session', session: 'ses_one', threads: 15 }]);
    });

    await it('names what it cannot tell by its kind, and blames nobody', async () => {
      const app = `${USER}/app.slice/app-gnome-org.example.Browser-77.scope`;
      const service = '/sys/fs/cgroup/system.slice/example\\x2dd.service';
      const terminal = `${USER}/app.slice/vte-spawn-0a1b.scope`;
      const docker = `/sys/fs/cgroup/system.slice/docker-${'b'.repeat(64)}.scope`;
      const units = { [container]: 6, [docker]: 3, [build]: 5, [app]: 4, [service]: 3.5, [terminal]: 2 };
      const printed = owners(
        Object.keys(units).map((unit, at) => [unit, [400 + at]] as const),
        Object.keys(units).map((_unit, at) => [400 + at, 1] as const),
      );
      expect(usersOf(units, printed)).toStrictEqual([
        { kind: 'container', threads: 9 },
        { kind: 'build', threads: 5 },
        { kind: 'program', name: 'org.example.Browser', threads: 4 },
        { kind: 'program', name: 'example-d', threads: 3.5 },
        { kind: 'program', name: null, threads: 2 },
      ]);
    });

    await it('does not choose between two sessions, or between a session and somebody else', async () => {
      const units = { [container]: 6, [build]: 5 };
      const printed = owners(
        [
          [container, [300, 301]],
          [build, [200, 201]],
        ],
        [
          [300, 1, ONE],
          [301, 1, TWO],
          [200, 1, ONE],
          [201, 1],
        ],
      );
      expect(usersOf(units, printed).map(({ kind }) => kind)).toStrictEqual(['container', 'build']);
    });

    await it('keeps an orphan in an agent’s own scope with that agent', async () => {
      const printed = owners(
        [[agent, [100, 101]]],
        [
          [100, 1, TWO],
          [101, 1],
        ],
      );
      expect(usersOf({ [agent]: 3 }, printed)).toStrictEqual([
        { kind: 'session', session: 'ses_two', threads: 3 },
      ]);
    });

    await it('says so when the agent has ended, and leaves out a process that has', async () => {
      const printed = owners([[build, [200, 999]]], [[200, 1, GONE]]);
      expect(usersOf({ [build]: 3 }, printed)).toStrictEqual([{ kind: 'left', threads: 3 }]);
    });

    await it('leaves out what uses little, and counts a unit that has just begun', async () => {
      const [first, second] = uses({ [build]: 2, [agent]: 0.2 }).split('--\n');
      const late = first!.replace(/^.*run-.*\n/m, '');
      const [found, ...others] = busyUnits(`${late}--\n${second}`);
      expect(others).toStrictEqual([]);
      expect(found!.unit).toBe(build);
      expect(found!.threads).toBe(2.1);
      expect(busyUnits('')).toStrictEqual([]);
    });

    await it('stops at parents that go in a circle', async () => {
      const printed = owners(
        [[build, [200]]],
        [
          [200, 201],
          [201, 200],
        ],
      );
      expect(usersOf({ [build]: 3 }, printed)).toStrictEqual([{ kind: 'build', threads: 3 }]);
    });

    await it('reads what the host of the sessions answers, and nothing out of anything else', async () => {
      expect(
        parseAgentSessions([{ group: ONE, session: 'ses_one', idle: true }, { group: 4 }, null]),
      ).toStrictEqual([{ group: ONE, session: 'ses_one', idle: true }]);
      expect(parseAgentSessions({ sessions: [] })).toStrictEqual([]);
    });
  });

  await describe('processor: what is said', async () => {
    const titleOf = (id: string): string | null =>
      id === 'ses_one' ? 'Example of a title that is far too long' : null;
    const state = (...users: ProcessorUser[]): ProcessorState => ({ overloaded: true, since: 0, users });

    await it('names the largest and what waits, in three lines at 360 px', async () => {
      const text = processorNotice(
        state({ kind: 'session', session: 'ses_one', threads: 15.2 }),
        20,
        2,
        titleOf,
      )!;
      expect(text).toBe(
        'The processor is overloaded. The session “Example of a titl…” uses 15 of 20 threads. 2 new sessions wait.',
      );
      expect(text.length < 125).toBe(true);
      expect(processorNotice(state(), 20, 0)).toBe('The processor is overloaded.');
      expect(processorNotice(PROCESSOR_FINE, 20, 1)).toBe(null);
    });

    await it('does not name a session it does not know', async () => {
      const text = (user: ProcessorUser): string => processorNotice(state(user), 8, 0, titleOf)!;
      expect(text({ kind: 'session', session: 'ses_two', threads: 3 })).toContain('One session uses 3 of 8');
      expect(text({ kind: 'container', threads: 3 })).toContain('A container uses 3 of 8');
      expect(text({ kind: 'build', threads: 0.6 })).toContain('A build outside Lotsman uses 1 of 8');
      expect(text({ kind: 'program', name: null, threads: 3 })).toContain('Another program uses');
    });

    await it('tells an agent to hold back, and says nothing where nothing is known', async () => {
      const looked = (pressure: ProcessorPressure, busy: number) => {
        let at = 0;
        return processorNow({
          pressure: () => pressure,
          time: () => ({ busy: busy * at, total: 100 * at++ }),
          sleep: async () => {},
        });
      };
      expect(processorForAgents(await looked(FULL, 99))).toContain('Hold back large builds and test runs');
      expect(processorForAgents(await looked(FULL, 50))).toBe('Processor: not overloaded.');
      expect(processorForAgents(await looked(CALM, 99))).toBe('Processor: not overloaded.');
      expect(processorForAgents(await processorNow({ pressure: () => null }))).toBe(null);
    });

    await it('stages the banner for a look without the load', async () => {
      expect(stagedProcessor(undefined, [])).toBe(null);
      expect(stagedProcessor('session', ['ses_one'])!.waiting.length).toBe(2);
    });
  });
};
