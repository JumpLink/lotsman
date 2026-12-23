import { describe, expect, it } from '@gjsify/unit';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AgentOutOfMemoryError,
  AgentSession,
  cgroupMemory,
  cgroupOf,
  failureText,
  groupsFromProc,
  liveAgentGroups,
  measureAgents,
  memoryMarks,
  memoryReadingFrom,
  MemoryStages,
  MemoryWatchdog,
  openAgent,
  parseMemoryState,
  SessionService,
  STAGE,
  stageOf,
  stoppedForMemory,
  type GroupMemory,
  type MemoryReading,
  type WatchedGroup,
} from '@lotsman/core';

import { memoryNotice, stagedMemory } from '../../../src/core/memory-notice.ts';
import { claimStop, sessionRoom } from '../../../src/core/memory-watch.ts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const DESKTOP = 62 * GIB;

const reading = (available: number, some = 0, full = 0, total = DESKTOP): MemoryReading => ({
  total,
  available,
  some,
  full,
});

/** A device whose memory the test sets, with invented agents: nothing here uses any. */
function device(sizes: Readonly<Record<string, number>>) {
  const stopped: string[] = [];
  const logged: string[] = [];
  const state = { now: 0, reading: reading(40 * GIB), idle: 0, mayStop: true, measured: 0, freed: true };
  const held = new Map<WatchedGroup, GroupMemory>();
  for (const [name, bytes] of Object.entries(sizes)) {
    const group: WatchedGroup = {
      name,
      stopForMemory: async (used) => {
        stopped.push(`${name} ${used / GIB}`);
        held.delete(group);
        if (state.freed) state.reading = { ...state.reading, available: state.reading.available + used };
      },
    };
    held.set(group, { resident: bytes, swap: 0 });
  }
  const watchdog = new MemoryWatchdog(
    {
      read: () => state.reading,
      groups: () => [...held.keys()],
      measure: async () => {
        state.measured += 1;
        return new Map(held);
      },
      endIdle: async () => {
        const ended = state.idle;
        state.idle = 0;
        return ended;
      },
      mayStop: () => state.mayStop,
      log: (line) => logged.push(line),
      now: () => state.now,
    },
    memoryMarks(DESKTOP),
  );
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      await watchdog.look();
      state.now += 1000;
    }
  };
  return { state, stopped, logged, watchdog, pass };
}

export default async () => {
  await describe('memory — the stages', async () => {
    await it('takes the marks from the device', () => {
      const desktop = memoryMarks(DESKTOP);
      expect(
        [desktop.tight, desktop.veryTight, desktop.emergency].map((mark) => (mark / GIB).toFixed(1)),
      ).toStrictEqual(['6.2', '3.7', '1.9']);
      // A phone keeps the 1 GiB a session start always asked for.
      const phone = memoryMarks(7.5 * GIB);
      expect([phone.tight, phone.veryTight, phone.emergency].map((mark) => mark / MIB)).toStrictEqual([
        1024, 640, 384,
      ]);
    });

    await it('reads /proc, with and without pressure', () => {
      const meminfo = 'MemTotal: 8000 kB\nMemFree: 1 kB\nMemAvailable:    2048 kB\nSwapFree: 9999999 kB\n';
      const pressure =
        'some avg10=12.50 avg60=1.00 avg300=0.10 total=5\nfull avg10=3.00 avg60=0.00 avg300=0.00 total=1\n';
      const expected = { total: 8000 * 1024, available: 2048 * 1024 };
      expect(memoryReadingFrom(meminfo, pressure)).toStrictEqual({ ...expected, some: 12.5, full: 3 });
      expect(memoryReadingFrom(meminfo, '')).toStrictEqual({ ...expected, some: 0, full: 0 });
      expect(memoryReadingFrom('MemTotal: 8000 kB\n', '')).toBe(null);
    });

    await it('needs little available memory; pressure alone is never a stage', () => {
      const marks = memoryMarks(DESKTOP);
      const stage = (available: number, some = 0, full = 0) => stageOf(reading(available, some, full), marks);
      expect(stage(30 * GIB, 90, 80)).toBe(STAGE.fine);
      expect(stage(8 * GIB)).toBe(STAGE.fine);
      expect(stage(8 * GIB, 15)).toBe(STAGE.tight);
      expect(stage(5 * GIB)).toBe(STAGE.tight);
      expect(stage(5 * GIB, 15)).toBe(STAGE.veryTight);
      expect(stage(3 * GIB)).toBe(STAGE.veryTight);
      expect(stage(3 * GIB, 50, 30)).toBe(STAGE.emergency);
      expect(stage(1.5 * GIB)).toBe(STAGE.veryTight);
      expect(stage(1.5 * GIB, 15)).toBe(STAGE.emergency);
      expect(stage(0.5 * GIB)).toBe(STAGE.emergency);
    });

    await it('ignores a peak, and leaves a stage only with some distance', () => {
      const stages = new MemoryStages(memoryMarks(DESKTOP));
      expect(stages.look(reading(5 * GIB), 0)).toBe(STAGE.fine);
      expect(stages.look(reading(20 * GIB), 3000)).toBe(STAGE.fine);
      expect(stages.look(reading(5 * GIB), 4000)).toBe(STAGE.fine);
      expect(stages.look(reading(5 * GIB), 9000)).toBe(STAGE.tight);
      // Just over the mark is not out of it, however long.
      expect(stages.look(reading(7 * GIB), 60_000)).toBe(STAGE.tight);
      expect(stages.look(reading(20 * GIB), 61_000)).toBe(STAGE.tight);
      expect(stages.look(reading(20 * GIB), 71_000)).toBe(STAGE.fine);
    });

    await it('is quick when almost nothing is left', () => {
      const stages = new MemoryStages(memoryMarks(DESKTOP));
      stages.look(reading(0.3 * GIB), 0);
      expect(stages.look(reading(0.3 * GIB), 2000)).toBe(STAGE.emergency);
    });
  });

  await describe('memory — what the watchdog does', async () => {
    await it('does nothing while there is enough, and does not even measure', async () => {
      const d = device({ a: 14 * GIB });
      await d.pass(60);
      expect(d.state.measured).toBe(0);
      expect(d.watchdog.state.stage).toBe(STAGE.fine);
    });

    await it('stage 1 only says so', async () => {
      const d = device({ a: 14 * GIB });
      d.state.idle = 2;
      d.state.reading = reading(5 * GIB);
      await d.pass(60);
      expect(d.watchdog.state).toStrictEqual({ stage: STAGE.tight, idleEnded: 0, elsewhere: false });
      expect(d.state.idle).toBe(2);
      expect(d.stopped).toStrictEqual([]);
    });

    await it('stage 2 ends idle agents, never a working one', async () => {
      const d = device({ a: 14 * GIB });
      d.state.idle = 2;
      d.state.reading = reading(3 * GIB);
      await d.pass(9);
      expect(d.state.idle).toBe(2);
      await d.pass(60);
      expect(d.watchdog.state).toStrictEqual({ stage: STAGE.veryTight, idleEnded: 2, elsewhere: false });
      expect(d.stopped).toStrictEqual([]);
      expect(d.state.measured < 20).toBe(true);
    });

    await it('stage 3 stops the largest, not the newest, and only one', async () => {
      const d = device({ small: 3 * GIB, large: 14 * GIB, newest: 5 * GIB });
      d.state.reading = reading(0.5 * GIB, 40, 20);
      await d.pass(120);
      expect(d.stopped).toStrictEqual(['large 14']);
      expect(d.watchdog.state.stage).toBe(STAGE.fine);
    });

    await it('stage 3 ends idle agents first and gives that a moment', async () => {
      const d = device({ a: 14 * GIB });
      d.state.idle = 1;
      d.state.reading = reading(0.5 * GIB);
      await d.pass(4);
      expect(d.state.idle).toBe(0);
      expect(d.stopped).toStrictEqual([]);
      await d.pass(4);
      expect(d.stopped).toStrictEqual(['a 14']);
    });

    await it('waits for the memory after a stop, and takes the next one if it does not come', async () => {
      const d = device({ a: 14 * GIB, b: 13 * GIB });
      d.state.freed = false;
      d.state.reading = reading(0.5 * GIB);
      await d.pass(30);
      expect(d.stopped).toStrictEqual(['a 14']);
      await d.pass(10);
      expect(d.stopped).toStrictEqual(['a 14', 'b 13']);
    });

    await it('ends nothing when something else holds the memory, and says so', async () => {
      const d = device({ a: 2 * GIB });
      d.state.idle = 1;
      d.state.reading = reading(0.5 * GIB, 60, 40);
      await d.pass(60);
      expect(d.watchdog.state.elsewhere).toBe(true);
      expect(d.state.idle).toBe(1);
      expect(d.stopped).toStrictEqual([]);
    });

    await it('leaves the stop to another Lotsman that was faster', async () => {
      const d = device({ a: 14 * GIB });
      d.state.mayStop = false;
      d.state.reading = reading(0.5 * GIB);
      await d.pass(30);
      expect(d.stopped).toStrictEqual([]);
    });

    await it('one stop at a time per device', () => {
      const directory = join(mkdtempSync(join(tmpdir(), 'lotsman-claim-')), 'memory');
      expect(claimStop(directory, 1_000_000)).toBe(true);
      expect(claimStop(directory, 1_000_001)).toBe(false);
      expect(claimStop(directory, 1_010_001)).toBe(false);
      expect(claimStop(directory, 1_020_001)).toBe(true);
    });

    await it('one rule for a start, held as long as the stage is', () => {
      const tight = { stage: STAGE.tight, idleEnded: 0, elsewhere: false };
      expect(sessionRoom(reading(20 * GIB), null).enough).toBe(true);
      expect(sessionRoom(reading(5 * GIB), null).enough).toBe(false);
      expect(sessionRoom(reading(7 * GIB), tight).enough).toBe(false);
      expect(sessionRoom(null, null)).toStrictEqual({ enough: false, available: null });
    });

    await it('says what was done, and nothing while all is well', () => {
      const say = (stage: 0 | 1 | 2 | 3, idleEnded = 0, elsewhere = false) =>
        memoryNotice({ stage, idleEnded, elsewhere });
      expect(say(0)).toBe(null);
      expect(say(1)).toContain('no new sessions');
      expect(say(2, 1)).toContain('1 idle agent was ended');
      expect(say(2, 3)).toContain('3 idle agents were ended');
      expect(say(2, 0, true)).toContain('another program');
      expect(parseMemoryState({ stage: 2, idleEnded: 3, elsewhere: false }).idleEnded).toBe(3);
      expect(parseMemoryState(undefined).stage).toBe(STAGE.fine);
      expect(parseMemoryState({ stage: 9 }).stage).toBe(STAGE.fine);
      expect(stagedMemory('0')).toBe(null);
      expect(stagedMemory('idle')?.idleEnded).toBe(2);
    });

    await it('offers to go on after a stop for memory only', () => {
      const line = { kind: 'system' };
      const memory = { ...line, failure: { kind: 'memory' } };
      expect(stoppedForMemory([memory, line])).toBe(true);
      expect(stoppedForMemory([memory, { ...line, failure: { kind: 'empty' } }])).toBe(false);
      expect(stoppedForMemory([line])).toBe(false);
      expect(failureText({ kind: 'memory', bytes: 14 * GIB }).title).toBe(
        'Stopped because memory ran out (14 GB)',
      );
    });
  });

  await describe('memory — idle agents of a host', async () => {
    await it('ends only what does nothing, and keeps the session', async () => {
      const rested: string[] = [];
      const service = new SessionService({
        build: (options) => {
          const session = new AgentSession(options);
          const is = (what: string) => options.command.id.includes(what);
          const fake = {
            agentRunning: !is('ended'),
            turnRunning: is('turn'),
            tasksRunning: is('tasks'),
            permissionWaiting: is('asking'),
            restartAgent: async (how: { keepLimits?: boolean }) => {
              rested.push(`${options.command.id} ${how.keepLimits}`);
              return true;
            },
          };
          return new Proxy(session, {
            get: (target, key) => {
              if (key in fake) return fake[key as keyof typeof fake];
              const value: unknown = Reflect.get(target, key, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
        },
      });
      const events = { onSnapshot: () => undefined, onEntries: () => undefined };
      for (const id of ['idle', 'turn', 'tasks', 'asking', 'ended'])
        service.host({ command: { id, title: id, program: 'none', args: [] }, events });
      expect(await service.restIdle()).toBe(1);
      expect(rested).toStrictEqual(['idle true']);
      expect(service.all.length).toBe(5);
    });
  });

  await describe('memory — an agent and all it started', async () => {
    await it('counts what the kernel cannot drop, not the file cache', () => {
      const stat = 'anon 100\nfile 9000\nkernel 7\nshmem 20\nanon_thp 5\n';
      expect(cgroupMemory(stat, '30\n')).toStrictEqual({ resident: 120, swap: 30 });
    });

    await it('takes the scope it was given, never the group around it', () => {
      const own = '0::/user.slice/user@1000.service/app.slice/app-lotsman.slice/lotsman-agent-1.scope/sub\n';
      expect(cgroupOf(own, 'lotsman-agent-1.scope')).toBe(
        '/sys/fs/cgroup/user.slice/user@1000.service/app.slice/app-lotsman.slice/lotsman-agent-1.scope',
      );
      expect(cgroupOf('0::/user.slice/lotsman-listen.service\n', 'lotsman-agent-1.scope')).toBe(null);
    });

    await it('sums processes by their id, shared memory once', () => {
      const output = [
        '/proc/10/environ:LOTSMAN_AGENT_GROUP=aa-1',
        '/proc/11/environ:LOTSMAN_AGENT_GROUP=aa-1',
        '/proc/12/environ:LOTSMAN_AGENT_GROUP=bb-2',
        '/proc/10/status:VmSwap:\t       1 kB',
        '/proc/10/status:RssAnon:\t      10 kB',
        '/proc/10/status:RssShmem:\t       5 kB',
        '/proc/11/status:RssAnon:\t      20 kB',
        '/proc/11/status:RssShmem:\t       4 kB',
        '/proc/12/status:RssAnon:\t       7 kB',
        '/proc/99/status:RssAnon:\t 9999999 kB',
      ].join('\n');
      expect([...groupsFromProc(output)]).toStrictEqual([
        ['aa-1', { resident: 35 * 1024, swap: 1024 }],
        ['bb-2', { resident: 7 * 1024, swap: 0 }],
      ]);
    });

    if (process.platform !== 'linux') return;
    await it('without a scope: finds and ends a child that left the group, and nothing else', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-group-'));
      const script = join(dir, 'agent.sh');
      writeFileSync(script, 'setsid sleep 60 & echo $! > "$1"; wait\n');
      const bystander = spawn('sleep', ['60'], { stdio: 'ignore' });
      const spawned: Promise<void>[] = [];
      const opening = openAgent({
        command: { id: 'synthetic', title: 'synthetic', program: 'sh', args: [script, join(dir, 'pid')] },
        gate: { requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) } as never,
        onSpawn: () => void spawned.push(Promise.resolve()),
      }).then(
        () => null,
        (error: unknown) => error,
      );
      const group = liveAgentGroups().find((one) => one.name === 'synthetic')!;
      while (!existsSync(join(dir, 'pid')) || readFileSync(join(dir, 'pid'), 'utf8') === '')
        await new Promise((resolve) => setTimeout(resolve, 20));
      const child = Number(readFileSync(join(dir, 'pid'), 'utf8'));
      const memory = (await measureAgents([group])).get(group);
      expect(memory !== undefined && memory.resident > 0 && memory.resident < 50 * MIB).toBe(true);
      await group.stopForMemory(14 * GIB);
      let error: unknown = await opening;
      while (error instanceof Error && !(error instanceof AgentOutOfMemoryError)) error = error.cause;
      expect((error as AgentOutOfMemoryError | undefined)?.peakBytes).toBe(14 * GIB);
      const command = (pid: number): string => {
        try {
          return readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        } catch {
          return '';
        }
      };
      expect(command(child)).toBe('');
      expect(command(bystander.pid!)).toContain('sleep');
      expect(liveAgentGroups().includes(group)).toBe(false);
      bystander.kill();
    });
  });
};
