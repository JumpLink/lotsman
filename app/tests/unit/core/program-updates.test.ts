/**
 * The agents' own versions and updates (ADR 0054): who installed a program, where its newest version is
 * asked, which command goes there and back, and that an update is believed only once the program answers.
 * Prefixes, registries, updaters and versions are synthetic; nothing here reaches a real installer.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import {
  chatUpdates,
  classifyInstall,
  gatherPrograms,
  KNOWN_PROGRAMS,
  packageBehind,
  programRowView,
  programStamps,
  programUpdater,
  runBack,
  runUpdate,
  selectPrograms,
  shellRunner,
  updateOutcomeView,
  updatePlan,
  updateQuestionView,
  versionIn,
  versionInAnswer,
  versionSource,
  type CommandRunner,
  type KnownProgram,
  type ProgramFacts,
  type ProgramInstall,
  type ProgramState,
  type UpdatePlan,
  type VersionSource,
} from '@lotsman/core';

import { readUpdateRecords, saveUpdateRecord } from '../../../src/core/update-records.ts';
import { updatePrograms, versionsReport } from '../../../src/frontends/cli/agents.ts';

const known = (key: string): KnownProgram => KNOWN_PROGRAMS.find((entry) => entry.key === key)!;
const HOME = '/home/someone';
const never = new AbortController().signal;

const facts = (path: string, more: Partial<ProgramFacts> = {}): ProgramFacts => ({
  path,
  real: path,
  package: null,
  writable: true,
  ...more,
});
const inPackage = (root: string, name: string, version = '1.0.0'): Partial<ProgramFacts> => ({
  real: `${root}/node_modules/${name}/bin/x.js`,
  package: { name, version, manifest: `${root}/node_modules/${name}/package.json` },
});
const install = (owner: ProgramInstall['owner'], prefix: string | null = null): ProgramInstall => ({
  owner,
  prefix,
  manager: null,
});

function plan(key: string, how: ProgramInstall, packageName: string | null, from: string, to: string) {
  const it = known(key);
  const path = `${HOME}/bin/${it.program}`;
  return updatePlan({ known: it, path, version: from, install: how, packageName, latest: to, home: HOME });
}

/** An unpacked prefix: `package.json` files and programs, as an installer leaves them. */
function machine() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lotsman-programs-')));
  const write = (path: string, text: string, mode = 0o644): string => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
    return file;
  };
  const npmPackage = (prefix: string, name: string, version: string, program: string): string => {
    write(`${prefix}/lib/node_modules/${name}/package.json`, JSON.stringify({ name, version }));
    const real = write(`${prefix}/lib/node_modules/${name}/dist/cli.js`, '#!/bin/sh\n', 0o755);
    const link = join(root, prefix, 'bin', program);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(real, link);
    return link;
  };
  return { root, write, npmPackage, done: () => rmSync(root, { recursive: true, force: true }) };
}

async function withMachine(run: (it: ReturnType<typeof machine>) => Promise<void>): Promise<void> {
  const it = machine();
  try {
    await run(it);
  } finally {
    it.done();
  }
}

export default async () => {
  await describe('agent programs — who installed it', async () => {
    const owner = (key: string, it: ProgramFacts) => classifyInstall(known(key), it).owner;

    await it("each agent's own installer", async () => {
      const claude = facts(`${HOME}/.local/bin/claude`, {
        real: `${HOME}/.local/share/claude/versions/2.1.300`,
      });
      expect(owner('claude', claude)).toBe('own');
      expect(owner('opencode', facts(`${HOME}/.opencode/bin/opencode`))).toBe('own');
      expect(owner('pi', facts(`${HOME}/.pi/agent/bin/pi`, { managedPi: '1.9.0' }))).toBe('own');
    });

    await it('npm, with the prefix the package lies in, scoped or not', async () => {
      const prefix = `${HOME}/.nvm/versions/node/v24.0.0`;
      const scoped = facts(`${prefix}/bin/pi`, inPackage(`${prefix}/lib`, '@earendil-works/pi-coding-agent'));
      expect(classifyInstall(known('pi'), scoped)).toStrictEqual(install('npm', prefix));
      const plain = facts(`${prefix}/bin/pi-acp`, inPackage(`${prefix}/lib`, 'pi-acp'));
      expect(classifyInstall(known('pi:adapter'), plain)).toStrictEqual(install('npm', prefix));
    });

    await it('pnpm and Volta', async () => {
      const shim = `${HOME}/.local/share/pnpm/bin/pi-acp`;
      const pnpm = facts(shim, {
        ...inPackage(`${HOME}/.local/share/pnpm/global/v11/a`, 'pi-acp'),
        real: shim,
      });
      expect(owner('pi:adapter', pnpm)).toBe('pnpm');
      const volta = facts(`${HOME}/.volta/bin/pi-acp`, { real: `${HOME}/.volta/bin/volta-shim` });
      expect(owner('pi:adapter', volta)).toBe('volta');
    });

    await it('the whole computer: a distribution package, or a prefix this person cannot write', async () => {
      expect(owner('claude', facts('/usr/bin/claude'))).toBe('system');
      expect(owner('claude', facts('/usr/bin/claude', { real: null }))).toBe('system');
      expect(owner('claude', facts('/usr/bin/claude', { real: '/opt/claude-code/bin/claude' }))).toBe(
        'system',
      );
      const admin = facts('/usr/local/bin/pi-acp', {
        ...inPackage('/usr/local/lib', 'pi-acp'),
        writable: false,
      });
      expect(owner('pi:adapter', admin)).toBe('system');
      const mine = facts('/usr/local/bin/pi-acp', inPackage('/usr/local/lib', 'pi-acp'));
      expect(owner('pi:adapter', mine)).toBe('npm');
    });

    await it('a manager Lotsman only names, its own copy, and one nobody knows', async () => {
      const brew = facts('/home/linuxbrew/.linuxbrew/bin/opencode', {
        real: '/home/linuxbrew/.linuxbrew/Cellar/opencode/2.0.0/bin/opencode',
      });
      expect(classifyInstall(known('opencode'), brew).manager).toBe('Homebrew');
      const flatpak = facts('/var/lib/flatpak/exports/bin/opencode');
      expect(classifyInstall(known('opencode'), flatpak).manager).toBe('Flatpak');
      expect(owner('opencode', facts('/app/extra/agents/opencode/bin/opencode'))).toBe('bundled');
      expect(owner('opencode', facts(`${HOME}/bin/opencode`))).toBe('unknown');
    });
  });

  await describe('agent programs — where the newest version is asked', async () => {
    await it("an own install asks the agent's service, never npm", async () => {
      expect(versionSource(known('opencode'), install('own'), null)).toStrictEqual({ kind: 'opencode' });
      expect(versionSource(known('claude'), install('own'), null)).toStrictEqual({ kind: 'claude' });
    });

    await it('a package asks for the very package that is installed', async () => {
      expect(versionSource(known('opencode'), install('npm'), 'opencode-ai')).toStrictEqual({
        kind: 'package',
        name: 'opencode-ai',
      });
    });

    await it('nobody is asked about what Lotsman does not update', async () => {
      for (const owner of ['system', 'other', 'unknown', 'bundled'] as const)
        expect(versionSource(known('opencode'), install(owner), 'opencode-ai')).toBe(null);
    });

    await it('reads a bare version and a JSON answer, and nothing from an error page', async () => {
      expect(versionInAnswer('2.1.357\n')).toBe('2.1.357');
      expect(versionInAnswer('{"version":"2.6.7","metadata":{"package":"x"}}')).toBe('2.6.7');
      expect(versionInAnswer('{"error":"Artifact not found"}')).toBe(null);
      expect(versionInAnswer('<html>502 Bad Gateway</html>')).toBe(null);
    });

    await it('reads the version out of what each program prints', async () => {
      expect(versionIn('2.1.355 (Claude Code)')).toBe('2.1.355');
      expect(versionIn('opencode v2.6.1')).toBe('2.6.1');
      expect(versionIn('1.9.0')).toBe('1.9.0');
      expect(versionIn('no version here')).toBe(null);
    });
  });

  await describe('agent programs — the plan', async () => {
    await it("the agent's own updater where it has one, pinned where it can be", async () => {
      const claude = plan('claude', install('own'), null, '2.1.300', '2.1.301');
      expect(claude?.command.display).toBe('claude update');
      expect(claude?.command.argv).toStrictEqual([`${HOME}/bin/claude`, 'update']);
      expect(claude?.back?.display).toBe('claude install 2.1.300');
      const opencode = plan('opencode', install('own'), null, '2.6.1', '2.6.7');
      expect(opencode?.command.display).toBe('opencode upgrade 2.6.7');
      expect(opencode?.back?.display).toBe('opencode upgrade 2.6.1');
      const pi = plan('pi', install('own'), null, '1.9.0', '1.11.0');
      expect(pi?.command.display).toBe('pi update --self');
      expect(pi?.back).toBe(null);
    });

    await it('npm: into the prefix the program lies in, and back the same way', async () => {
      const how = install('npm', `${HOME}/.nvm/v24`);
      const adapter = plan('pi:adapter', how, 'pi-acp', '0.0.35', '0.0.36');
      expect(adapter?.command.display).toBe('npm install --global --prefix ~/.nvm/v24 pi-acp@0.0.36');
      expect(adapter?.command.argv.includes(`${HOME}/.nvm/v24`)).toBe(true);
      expect(adapter?.back?.display).toBe('npm install --global --prefix ~/.nvm/v24 pi-acp@0.0.35');
      // `claude install` would turn an npm install into a native one.
      const claude = plan('claude', how, '@anthropic-ai/claude-code', '2.1.300', '2.1.301');
      expect(claude?.command.display).toBe('claude update');
      expect(claude?.back?.display).toBe(
        'npm install --global --prefix ~/.nvm/v24 --allow-scripts=@anthropic-ai/claude-code ' +
          '@anthropic-ai/claude-code@2.1.300',
      );
    });

    await it('pnpm and Volta, pinned to what was shown', async () => {
      expect(plan('pi:adapter', install('pnpm'), 'pi-acp', '0.0.35', '0.0.36')?.command.display).toBe(
        'pnpm add --global pi-acp@0.0.36',
      );
      expect(plan('pi:adapter', install('volta'), 'pi-acp', '0.0.35', '0.0.36')?.command.display).toBe(
        'volta install pi-acp@0.0.36',
      );
    });

    await it('never a downgrade, never for an owner Lotsman does not run, never without both versions', async () => {
      expect(plan('opencode', install('own'), null, '2.6.1', '1.19.6')).toBe(null);
      expect(plan('opencode', install('own'), null, '2.6.1', '2.6.1')).toBe(null);
      expect(plan('claude:adapter', install('npm'), 'x', '0.120.0-preview.1', '0.119.2')).toBe(null);
      for (const owner of ['system', 'other', 'unknown', 'bundled'] as const)
        expect(plan('opencode', install(owner), 'opencode-ai', '1.0.0', '2.0.0')).toBe(null);
      const base = {
        known: known('opencode'),
        path: '/x',
        install: install('own'),
        packageName: null,
        home: null,
      };
      expect(updatePlan({ ...base, version: null, latest: '2.0.0' })).toBe(null);
      expect(updatePlan({ ...base, version: '1.0.0', latest: null })).toBe(null);
    });
  });

  await describe('agent programs — looking at a machine', async () => {
    await it('finds the package behind an npm link, a pnpm shim and a Volta shim', async () => {
      await withMachine(async ({ root, write, npmPackage }) => {
        const names = ['pi-acp'];
        expect(packageBehind(npmPackage('npm', 'pi-acp', '0.0.35', 'pi-acp'), names)?.version).toBe('0.0.35');

        const target = 'pnpm/global/v11/a/node_modules/pi-acp';
        write(`${target}/package.json`, JSON.stringify({ name: 'pi-acp', version: '0.0.36' }));
        const today = write(
          'pnpm/bin/pi-acp',
          `#!/bin/sh\n# cmd-shim-target=${root}/${target}/dist/index.js\n`,
        );
        expect(packageBehind(today, names)?.version).toBe('0.0.36');
        const older = write(
          'pnpm/pi-acp',
          '#!/bin/sh\nexec node  "$basedir/global/v11/a/node_modules/pi-acp/dist/index.js" "$@"\n',
        );
        expect(packageBehind(older, names)?.version).toBe('0.0.36');

        write(
          'volta/tools/image/packages/pi-acp/lib/node_modules/pi-acp/package.json',
          JSON.stringify({ name: 'pi-acp', version: '0.0.34' }),
        );
        const shim = write('volta/bin/volta-shim', 'x'.repeat(70_000), 0o755);
        symlinkSync(shim, join(root, 'volta/bin/pi-acp'));
        expect(packageBehind(join(root, 'volta/bin/pi-acp'), names)?.version).toBe('0.0.34');
      });
    });

    await it('puts agent, adapter, source and plan together, and asks each source once', async () => {
      await withMachine(async ({ root, write, npmPackage }) => {
        const opencode = write('.opencode/bin/opencode', '#!/bin/sh\n', 0o755);
        const adapterName = '@agentclientprotocol/claude-agent-acp';
        const paths: Record<string, string> = {
          opencode,
          'claude-agent-acp': npmPackage('npm', adapterName, '0.118.1', 'claude-agent-acp'),
          'pi-acp': npmPackage('npm', 'pi-acp', '0.0.36', 'pi-acp'),
        };
        write(
          `npm/lib/node_modules/${adapterName}/node_modules/@anthropic-ai/claude-agent-sdk/package.json`,
          JSON.stringify({ claudeCodeVersion: '2.1.299' }),
        );
        const asked: string[] = [];
        const lookup = {
          cacheFile: join(root, 'cache/latest.json'),
          home: root,
          which: async (program: string) => paths[program] ?? null,
          printed: async (it: KnownProgram) => (it.key === 'opencode' ? 'opencode v2.6.1' : null),
          ask: async (source: VersionSource) => {
            asked.push(source.kind === 'package' ? source.name : source.kind);
            // npm's own `opencode-ai` would say 1.19.6; it is never asked about this install.
            if (source.kind === 'opencode') return '2.6.7';
            return source.kind === 'package' && source.name === adapterName ? '0.119.2' : '0.0.36';
          },
        };
        const states = await gatherPrograms(lookup);
        expect(states.map((state) => state.known.key)).toStrictEqual([
          'opencode',
          'claude:adapter',
          'pi:adapter',
        ]);
        expect(asked.sort()).toStrictEqual([adapterName, 'opencode', 'pi-acp'].sort());
        const [agent, adapter, current] = states;
        expect(agent?.plan?.command.display).toBe('opencode upgrade 2.6.7');
        expect(adapter?.carries).toBe('2.1.299');
        expect(adapter?.plan?.to).toBe('0.119.2');
        expect(current?.plan).toBe(null);
        expect(current?.latest).toBe('0.0.36');
        await gatherPrograms(lookup);
        expect(asked.length).toBe(3);
        await gatherPrograms({ ...lookup, force: true });
        expect(asked.length).toBe(6);
      });
    });

    await it('a source that does not answer leaves the installed version and no offer', async () => {
      await withMachine(async ({ root, npmPackage }) => {
        const path = npmPackage('npm', 'pi-acp', '0.0.35', 'pi-acp');
        const [state] = await gatherPrograms({
          cacheFile: join(root, 'latest.json'),
          which: async (program) => (program === 'pi-acp' ? path : null),
          ask: async () => {
            throw new Error('offline');
          },
        });
        expect([state?.version, state?.latest, state?.plan]).toStrictEqual(['0.0.35', null, null]);
      });
    });

    await it('a replaced binary and a rewritten package are both changes; claude alone is none', async () => {
      await withMachine(async ({ write, npmPackage }) => {
        const opencode = write('.opencode/bin/opencode', 'one', 0o755);
        const claude = write('claude/versions/2.1.300', 'x', 0o755);
        const programs = [
          { known: known('opencode'), path: opencode },
          { known: known('claude'), path: claude },
          { known: known('pi:adapter'), path: npmPackage('npm', 'pi-acp', '0.0.35', 'pi-acp') },
        ];
        const before = programStamps(programs);
        expect([...before.keys()].sort()).toStrictEqual(['opencode', 'pi']);
        write('.opencode/bin/opencode', 'another', 0o755);
        npmPackage('npm', 'pi-acp', '0.0.36', 'pi-acp');
        const after = programStamps(programs);
        expect(after.get('opencode')?.version === before.get('opencode')?.version).toBe(false);
        expect(after.get('pi')?.version).toBe('0.0.36');
      });
    });
  });

  const PLAN: UpdatePlan = {
    from: '1.0.0',
    to: '1.1.0',
    command: { argv: ['up'], display: 'up' },
    back: { argv: ['down'], display: 'down' },
  };

  /** A fake updater: what each command does to the installed version. */
  function fake(effects: Record<string, () => number | Promise<number>>, start = '1.0.0') {
    const seen: string[] = [];
    const world = { version: start as string | null, seen };
    const runner: CommandRunner = {
      run: async (argv) => {
        seen.push(argv[0]!);
        const effect = effects[argv[0]!];
        if (!effect) throw Object.assign(new Error('spawn'), { code: 'ENOENT' });
        return effect();
      },
    };
    return { world, runner, version: async () => world.version };
  }

  await describe('agent programs — an update is believed when it works', async () => {
    await it('a new version that answers is an update', async () => {
      const it = fake({ up: () => ((it.world.version = '1.1.0'), 0) });
      let checks = 0;
      const deps = { ...it, signal: never, check: async () => void checks++ };
      expect(await runUpdate(PLAN, deps)).toStrictEqual({ kind: 'updated', from: '1.0.0', to: '1.1.0' });
      expect(checks).toBe(1);
    });

    await it('exit 0 with the old version still there is not', async () => {
      const result = await runUpdate(PLAN, { ...fake({ up: () => 0 }), signal: never });
      expect(result).toStrictEqual({ kind: 'unchanged', from: '1.0.0' });
    });

    await it('a failing or missing updater leaves the old version, and says which', async () => {
      const failed = await runUpdate(PLAN, { ...fake({ up: () => 3 }), signal: never });
      expect(failed).toStrictEqual({ kind: 'failed', from: '1.0.0', code: 3 });
      const missing = await runUpdate(PLAN, { ...fake({}), signal: never });
      expect(missing).toStrictEqual({ kind: 'no-program', from: '1.0.0', program: 'up' });
      const shell = await runUpdate(PLAN, { ...fake({ up: () => 127 }), signal: never });
      expect(shell.kind).toBe('no-program');
    });

    await it('a new version that does not answer, or does not start, is broken, and the way back is checked', async () => {
      const it = fake({
        up: () => ((it.world.version = '1.1.0'), 0),
        down: () => ((it.world.version = '1.0.0'), 0),
      });
      const deps = {
        ...it,
        signal: never,
        check: async () => {
          if (it.world.version === '1.1.0') throw new Error('timed out');
        },
      };
      const broken = await runUpdate(PLAN, deps);
      expect(broken).toStrictEqual({ kind: 'broken', from: '1.0.0', to: '1.1.0', reason: 'timed out' });
      expect(await runBack(PLAN, deps)).toStrictEqual({ ok: true });

      const gone = fake({ up: () => ((gone.world.version = null), 1), down: () => 0 });
      const result = await runUpdate(PLAN, { ...gone, signal: never });
      expect([result.kind, result.kind === 'broken' && result.to]).toStrictEqual(['broken', null]);
      expect(await runBack(PLAN, { ...gone, signal: never })).toStrictEqual({ ok: false, version: null });
    });

    await it('a stopped update says nothing, unless it left something broken', async () => {
      const stop = new AbortController();
      const it = fake({ up: () => (stop.abort(), 1) });
      expect((await runUpdate(PLAN, { ...it, signal: stop.signal })).kind).toBe('cancelled');
      const half = fake({ up: () => ((half.world.version = null), 1) });
      expect((await runUpdate(PLAN, { ...half, signal: stop.signal })).kind).toBe('broken');
    });

    await it('runs a real updater script through the shell and can end it', async () => {
      if (process.platform === 'win32') return;
      await withMachine(async ({ root, write }) => {
        const program = write('tool', '#!/bin/sh\necho 1.0.0\n', 0o755);
        const updater = write(
          'updater',
          `#!/bin/sh\nprintf '#!/bin/sh\\necho 1.1.0\\n' > ${program}\n`,
          0o755,
        );
        // An empty home: the shell reads its login files, and this person's are neither fast nor synthetic.
        const env = { ...process.env, HOME: root, SHELL: '/bin/sh' };
        const launch = ((file: string, args: string[], options: object) =>
          spawn(file, args, { ...options, env })) as unknown as typeof spawn;
        const runner = shellRunner(launch, { flatpakInfoExists: false });
        expect(await runner.run([updater], never)).toBe(0);
        expect(await runner.run([join(root, 'nothing-here')], never)).toBe(127);
        const stop = new AbortController();
        const started = join(root, 'started');
        const slow = write('slow', `#!/bin/sh\necho $$ > ${started}\nexec sleep 30\n`, 0o755);
        const running = runner.run([slow], stop.signal);
        while (!existsSync(started) || !readFileSync(started, 'utf8').trim())
          await new Promise((resolve) => setTimeout(resolve, 20));
        stop.abort();
        expect((await running) === 0).toBe(false);
        // The updater itself is gone, not only the shell in front of it.
        const pid = Number(readFileSync(started, 'utf8'));
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        expect(alive).toBe(false);
      });
    });

    await it('claude is checked by its version, a program chats run by its answer', async () => {
      const checked: string[] = [];
      for (const key of ['claude', 'opencode']) {
        const it = fake({ up: () => ((it.world.version = '1.1.0'), 0) });
        const updater = programUpdater({
          cwd: '/nowhere',
          runner: it.runner,
          version: it.version,
          check: async (program) => void checked.push(program.key),
        });
        const state = { known: known(key) } as ProgramState;
        expect((await updater.update(state, PLAN).done).kind).toBe('updated');
      }
      expect(checked).toStrictEqual(['opencode']);
    });
  });

  const state = (key: string, more: Partial<ProgramState> = {}): ProgramState => ({
    known: known(key),
    path: `/synthetic/${key}`,
    version: '1.0.0',
    install: install('npm', '/synthetic'),
    latest: '1.1.0',
    carries: null,
    updatesItself: false,
    plan: PLAN,
    ...more,
  });

  await describe('agent programs — what a person reads', async () => {
    await it('version, owner, and how the last update went, one per line', async () => {
      const row = programRowView(state('pi'), {
        at: '2026-01-02T12:00:00.000Z',
        outcome: 'updated',
        from: '0.9.0',
        to: '1.0.0',
      });
      expect(row).toStrictEqual({
        title: 'Pi',
        subtitle: '1.0.0 → 1.1.0\nInstalled with npm\nUpdated from 0.9.0 to 1.0.0 on 2 Jan',
        button: 'Update…',
      });
    });

    await it('no button where somebody else updates it, and it says who', async () => {
      const row = programRowView(
        state('claude', { install: install('system'), plan: null, latest: null }),
        null,
      );
      expect(row.button).toBe(null);
      expect(row.subtitle.startsWith('1.0.0\nInstalled for the whole computer.')).toBe(true);
    });

    await it('claude says plainly that chats in Lotsman do not run it', async () => {
      expect(updateQuestionView(state('claude'), PLAN).body.includes('run the copy inside the adapter')).toBe(
        true,
      );
      expect(chatUpdates([state('claude'), state('claude:adapter')]).map((it) => it.known.key)).toStrictEqual(
        ['claude:adapter'],
      );
    });

    await it('only a broken version offers the way back, and only where there is one', async () => {
      const broken = { kind: 'broken', from: '1.0.0', to: '1.1.0', reason: 'timed out' } as const;
      expect(updateOutcomeView(broken, state('pi'), PLAN).back).toBe('Go back to 1.0.0');
      expect(updateOutcomeView(broken, state('pi'), { ...PLAN, back: null }).back).toBe(null);
      expect(updateOutcomeView({ kind: 'updated', from: '1.0.0', to: '1.1.0' }, state('pi'), PLAN).back).toBe(
        null,
      );
    });
  });

  await describe('lotsman agents — versions and --update', async () => {
    await it('lists agent and adapter, and names the update command', async () => {
      const lines = versionsReport([
        state('claude', { updatesItself: true }),
        state('pi:adapter', { plan: null }),
      ]);
      expect(lines[1]!).toContain('update available: 1.0.0 → 1.1.0 (lotsman agents --update claude, or: up)');
      expect(lines[1]!).toContain('updates itself');
      expect(lines[2]!).toContain('up to date');
      expect(versionsReport([])).toStrictEqual([]);
    });

    await it('an id is agent and adapter, a key is one of them', async () => {
      const all = [state('claude'), state('claude:adapter'), state('pi')];
      expect(selectPrograms(all, 'claude').length).toBe(2);
      expect(selectPrograms(all, 'claude:adapter').length).toBe(1);
    });

    await it('asks per program, records the end, and asks again before going back', async () => {
      const it = fake({
        up: () => ((it.world.version = '1.1.0'), 0),
        down: () => ((it.world.version = '1.0.0'), 0),
      });
      const updater = programUpdater({
        cwd: '/nowhere',
        runner: it.runner,
        version: it.version,
        check: async () => {
          if (it.world.version === '1.1.0') throw new Error('timed out');
        },
      });
      const questions: string[] = [];
      const outcomes: string[] = [];
      const code = await updatePrograms([state('pi')], 'pi', true, {
        updater,
        confirm: async (question) => questions.push(question) > 0,
        record: (_key, record) => outcomes.push(record.outcome),
      });
      expect(code).toBe(1);
      // `--yes` skipped the first question, not the second.
      expect(questions).toStrictEqual(['Go back to 1.0.0 with "down"?']);
      expect(outcomes).toStrictEqual(['broken', 'reverted']);
      expect(it.world.version).toBe('1.0.0');
    });

    await it('a no runs nothing', async () => {
      const it = fake({ up: () => 0 });
      const updater = programUpdater({ cwd: '/nowhere', runner: it.runner, version: it.version });
      const terminal = { updater, confirm: async () => false, record: () => {} };
      expect(await updatePrograms([state('pi')], 'pi', false, terminal)).toBe(1);
      expect(await updatePrograms([state('pi')], 'nobody', false, terminal)).toBe(1);
      expect(it.world.seen).toStrictEqual([]);
    });
  });

  await describe('agent update records', async () => {
    await it('keeps one record per program, and drops what does not read', async () => {
      await withMachine(async ({ root, write }) => {
        const file = join(root, 'state/agent-updates.json');
        expect(readUpdateRecords(file)).toStrictEqual({});
        const record = {
          at: '2026-01-02T12:00:00.000Z',
          outcome: 'updated',
          from: '1.0.0',
          to: '1.1.0',
        } as const;
        saveUpdateRecord(file, 'pi', record);
        saveUpdateRecord(file, 'claude:adapter', { ...record, outcome: 'broken', to: null });
        expect(readUpdateRecords(file)['pi']).toStrictEqual(record);
        expect(Object.keys(readUpdateRecords(file)).length).toBe(2);
        write('state/agent-updates.json', '{"pi": {"at": "soon"}, "x": null}');
        expect(readUpdateRecords(file)).toStrictEqual({});
      });
    });
  });
};
