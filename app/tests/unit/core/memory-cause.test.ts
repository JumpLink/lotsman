import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  lookAtMemory,
  mainCause,
  memoryReadingFrom,
  parseMemorySnapshot,
  parseMemoryState,
  processesFrom,
  programName,
  programsOf,
  sharesFrom,
  snapshotOf,
  STAGE,
  withShares,
  worthSharing,
  type MemoryReading,
  type MemorySnapshot,
  type MemoryWatchState,
  type ProcessMemory,
  type Stage,
} from '@lotsman/core';

import {
  IncidentKeeper,
  INCIDENTS_KEPT,
  incidentStore,
  lookWithRoom,
  parseMemoryReport,
  reportForAgents,
  type MemoryIncident,
} from '../../../src/core/memory-cause.ts';
import { causeText, memoryNotice, reportText, stagedReport } from '../../../src/core/memory-notice.ts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

const MEMINFO = [
  'MemTotal:       65011712 kB',
  'MemAvailable:    2097152 kB',
  'Shmem:           1048576 kB',
  'SwapTotal:      16777216 kB',
  'SwapFree:        1048576 kB',
].join('\n');
const LIVE = '11111111-aaaa-4aaa-8aaa-111111111111';
const GONE = '22222222-bbbb-4bbb-8bbb-222222222222';

/** What the script prints for one invented process. */
const proc = (pid: number, comm: string, exe: string | null, argv: string[], mib: number, group?: string) =>
  [
    ...(group ? [`/proc/${pid}/environ:LOTSMAN_AGENT_GROUP=${group}`] : []),
    `/proc/${pid}/status:Name:\t${comm}`,
    `/proc/${pid}/status:RssAnon:\t   ${mib * 1024} kB`,
    `/proc/${pid}/status:RssShmem:\t   0 kB`,
    `/proc/${pid}/status:VmSwap:\t   0 kB`,
    ...(exe ? [`lrwxrwxrwx. 1 user user 0 Jan  1 09:00 /proc/${pid}/exe -> ${exe}`] : []),
    `/proc/${pid}/cmdline:${argv.join('\0')}\0`,
  ].join('\n');

const snapshot = (over: Partial<MemorySnapshot> = {}): MemorySnapshot => ({
  at: '2026-01-02T09:00:00.000Z',
  total: 62 * GIB,
  available: 2 * GIB,
  swapUsed: 15 * GIB,
  swapTotal: 16 * GIB,
  shared: GIB,
  outside: 40 * GIB,
  sessions: [],
  programs: [],
  otherPrograms: 0,
  ...over,
});
const program = (name: string, count: number, bytes: number) => ({
  name,
  count,
  bytes,
  fromAgents: 0,
  loose: 0,
});
const LAUNCHERS = snapshot({ programs: [program('example-launcher', 181, 21 * GIB)] });

export default async () => {
  await describe('memory cause — a safe name', async () => {
    const name = (argv: string, exe = '/usr/bin/node', comm = 'node') =>
      programName(comm, exe, argv.split(' '));

    await it('is the executable, or the script an interpreter runs', () => {
      expect(programName('example', '/opt/Example App/example', ['example'])).toBe('example');
      expect(name('node /srv/node_modules/.bin/example-tool run dist/a.mjs')).toBe('example-tool');
      expect(name('node --require ./hook.cjs /srv/tool.mjs --port 80')).toBe('tool.mjs');
      expect(name('gjs -m /srv/example-mcp.gjs.mjs', '/usr/bin/gjs-console', 'gjs')).toBe(
        'example-mcp.gjs.mjs',
      );
      expect(name('python3 /srv/job.py x', '/usr/bin/python3.14', 'python3')).toBe('job.py');
      expect(programName('example', '/usr/bin/example (deleted)', [])).toBe('example');
    });

    await it('is the package when the script is only called index.js', () => {
      expect(name('node /srv/node_modules/@example/server/dist/index.js')).toBe('example-server');
      expect(name('gjs -m /srv/node_modules/@example/cli/dist/cli.gjs.mjs', '/usr/bin/gjs', 'gjs')).toBe(
        'example-cli',
      );
      expect(name('node /srv/node_modules/@example/tool/index.js')).toBe('tool');
      expect(name('node /home/person/customer-name/index.js')).toBe('index.js');
    });

    await it('is the short name when the executable is a version or cannot be read', () => {
      expect(programName('example-agent', '/opt/example/versions/2.1.4', [])).toBe('example-agent');
      expect(programName('systemd-example', null, [])).toBe('systemd-example');
      expect(programName('Web Content', null, [])).toBe('Web');
    });

    await it('never holds an argument, code, a path or a value', () => {
      const secret = 'sk-SECRET';
      for (const argv of [
        `node -e ${secret}`,
        `node --eval=${secret} /srv/a.js`,
        `node ${secret}`,
        `node --token=${secret}`,
        `node /srv/user:${secret}@host`,
      ])
        expect(name(argv)).toBe('node');
      const code = `/srv/${secret}`;
      for (const [exe, option] of [
        ['bash', '-cl'],
        ['sh', '-ceu'],
        ['python3', '-Ic'],
        ['perl', '-0777pe'],
        ['node', '-pe'],
        ['gjs', '-c'],
      ] as const)
        expect(programName(exe, `/usr/bin/${exe}`, [exe, option, code])).toBe(exe);
      for (const script of ['cat /srv/a.sh', 'https://example.org/a.js', "x='/srv/a'"])
        expect(programName('node', '/usr/bin/node', ['node', script])).toBe('node');
      expect(name(`bash -lc ${secret}`, '/usr/bin/bash', 'bash')).toBe('bash');
      expect(name(`python3 -c ${secret}`, '/usr/bin/python3', 'python3')).toBe('python3');
      expect(programName('example', '/usr/bin/example', ['example', `--key=${secret}`])).toBe('example');
      const output = proc(7, 'node', '/usr/bin/node', ['node', '/home/person/private/tool.mjs', secret], 300);
      const kept = JSON.stringify(programsOf(processesFrom(output), new Set()));
      expect(kept).toContain('tool.mjs');
      expect(/SECRET|person|private/.test(kept)).toBe(false);
    });
  });

  await describe('memory cause — the snapshot', async () => {
    const launcher = (pid: number, group?: string) =>
      proc(pid, 'node', '/usr/bin/node', ['node', '/srv/.bin/example-launcher', 'run'], 100, group);

    await it('groups the copies of a program and tells who started them', () => {
      const output = [
        launcher(1, LIVE),
        launcher(2, GONE),
        launcher(3, GONE),
        launcher(4),
        proc(5, 'browser', '/usr/bin/browser', ['browser'], 250),
        '/proc/6/status:Name:\tkworker/0:1',
      ].join('\n');
      const processes = processesFrom(output);
      expect(processes.length).toBe(5);
      expect(programsOf(processes, new Set([LIVE]))).toStrictEqual([
        { name: 'example-launcher', count: 4, bytes: 400 * MIB, fromAgents: 3, loose: 2 },
        { name: 'browser', count: 1, bytes: 250 * MIB, fromAgents: 0, loose: 0 },
      ]);
      // A process that runs no agents cannot tell which are left over.
      expect(programsOf(processes, null)[0]!.loose).toBe(null);
    });

    await it('asks for the proportional size of large programs only, and keeps what it did not reach', () => {
      const processes: ProcessMemory[] = [
        ...Array.from({ length: 400 }, (_one, at) => ({
          pid: `${at + 10}`,
          name: 'many',
          bytes: 10 * MIB,
          group: null,
        })),
        { pid: '1', name: 'small', bytes: 50 * MIB, group: null },
      ];
      const asked = worthSharing(processes);
      expect(asked.length).toBe(200);
      expect(asked.includes('1')).toBe(false);
      const shares = sharesFrom(
        [
          '/proc/10/smaps_rollup:Pss_Anon:            1024 kB',
          '/proc/10/smaps_rollup:Pss_Shmem:            512 kB',
          '/proc/10/smaps_rollup:SwapPss:              512 kB',
          '/proc/11/smaps_rollup:Pss_An',
        ].join('\n'),
      );
      const after = withShares(processes, shares);
      expect(after[0]!.bytes).toBe(2 * MIB);
      expect(after[1]!.bytes).toBe(10 * MIB);
    });

    await it('names the largest thing, and nothing when nothing stands out', () => {
      expect(mainCause(LAUNCHERS)).toStrictEqual({
        kind: 'program',
        name: 'example-launcher',
        count: 181,
        bytes: 21 * GIB,
      });
      const session = { session: 'ses_1', agent: 'example', bytes: 14 * GIB, idle: false };
      expect(
        mainCause(snapshot({ sessions: [session], programs: [program('example', 1, 14 * GIB)] })),
      ).toStrictEqual({ kind: 'session', session: 'ses_1', bytes: 14 * GIB });
      expect(mainCause(snapshot({ shared: 20 * GIB }))?.kind).toBe('shared');
      expect(mainCause(snapshot({ programs: [program('example', 3, 2 * GIB)] }))).toBe(null);
    });

    await it('comes back from a file with nothing but what belongs in it', () => {
      const made = snapshotOf({
        at: LAUNCHERS.at,
        reading: memoryReadingFrom(MEMINFO, '')!,
        meminfo: MEMINFO,
        sessions: [
          { session: 'ses_1', agent: 'example', idle: true, memory: { resident: GIB, swap: GIB } },
          { session: null, agent: 'example', idle: false, memory: { resident: 3 * GIB, swap: 0 } },
        ],
        programs: Array.from({ length: 14 }, (_one, at) => program(`p${at}`, 1, MIB)),
      });
      expect(made.sessions.map(({ bytes }) => bytes / GIB)).toStrictEqual([3, 2]);
      expect(made.swapUsed).toBe(15 * GIB);
      expect(made.shared).toBe(GIB);
      // 62 GB, 2 of them free, 4 of them in the sessions.
      expect(made.outside).toBe(56 * GIB);
      expect(made.otherPrograms).toBe(2 * MIB);
      expect(parseMemorySnapshot(JSON.parse(JSON.stringify(made)))).toStrictEqual(made);
      expect(parseMemorySnapshot({ at: 'x' })).toBe(null);
      const edited = { ...made, programs: [{ name: 'node --key=1', count: 1, bytes: 1 }] };
      expect(parseMemorySnapshot(edited)!.programs[0]!.name).toBe('?');
    });

    await it('reads this device', async () => {
      const real = await lookAtMemory({ sessions: () => [], shares: () => false });
      expect(real!.total > 0).toBe(true);
      expect(real!.programs.length > 0).toBe(true);
      expect(real!.programs.every(({ name }) => /^[^\s/=:@]+$/.test(name))).toBe(true);
    });

    await it('looks less closely the shorter memory is, and not at all in an emergency', async () => {
      const shares: boolean[] = [];
      const at = (gib: number) =>
        lookWithRoom(
          (): MemoryReading => ({ total: 62 * GIB, available: gib * GIB, some: 0, full: 0 }),
          undefined,
          async (options) => (shares.push(options.shares()), LAUNCHERS),
        );
      expect(await at(5)).toBe(LAUNCHERS);
      expect(await at(3)).toBe(LAUNCHERS);
      expect(await at(0.5)).toBe(null);
      expect(shares).toStrictEqual([true, false]);
    });
  });

  await describe('memory cause — the last times', async () => {
    const state = (stage: Stage, idleEnded = 0): MemoryWatchState => ({
      stage,
      idleEnded,
      elsewhere: false,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

    await it('takes one snapshot per time, and keeps it after memory is back', async () => {
      const dir = join(mkdtempSync(join(tmpdir(), 'lotsman-incidents-')), 'state');
      const store = incidentStore(dir);
      let looks = 0;
      let told = 0;
      let now = Date.parse('2026-01-02T09:00:00Z');
      const keeper = new IncidentKeeper({
        store,
        look: async () => ((looks += 1), LAUNCHERS),
        log: () => undefined,
        onCause: () => (told += 1),
        now: () => now,
      });
      keeper.follow(state(STAGE.fine));
      expect(store.read()).toStrictEqual([]);
      keeper.follow(state(STAGE.tight));
      expect(keeper.cause).toBe(null);
      await settle();
      expect(keeper.cause?.kind).toBe('program');
      now += 60_000;
      keeper.follow(state(STAGE.veryTight, 12));
      now += 60_000;
      keeper.follow(state(STAGE.fine));
      await settle();
      expect([looks, told]).toStrictEqual([1, 1]);
      expect(keeper.cause).toBe(null);
      expect(store.read()).toStrictEqual([
        {
          at: '2026-01-02T09:00:00.000Z',
          until: '2026-01-02T09:02:00.000Z',
          stage: STAGE.veryTight,
          idleEnded: 12,
          snapshot: LAUNCHERS,
        },
      ]);
      const file = join(dir, 'memory-incidents.json');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(readFileSync(file, 'utf8').includes('/')).toBe(false);
    });

    await it('looks again when there was no room, also after it is over, and keeps ten', async () => {
      let kept: readonly MemoryIncident[] = [];
      let room = false;
      let now = 0;
      const keeper = new IncidentKeeper({
        store: { read: () => kept, write: (next) => (kept = next.slice(0, INCIDENTS_KEPT)) },
        look: async () => (room ? LAUNCHERS : null),
        log: () => undefined,
        now: () => (now += 1000),
      });
      keeper.follow(state(STAGE.emergency));
      await settle();
      expect(kept[0]!.snapshot).toBe(null);
      room = true;
      keeper.follow(state(STAGE.fine));
      await settle();
      expect(kept[0]!.snapshot).toBe(LAUNCHERS);
      expect(kept[0]!.until === null).toBe(false);
      for (let at = 0; at < 12; at += 1) {
        keeper.follow(state(STAGE.tight));
        await settle();
        keeper.follow(state(STAGE.fine));
      }
      expect(kept.length).toBe(INCIDENTS_KEPT);
    });

    await it('goes on when the file cannot be written', async () => {
      const said: string[] = [];
      const keeper = new IncidentKeeper({
        store: {
          read: () => [],
          write: () => {
            throw new Error('disk full');
          },
        },
        look: async () => LAUNCHERS,
        log: (line) => void said.push(line),
      });
      keeper.follow(state(STAGE.tight));
      await settle();
      expect(keeper.cause?.kind).toBe('program');
      expect(said[0]).toContain('disk full');
    });
  });

  await describe('memory cause — the words', async () => {
    await it('says the cause in one sentence', () => {
      expect(causeText({ kind: 'program', name: 'example', count: 181, bytes: 21 * GIB })).toBe(
        '181 copies of example use 21 GB.',
      );
      expect(causeText({ kind: 'program', name: 'example', count: 1, bytes: 21 * GIB })).toBe(
        'example uses 21 GB.',
      );
      const session = { kind: 'session', session: 'ses_1', bytes: 14 * GIB } as const;
      expect(causeText(session)).toBe('One session uses 14 GB.');
      expect(causeText(session, () => 'A title that is much longer than it can be')).toBe(
        'The session “A title that is much longer t…” uses 14 GB.',
      );
    });

    await it('puts it into the banner, and over the link', () => {
      const cause = { kind: 'program', name: 'example', count: 181, bytes: 21 * GIB } as const;
      const parsed = parseMemoryState({ stage: 2, idleEnded: 12, elsewhere: false, cause });
      expect(memoryNotice(parsed)).toBe(
        'Memory is low. 181 copies of example use 21 GB. 12 idle agents were ended.',
      );
      expect(parseMemoryState({ stage: 2, cause: { kind: 'other', bytes: 1 } }).cause).toBe(undefined);
    });

    await it('tells an agent the same, and says so when it was not measured', () => {
      const report = parseMemoryReport(JSON.parse(JSON.stringify(stagedReport('cause', ['ses_1']))));
      const text = reportText(report);
      expect(text).toContain('program example-launcher: 181 process(es), 21 GB, 181 started by agents, 169');
      expect(text).toContain('a session of agent example-agent: 5 GB');
      const shown = JSON.stringify(reportForAgents(report));
      expect(/ses_1|"idle":true/.test(shown + text)).toBe(false);
      expect(text).toContain('Memory ran low at 2026-01-01T17:30:00.000Z');
      expect(reportText(parseMemoryReport(undefined))).toContain('not measured');
      expect(stagedReport('0', [])).toBe(null);
    });
  });
};
