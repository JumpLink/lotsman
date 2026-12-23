/**
 * Agent updates "by itself" (ADR 0054, part 2): which version is due, the lock and the use of agents that all
 * Lotsmans share, and the loop that updates, checks and goes back. Versions, releases and updaters are
 * synthetic and every file lies in a throwaway directory.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { DENY_EVERYTHING } from '@lotsman/acp';
import {
  agedRelease,
  aloneRecord,
  checkIsDue,
  comesByItself,
  duePlan,
  gatherPrograms,
  hasOwnAgeRule,
  KNOWN_PROGRAMS,
  MIN_RELEASE_AGE_MS,
  offeredUpdates,
  onlyByButton,
  openAgent,
  programRowView,
  programUpdater,
  releasesFor,
  releasesOf,
  setAgentStartGate,
  unattendedPlan,
  untoldUpdates,
  UPDATE_INTERVAL_MS,
  wayBack,
  type AgentUpdateMode,
  type CommandRunner,
  type KnownProgram,
  type ProgramInstall,
  type ProgramState,
  type ProgramUpdater,
  type Release,
  type UpdateRecord,
  type VersionSource,
} from '@lotsman/core';

import { AutoUpdates } from '../../../src/core/auto-updates.ts';
import { batteryLow } from '../../../src/core/power.ts';
import {
  agentUpdatesSetting,
  DEFAULT_SETTINGS,
  parseSettings,
  withAgentUpdates,
} from '../../../src/core/settings.ts';
import {
  agentInUse,
  AgentUse,
  readTries,
  REST_MS,
  thisProcess,
  UpdateLock,
  writeTry,
  type ProcessView,
} from '../../../src/core/update-lock.ts';
import { markTold, readUpdateRecords, saveUpdateRecord } from '../../../src/core/update-records.ts';

const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 0, 10, 12);
const known = (key: string): KnownProgram => KNOWN_PROGRAMS.find((entry) => entry.key === key)!;
const install = (owner: ProgramInstall['owner'], prefix: string | null = null): ProgramInstall => ({
  owner,
  prefix,
  manager: null,
});
const aged = (version: string, hours: number): Release => ({ version, at: NOW - hours * HOUR });

const program = (key: string, more: Partial<ProgramState> = {}): ProgramState => ({
  known: known(key),
  path: `/synthetic/bin/${known(key).program}`,
  version: '1.0.0',
  install: key === 'opencode' ? install('own') : install('npm', '/synthetic'),
  latest: '1.1.0',
  carries: null,
  updatesItself: key === 'claude',
  plan: null,
  packageName: known(key).packages[0] ?? null,
  releases: [aged('1.1.0', 30)],
  ...more,
});

async function inDirectory(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-auto-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A Lotsman of a made-up computer on which only the processes in `alive` run. */
const lotsman = (pid: number, alive: Map<number, string>, world = 'boot one'): ProcessView => ({
  me: { pid, world, start: alive.get(pid) ?? '' },
  startOf: (other) => alive.get(other) ?? null,
});

export default async () => {
  await describe('updates by themselves — which version', async () => {
    await it('takes the newest release that is a day old, not the newest one', async () => {
      const releases = [aged('1.1.0', 80), aged('1.2.0', 25), aged('1.3.0', 23)];
      expect(agedRelease(releases, '1.3.0', NOW)?.version).toBe('1.2.0');
      expect(agedRelease([aged('1.3.0', 23)], '1.3.0', NOW)).toBeNull();
      expect(agedRelease([{ version: '1.3.0', at: NOW - MIN_RELEASE_AGE_MS }], '1.3.0', NOW)?.version).toBe(
        '1.3.0',
      );
    });

    await it('leaves out a release that is newer than what the source offers now: it was withdrawn', async () => {
      expect(agedRelease([aged('1.1.0', 90), aged('1.2.0', 50)], '1.1.0', NOW)?.version).toBe('1.1.0');
    });

    await it('installs exactly that version, and knows the way back', async () => {
      const due = duePlan(program('opencode', { latest: '1.2.0' }), null, NOW)!;
      expect([due.from, due.to]).toStrictEqual(['1.0.0', '1.1.0']);
      expect(due.command.argv).toStrictEqual(['/synthetic/bin/opencode', 'upgrade', '1.1.0']);
      expect(due.back!.argv).toStrictEqual(['/synthetic/bin/opencode', 'upgrade', '1.0.0']);
      // Pi's own updater goes to the newest version, so npm is asked for the exact one.
      expect(duePlan(program('pi'), null, NOW)!.command.argv.at(-1)).toBe(`${known('pi').packages[0]}@1.1.0`);
    });

    await it('nothing younger than a day comes along with it, and no script it does not need', async () => {
      const argv = (key: string, owner: ProgramInstall['owner']) =>
        duePlan(program(key, { install: install(owner, '/synthetic') }), null, NOW)?.command.argv.slice(
          1,
          -1,
        );
      const before = `--before=${new Date(NOW - MIN_RELEASE_AGE_MS).toISOString()}`;
      const npm = ['install', '--global', '--prefix', '/synthetic'];
      expect(argv('pi:adapter', 'npm')).toStrictEqual([...npm, before, '--ignore-scripts']);
      expect(argv('pi', 'npm')).toStrictEqual([...npm, before, '--ignore-scripts']);
      expect(argv('opencode', 'npm')).toStrictEqual([...npm, '--allow-scripts=@opencode/cli', before]);
      // Volta knows no such limit and an older pnpm ignores it, so those stay with the button.
      expect([argv('pi:adapter', 'pnpm'), argv('pi:adapter', 'volta')]).toStrictEqual([undefined, undefined]);
      // The same limits on the way back.
      const { back } = duePlan(program('pi:adapter'), null, NOW)!;
      expect(back!.argv.slice(-3)).toStrictEqual([before, '--ignore-scripts', 'pi-acp@1.0.0']);
    });

    await it('without an age, a newer version or both versions there is nothing to do', async () => {
      expect(duePlan(program('opencode', { releases: [] }), null, NOW)).toBeNull();
      expect(duePlan(program('opencode', { version: '1.1.0' }), null, NOW)).toBeNull();
      expect(duePlan(program('opencode', { version: '1.2.0' }), null, NOW)).toBeNull();
      expect(duePlan(program('opencode', { version: null }), null, NOW)).toBeNull();
      expect(duePlan(program('opencode', { latest: null }), null, NOW)).toBeNull();
    });

    await it('tries a version once, whatever became of it, and changes a program once a day', async () => {
      const state = program('opencode', { releases: [aged('1.1.0', 60)] });
      const longAgo = NOW - 40 * 24 * HOUR;
      // It did not work, or the person went back: the installed version is the old one again.
      expect(duePlan(state, { version: '1.1.0', at: longAgo }, NOW)).toBeNull();
      expect(duePlan(state, { version: '1.0.5', at: longAgo }, NOW)?.to).toBe('1.1.0');
      expect(duePlan(state, { version: '1.0.5', at: NOW - UPDATE_INTERVAL_MS + 1 }, NOW)).toBeNull();
      expect(duePlan(state, { version: '1.0.5', at: NOW - UPDATE_INTERVAL_MS }, NOW)?.to).toBe('1.1.0');
      // A clock that was set back does not hold it up for good.
      expect(duePlan(state, { version: '1.0.5', at: NOW + 90 * HOUR }, NOW)?.to).toBe('1.1.0');
    });

    await it('only reports what updates itself, what others install, and what has no way back', async () => {
      expect(unattendedPlan(program('claude', { install: install('own') }), '1.1.0')).toBeNull();
      expect(unattendedPlan(program('claude'), '1.1.0')).toBeNull();
      for (const owner of ['system', 'other', 'bundled'] as const)
        for (const key of ['opencode', 'pi', 'pi:adapter', 'claude:adapter'])
          expect(duePlan(program(key, { install: install(owner) }), null, NOW)).toBeNull();
      const pi = program('pi', { install: install('own'), packageName: null });
      expect(duePlan(pi, null, NOW)).toBeNull();
    });

    await it("an age rule in the person's npm settings is not replaced by Lotsman's", async () => {
      await inDirectory(async (dir) => {
        const userconfig = join(dir, 'user');
        const env = { npm_config_userconfig: userconfig };
        writeFileSync(userconfig, 'registry=https://registry.example/\n# min-release-age=7\n');
        expect(hasOwnAgeRule(dir, env)).toBe(false);
        writeFileSync(userconfig, 'min-release-age = 7\n');
        expect(hasOwnAgeRule(null, env)).toBe(true);
        writeFileSync(userconfig, '');
        mkdirSync(join(dir, 'etc'));
        writeFileSync(join(dir, 'etc/npmrc'), 'before=2026-01-01\n');
        expect([hasOwnAgeRule(null, env), hasOwnAgeRule(dir, env)]).toStrictEqual([false, true]);
        expect(hasOwnAgeRule(null, { ...env, 'NPM_CONFIG_MIN-RELEASE-AGE': '7' })).toBe(true);
        const globalconfig = join(dir, 'etc/npmrc');
        expect(hasOwnAgeRule(null, { ...env, NPM_CONFIG_GLOBALCONFIG: globalconfig })).toBe(true);
        expect(hasOwnAgeRule(null, { NPM_CONFIG_USERCONFIG: globalconfig })).toBe(true);
      });
      const state = program('pi', { ownAgeRule: true });
      expect(duePlan(state, null, NOW)).toBeNull();
      expect(wayBack(state, '1.0.0', '1.1.0', NOW)).toBeNull();
      const plan = { from: '1.0.0', to: '1.1.0', command: { argv: ['x'], display: 'x' }, back: null };
      expect(onlyByButton({ ...state, plan })).toBe(
        'Only with the button: your npm settings have an age rule of their own',
      );
    });

    await it('says what still needs the button', async () => {
      const plan = { from: '1.0.0', to: '1.1.0', command: { argv: ['x'], display: 'x' }, back: null };
      const pi = program('pi', { install: install('own'), packageName: null, plan });
      expect(onlyByButton(pi)).toBe('Only with the button: its installer cannot do it safely alone');
      expect(programRowView(pi, null, 'auto').subtitle.includes('Only with the button')).toBe(true);
      expect(programRowView(pi, null, 'tell').subtitle.includes('Only with the button')).toBe(false);
      expect(onlyByButton(program('opencode', { plan }))).toBeNull();

      expect(comesByItself(program('opencode'), null)).toBe(true);
      expect(comesByItself(pi, null)).toBe(false);
      expect(comesByItself(program('opencode'), { version: '1.1.0', at: 0 })).toBe(false);
    });
  });

  await describe('updates by themselves — how old a release is', async () => {
    await it('reads a package list without prereleases and withdrawn versions, newest last', async () => {
      const time = {
        created: '2025-01-01T00:00:00Z',
        '1.10.0': '2026-01-03T00:00:00Z',
        '1.9.0': '2026-01-02T00:00:00Z',
        '1.11.0-beta.1': '2026-01-04T00:00:00Z',
        '1.12.0': '2026-01-05T00:00:00Z',
      };
      const versions = {
        '1.10.0': {},
        '1.9.0': {},
        '1.11.0-beta.1': {},
        '1.12.0': { deprecated: 'broken' },
        '1.13.0': {},
      };
      expect(releasesOf({ versions, time }).map(({ version }) => version)).toStrictEqual(['1.9.0', '1.10.0']);
    });

    await it('asks once per release and believes the list: what it no longer holds was withdrawn', async () => {
      await inDirectory(async (dir) => {
        const cacheFile = join(dir, 'latest.json');
        writeFileSync(cacheFile, JSON.stringify({ checkedAt: NOW, versions: { x: '1.0.0' } }));
        let answer: Release[] | null = [aged('1.1.0', 20)];
        let asked = 0;
        const look = async (latest: string, { now = NOW, force = false } = {}) => {
          const releases = async () => {
            asked++;
            if (answer === null) throw new Error('offline');
            return answer;
          };
          const found = await releasesFor([{ source: { kind: 'opencode' }, latest }], {
            cacheFile,
            now,
            force,
            releases,
          });
          return [...found.values()].map((list) => list.map(({ version }) => version).join());
        };
        expect(await look('1.1.0')).toStrictEqual(['1.1.0']);
        expect(await look('1.1.0', { now: NOW + 90 * HOUR })).toStrictEqual(['1.1.0']);
        expect(asked).toBe(1);

        // A registry that does not list the newest version yet is asked again a day later, not every hour.
        await look('1.2.0', { now: NOW + HOUR });
        expect(asked).toBe(1);
        answer = [aged('1.2.0', 0)];
        expect(await look('1.2.0', { now: NOW + 25 * HOUR })).toStrictEqual(['1.2.0']);

        // Right before something is installed only a fresh answer counts.
        answer = null;
        expect(await look('1.2.0', { force: true })).toStrictEqual([]);
        answer = [];
        expect(await look('1.2.0', { force: true })).toStrictEqual(['']);
      });
    });

    await it('a source that fails or gives no time leaves no age, and so no update', async () => {
      await inDirectory(async (dir) => {
        const lookup = {
          cacheFile: join(dir, 'latest.json'),
          releases: async () => Promise.reject(new Error('offline')),
        };
        const found = await releasesFor([{ source: { kind: 'opencode' }, latest: '1.1.0' }], lookup);
        expect(found.size).toBe(0);
        expect(checkIsDue(lookup.cacheFile, NOW)).toBe(true);
      });
    });

    await it('is asked only for what could be updated by itself', async () => {
      await inDirectory(async (dir) => {
        const asked: string[] = [];
        const paths: Record<string, string> = {
          claude: join(dir, '.local/bin/claude'),
          opencode: join(dir, '.opencode/bin/opencode'),
        };
        for (const path of Object.values(paths)) {
          mkdirSync(join(path, '..'), { recursive: true });
          writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 });
        }
        const states = await gatherPrograms({
          cacheFile: join(dir, 'latest.json'),
          home: dir,
          which: async (name: string) => paths[name] ?? null,
          printed: async () => '1.0.0',
          ask: async () => '1.1.0',
          releases: async (source: VersionSource) => {
            asked.push(source.kind);
            return [aged('1.1.0', 30)];
          },
          ages: true,
        });
        expect(asked).toStrictEqual(['opencode']);
        expect(states.find(({ known: { key } }) => key === 'opencode')?.releases?.length).toBe(1);
      });
    });
  });

  await describe('updates by themselves — one lock for every Lotsman', async () => {
    await it('one holder at a time, and only its own holder gives it back', async () => {
      await inDirectory(async (dir) => {
        const alive = new Map([
          [1, 'a'],
          [2, 'b'],
        ]);
        const window = new UpdateLock({ dir, process: lotsman(1, alive) });
        const listen = new UpdateLock({ dir, process: lotsman(2, alive), stepMs: 5 });
        const release = window.take('opencode')!;
        expect(listen.holder()?.agentId).toBe('opencode');
        expect(listen.take('pi')).toBeNull();
        // The window died, and `listen` took over; a late release of the window takes nothing away.
        alive.delete(1);
        expect(listen.holder()).toBeNull();
        const second = listen.take('pi')!;
        release();
        expect(listen.holder()?.agentId).toBe('pi');
        second();
        expect(listen.holder()).toBeNull();
        expect(readdirSync(dir)).toStrictEqual([]);
      });
    });

    await it('a process number that is used again is not the old holder', async () => {
      await inDirectory(async (dir) => {
        const alive = new Map([
          [1, 'started early'],
          [2, 'b'],
        ]);
        new UpdateLock({ dir, process: lotsman(1, alive) }).take('pi');
        alive.set(1, 'started later');
        expect(new UpdateLock({ dir, process: lotsman(2, alive) }).holder()).toBeNull();
      });
    });

    await it('a holder in a sandbox of its own is believed until it has been silent for long', async () => {
      await inDirectory(async (dir) => {
        let now = NOW;
        const inside = new UpdateLock({
          dir,
          process: lotsman(1, new Map([[1, 'a']]), 'a sandbox'),
          now: () => now,
        });
        const outside = new UpdateLock({ dir, process: lotsman(1, new Map([[1, 'z']])), now: () => now });
        inside.take('pi');
        now += 9 * 60_000;
        expect(outside.take('opencode')).toBeNull();
        now += 2 * 60_000;
        expect(outside.take('opencode') === null).toBe(false);
      });
    });

    await it('a file that does not read does not lock for good', async () => {
      await inDirectory(async (dir) => {
        writeFileSync(join(dir, 'update.lock'), '{"pid":');
        const release = new UpdateLock({ dir }).take('pi');
        expect(release === null).toBe(false);
        release!();
      });
    });

    await it('waits for its turn, and a cancel ends the wait', async () => {
      await inDirectory(async (dir) => {
        const lock = new UpdateLock({ dir, stepMs: 5 });
        const release = lock.take('pi')!;
        const stop = new AbortController();
        const given = lock.wait('opencode', stop.signal);
        stop.abort();
        expect(await given).toBeNull();
        const next = lock.wait('opencode', new AbortController().signal);
        release();
        (await next)!();
        expect(lock.holder()).toBeNull();
      });
    });

    await it('sees a real other process, and that it has ended', async () => {
      if (!existsSync('/proc/self/stat')) return;
      await inDirectory(async (dir) => {
        const view = thisProcess();
        const child = spawn('sleep', ['30'], { stdio: 'ignore' });
        const ended = new Promise((resolve) => child.on('exit', resolve));
        while (!view.startOf(child.pid!)) await new Promise((resolve) => setTimeout(resolve, 10));
        const other: ProcessView = {
          ...view,
          me: { ...view.me, pid: child.pid!, start: view.startOf(child.pid!)! },
        };
        new UpdateLock({ dir, process: other }).take('pi');
        const mine = new UpdateLock({ dir });
        expect(mine.holder()?.pid).toBe(child.pid!);
        child.kill('SIGKILL');
        await ended;
        expect(mine.holder()).toBeNull();
      });
    });

    await it('an agent starts at once, unless its own program is being replaced', async () => {
      await inDirectory(async (dir) => {
        const lock = new UpdateLock({ dir, stepMs: 5 });
        expect(lock.startGate('pi')).toBeNull();
        const release = lock.take('pi')!;
        expect(lock.startGate('opencode')).toBeNull();
        let open = false;
        const gate = lock.startGate('pi')!.then(() => (open = true));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(open).toBe(false);
        release();
        await gate;
      });
    });

    await it('the start of an agent goes through that gate, the look after an update does not', async () => {
      const waited: string[] = [];
      setAgentStartGate((id) => {
        waited.push(id);
        return Promise.reject(new Error('the gate was asked'));
      });
      try {
        const command = { id: 'pi', title: 'Pi', program: '/synthetic/nothing-here', args: [] };
        const start = (whileUpdating: boolean) =>
          openAgent({ command, gate: DENY_EVERYTHING, whileUpdating }).then(
            () => 'started',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          );
        expect(await start(false)).toBe('the gate was asked');
        expect((await start(true)) === 'the gate was asked').toBe(false);
        expect(waited).toStrictEqual(['pi']);
      } finally {
        setAgentStartGate(null);
      }
    });
  });

  await describe('updates by themselves — which agents work', async () => {
    await it('an agent that works in any Lotsman is in use, and for a while after', async () => {
      await inDirectory(async (dir) => {
        let now = NOW;
        const alive = new Map([
          [1, 'a'],
          [2, 'b'],
        ]);
        const window = new AgentUse({ dir, now: () => now, process: lotsman(1, alive) });
        const seen = (id: string) => agentInUse(id, { dir, now: () => now, process: lotsman(2, alive) });
        window.say([]);
        expect(readdirSync(dir)).toStrictEqual([]);
        window.say(['pi']);
        expect([seen('pi'), seen('opencode')]).toStrictEqual([true, false]);
        now += 60 * 60_000;
        window.say(['pi']);
        window.say([]);
        now += REST_MS - 1;
        expect(seen('pi')).toBe(true);
        now += 1;
        expect(seen('pi')).toBe(false);
        window.close();
        expect(readdirSync(dir)).toStrictEqual([]);
      });
    });

    await it('a Lotsman that is gone uses nothing, and its file is cleared by the next one', async () => {
      await inDirectory(async (dir) => {
        const alive = new Map([
          [1, 'a'],
          [2, 'b'],
        ]);
        new AgentUse({ dir, process: lotsman(1, alive) }).say(['pi']);
        alive.delete(1);
        new AgentUse({ dir, process: lotsman(2, alive) }).say(['opencode']);
        expect(readdirSync(dir).length).toBe(1);
        expect(agentInUse('pi', { dir, process: lotsman(2, alive) })).toBe(false);
      });
    });
  });

  /** A computer with programs, an updater that works on it, and one Lotsman running the loop. */
  function computer(dir: string, more: { mode?: AgentUpdateMode; broken?: string; exit?: number } = {}) {
    const world = {
      now: NOW,
      mode: more.mode ?? ('auto' as AgentUpdateMode),
      hold: null as string | null,
      busy: new Set<string>(),
      versions: { opencode: '1.0.0', 'pi:adapter': '1.0.0' } as Record<string, string>,
      latest: '1.1.0',
      releases: [aged('1.1.0', 30)] as Release[],
      ran: [] as string[],
      forced: 0,
      gathered: 0,
      onForce: () => {},
    };
    const states = () =>
      ['opencode', 'pi:adapter'].map((key) =>
        program(key, { version: world.versions[key]!, latest: world.latest, releases: world.releases }),
      );
    const runner: CommandRunner = {
      run: async (argv) => {
        const word = argv.at(-1)!;
        const version = word.slice(word.lastIndexOf('@') + 1);
        const key = argv[0] === 'npm' ? 'pi:adapter' : 'opencode';
        world.ran.push(`${key} ${version}`);
        if (more.exit) return more.exit;
        world.versions[key] = version;
        return 0;
      },
    };
    const lotsmanWith = (process?: ProcessView) => {
      const lock = new UpdateLock({ dir, stepMs: 5, ...(process ? { process } : {}) });
      const told: Record<string, UpdateRecord> = {};
      const lines: string[] = [];
      const updater: ProgramUpdater = programUpdater({
        cwd: '/nowhere',
        runner,
        version: async ({ key }) => world.versions[key] ?? null,
        check: async ({ key }) => {
          if (world.versions[key] === more.broken) throw new Error('no answer');
        },
        lock: (id, signal) => lock.wait(id, signal),
        began: ({ known: { key } }, { from, to: version }) => {
          const at = world.now;
          writeTry(dir, key, { version, at, from });
          return () => writeTry(dir, key, { version, at });
        },
      });
      const loop = new AutoUpdates({
        mode: () => world.mode,
        gather: async (force) => {
          world.gathered++;
          if (force) {
            world.forced++;
            world.onForce();
          }
          return states();
        },
        updater,
        lock,
        dir,
        hold: () => world.hold,
        inUse: (id) => world.busy.has(id),
        done: ({ known: { key } }, record) => void (told[key] = record),
        log: (line) => void lines.push(line),
        now: () => world.now,
      });
      return { loop, told, lines, lock };
    };
    return { world, lotsmanWith };
  }

  await describe('updates by themselves — the loop', async () => {
    await it('"off" and "tell me" change nothing and ask nobody', async () => {
      for (const mode of ['off', 'tell'] as const)
        await inDirectory(async (dir) => {
          const { world, lotsmanWith } = computer(dir, { mode });
          await lotsmanWith().loop.tick();
          expect([world.ran.length, world.gathered]).toStrictEqual([0, 0]);
        });
    });

    await it('updates one program after the other, notes it and says so', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const { loop, told, lock } = lotsmanWith();
        await loop.tick();
        expect(world.ran).toStrictEqual(['opencode 1.1.0', 'pi:adapter 1.1.0']);
        expect(told['opencode']).toStrictEqual({
          at: new Date(NOW).toISOString(),
          outcome: 'updated',
          from: '1.0.0',
          to: '1.1.0',
          byItself: true,
          untold: true,
          tried: '1.1.0',
        });
        expect(untoldUpdates(told)?.trouble).toBe(false);
        expect(readTries(dir)['opencode']).toStrictEqual({ version: '1.1.0', at: NOW });
        expect(lock.holder()).toBeNull();
      });
    });

    await it('a version that does not answer goes back, is told, and is not tried again', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir, { broken: '1.1.0' });
        const { loop, told } = lotsmanWith();
        await loop.tick();
        expect(world.versions).toStrictEqual({ opencode: '1.0.0', 'pi:adapter': '1.0.0' });
        const record = told['opencode']!;
        expect([record.outcome, record.to, record.tried]).toStrictEqual(['reverted', '1.0.0', '1.1.0']);
        expect(untoldUpdates({ opencode: record })?.text).toBe(
          'OpenCode 1.1.0 did not work. Lotsman went back to 1.0.0.',
        );
        const before = world.ran.length;
        world.now += 72 * HOUR;
        await loop.tick();
        // Nor does another Lotsman try it.
        await lotsmanWith().loop.tick();
        expect(world.ran.length).toBe(before);
        // A later release is a new try.
        world.latest = '1.2.0';
        world.releases = [aged('1.1.0', 30), aged('1.2.0', 0)];
        world.now += 2 * HOUR;
        await loop.tick();
        expect(world.versions['opencode']).toBe('1.2.0');
      });
    });

    await it('an agent that does not work already is not touched, and not blamed on an update', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir, { broken: '1.0.0' });
        const { loop, told, lines } = lotsmanWith();
        await loop.tick();
        expect([world.ran, Object.keys(told), Object.keys(readTries(dir))]).toStrictEqual([[], [], []]);
        expect(lines[0]).toBe('OpenCode 1.0.0 does not work already, so it is not updated to 1.1.0');
        world.now += 2 * HOUR;
        await loop.tick();
        expect(lines.length).toBe(2);
        world.now += 24 * HOUR;
        await loop.tick();
        expect(lines.length).toBe(4);
      });
    });

    await it('a failing installer is told once and not run in a loop', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir, { exit: 1 });
        const { loop, told } = lotsmanWith();
        await loop.tick();
        world.now += 48 * HOUR;
        await loop.tick();
        expect(world.ran.length).toBe(2);
        expect(untoldUpdates({ opencode: told['opencode']! })?.text).toBe(
          'OpenCode could not be updated to 1.1.0. Version 1.0.0 is still installed.',
        );
      });
    });

    await it('waits while an agent works, and updates only the one that rests', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const { loop } = lotsmanWith();
        world.busy.add('opencode');
        await loop.tick();
        expect(world.ran).toStrictEqual(['pi:adapter 1.1.0']);
        await loop.tick();
        expect(world.gathered).toBe(2);
        world.busy.clear();
        await loop.tick();
        expect(world.ran.at(-1)).toBe('opencode 1.1.0');
      });
    });

    await it('an agent that began to work while the lock was waited for is left alone', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const { loop, lock } = lotsmanWith();
        let release: (() => void) | null = null;
        world.onForce = () => {
          release = lock.take('claude');
        };
        const tick = loop.tick();
        while (release === null) await new Promise((resolve) => setTimeout(resolve, 2));
        await new Promise((resolve) => setTimeout(resolve, 20));
        world.busy = new Set(['opencode', 'pi']);
        (release as () => void)();
        await tick;
        expect(world.ran).toStrictEqual([]);
        expect(readTries(dir)).toStrictEqual({});
      });
    });

    await it('waits for memory, battery or connection, and says so once', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const { loop, lines } = lotsmanWith();
        world.hold = 'the battery is low';
        await loop.tick();
        await loop.tick();
        expect(lines).toStrictEqual(['waits: the battery is low']);
        expect(world.gathered).toBe(0);
        world.hold = null;
        await loop.tick();
        expect(world.ran.length).toBe(2);
      });
    });

    await it('a release withdrawn since the daily look is not installed', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        world.onForce = () => {
          world.latest = '1.0.0';
          world.releases = [];
        };
        await lotsmanWith().loop.tick();
        expect([world.forced, world.ran.length]).toStrictEqual([1, 0]);
      });
    });

    await it('two Lotsmans at the same moment update once', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const alive = new Map([
          [1, 'a'],
          [2, 'b'],
        ]);
        const window = lotsmanWith(lotsman(1, alive));
        const listen = lotsmanWith(lotsman(2, alive));
        await Promise.all([window.loop.tick(), listen.loop.tick()]);
        expect(world.ran.sort()).toStrictEqual(['opencode 1.1.0', 'pi:adapter 1.1.0']);
        const told = [window.told, listen.told].flatMap((records) => Object.keys(records));
        expect(told.sort()).toStrictEqual(['opencode', 'pi:adapter']);
      });
    });

    await it('an update that was cut off is looked at: kept when it works, taken back when not', async () => {
      for (const broken of [undefined, '1.1.0'])
        await inDirectory(async (dir) => {
          const { world, lotsmanWith } = computer(dir, broken ? { broken } : {});
          world.versions = { opencode: '1.1.0', 'pi:adapter': '1.1.0' };
          writeTry(dir, 'opencode', { version: '1.1.0', at: NOW, from: '1.0.0' });
          const { loop, told } = lotsmanWith();
          world.now += 60_000;
          await loop.tick();
          // Its installer may still be at work.
          expect(told).toStrictEqual({});
          world.now += 2 * HOUR;
          await loop.tick();
          expect(told['opencode']?.outcome).toBe(broken ? 'reverted' : 'updated');
          expect(world.versions['opencode']).toBe(broken ? '1.0.0' : '1.1.0');
          expect(readTries(dir)['opencode']?.from).toBe(undefined);
        });
    });

    await it('after stop() nothing new begins', async () => {
      await inDirectory(async (dir) => {
        const { world, lotsmanWith } = computer(dir);
        const { loop } = lotsmanWith();
        loop.start();
        loop.stop();
        await loop.tick();
        expect(world.ran.length).toBe(0);
      });
    });
  });

  await describe('updates by themselves — the choice and what is said', async () => {
    await it('is "tell me" until the person chooses, and refuses other words', async () => {
      expect(agentUpdatesSetting(DEFAULT_SETTINGS)).toBe('tell');
      const saved = JSON.stringify(withAgentUpdates(DEFAULT_SETTINGS, 'auto'));
      const read = parseSettings(saved);
      expect('settings' in read && agentUpdatesSetting(read.settings)).toBe('auto');
      expect('problem' in parseSettings('{"version":1,"agentUpdates":"always"}')).toBe(true);
    });

    await it('a record is told once, and a newer one keeps its mark', async () => {
      await inDirectory(async (dir) => {
        const file = join(dir, 'records.json');
        const plan = program('opencode');
        const record = aloneRecord(
          { result: { kind: 'updated', from: '1.0.0', to: '1.1.0' }, back: null },
          unattendedPlan(plan, '1.1.0')!,
          '2026-01-02T12:00:00.000Z',
        );
        saveUpdateRecord(file, 'opencode', record);
        saveUpdateRecord(file, 'pi', record);
        const shown = readUpdateRecords(file);
        expect(untoldUpdates(shown)?.text).toBe('OpenCode was updated from 1.0.0 to 1.1.0. (+1)');
        const trouble = untoldUpdates({ ...shown, pi: { ...record, outcome: 'broken' } });
        expect(trouble?.text).toBe('Pi does not work after the update to 1.1.0. (+1)');
        expect(trouble?.keys).toStrictEqual(['opencode', 'pi']);
        saveUpdateRecord(file, 'pi', { ...record, at: '2026-01-03T12:00:00.000Z' });
        markTold(file, ['opencode', 'pi'], shown);
        expect(untoldUpdates(readUpdateRecords(file))?.keys).toStrictEqual(['pi']);
      });
    });

    await it('a run that was stopped or could not go back is said as it is', async () => {
      const plan = unattendedPlan(program('opencode'), '1.1.0')!;
      const stopped = aloneRecord({ result: { kind: 'cancelled', from: '1.0.0' }, back: null }, plan, 'x');
      expect(stopped.outcome).toBe('failed');
      const stuck = aloneRecord(
        {
          result: { kind: 'broken', from: '1.0.0', to: '1.1.0', reason: 'no answer' },
          back: { ok: false, version: null },
        },
        plan,
        'x',
      );
      expect(untoldUpdates({ opencode: stuck })?.text).toBe(
        'OpenCode does not work after the update to 1.1.0.',
      );
    });

    await it('the new chat card offers what will not come by itself', async () => {
      const plan = { from: '1.0.0', to: '1.1.0', command: { argv: ['x'], display: 'x' }, back: null };
      const states = [
        program('opencode', { plan }),
        program('pi', { plan, install: install('own'), packageName: null }),
        program('claude', { plan }),
      ];
      const offered = (mode: AgentUpdateMode, tries = {}) =>
        offeredUpdates(states, mode, () => tries).map(({ known: { key } }) => key);
      expect(offered('off')).toStrictEqual([]);
      expect(offered('tell')).toStrictEqual(['opencode', 'pi']);
      expect(offered('auto')).toStrictEqual(['pi']);
      // It was tried and did not work: from now on it is the person's again.
      expect(offered('auto', { opencode: { version: '1.1.0', at: 0 } })).toStrictEqual(['opencode', 'pi']);
    });
  });

  await describe('updates by themselves — the battery', async () => {
    await it("is low when the device's own battery empties below 30 percent", async () => {
      await inDirectory(async (root) => {
        const supply = (name: string, files: Record<string, string>) => {
          mkdirSync(join(root, name), { recursive: true });
          for (const [file, text] of Object.entries(files))
            writeFileSync(join(root, name, file), `${text}\n`);
        };
        expect(batteryLow(join(root, 'nothing'))).toBe(false);
        supply('AC', { type: 'Mains', online: '0' });
        supply('mouse', { type: 'Battery', scope: 'Device', capacity: '3', status: 'Discharging' });
        expect(batteryLow(root)).toBe(false);
        supply('BAT0', { type: 'Battery', capacity: '29', status: 'Discharging' });
        expect(batteryLow(root)).toBe(true);
        supply('BAT0', { type: 'Battery', capacity: '29', status: 'Charging' });
        expect(batteryLow(root)).toBe(false);
        supply('BAT0', { type: 'Battery', capacity: '30', status: 'Discharging' });
        expect(batteryLow(root)).toBe(false);
      });
    });
  });
};
