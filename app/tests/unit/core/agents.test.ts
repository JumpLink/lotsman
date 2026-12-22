import { describe, expect, it } from '@gjsify/unit';

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_AGENT,
  LAUNCHERS,
  detectAgents,
  findLauncher,
  installCommandFor,
  launcherIds,
  requireLauncher,
  signInHintFor,
  which,
  type AgentDetection,
  type SandboxFacts,
} from '@lotsman/core';
import { agentsReport, settingsReport } from '../../../src/frontends/cli/agents.ts';

const SANDBOXED: SandboxFacts = { flatpakInfoExists: true };
const NOT_SANDBOXED: SandboxFacts = { flatpakInfoExists: false };

async function withTempDir(run: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-agents-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('which — PATH walking', async () => {
    await it('finds an executable file on PATH', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const exe = join(dir, 'prog');
        writeFileSync(exe, '#!/bin/sh\n');
        chmodSync(exe, 0o755);
        expect(which('prog', { PATH: dir })).toBe(exe);
      });
    });

    await it('does not return a non-executable file with the same name', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const notExe = join(dir, 'prog');
        writeFileSync(notExe, '');
        chmodSync(notExe, 0o644);
        expect(which('prog', { PATH: dir })).toBe(null);
      });
    });

    await it('honors a Windows-style ; separated PATH', async () => {
      // LOTSMAN_TEST_ASSUME_EXECUTABLE decouples PATH-splitting from the executable-bit check, so
      // this test exercises the ";" split on every platform, including GJS, without depending on
      // chmod semantics.
      await withTempDir(async (dir) => {
        writeFileSync(join(dir, 'prog'), '');
        const env = { PATH: `/nonexistent-dir;${dir}`, LOTSMAN_TEST_ASSUME_EXECUTABLE: '1' };
        expect(which('prog', env)).toBe(join(dir, 'prog'));
      });
    });

    await it('returns null for a program that is not on PATH', async () => {
      await withTempDir(async (dir) => {
        expect(which('no-such-program-anywhere', { PATH: dir }, NOT_SANDBOXED)).toBe(null);
      });
    });

    // ─── the three answers, in order (see `sandbox.ts` and sandbox.test.ts) ───

    await it('answers from the local PATH even when sandboxed, without asking the host', async () => {
      // A flatpak-spawn probe on a machine without flatpak-spawn would answer null, so a local hit
      // that still returns the path is the observable proof the host was never consulted.
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const exe = join(dir, 'prog');
        writeFileSync(exe, '#!/bin/sh\n');
        chmodSync(exe, 0o755);
        expect(which('prog', { PATH: dir }, SANDBOXED)).toBe(exe);
      });
    });

    await it('never asks the host about a program named by path', async () => {
      // A path is the person's own answer, so the sandbox PATH is the only thing consulted — a
      // host probe would silently answer about a different machine.
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const exe = join(dir, 'prog');
        writeFileSync(exe, '#!/bin/sh\n');
        chmodSync(exe, 0o755);
        expect(which(exe, { PATH: '/nonexistent' }, SANDBOXED)).toBe(exe);
      });
    });

    await it('falls through to the host only when sandboxed, and a failed probe is null', async () => {
      // The host branch needs a real flatpak-spawn, so what is asserted here is the contract that
      // matters and is portable: a probe that cannot answer yields null rather than a throw or a
      // half-truth. The working case is proven end to end against the real host in the Flatpak.
      await withTempDir(async (dir) => {
        expect(which('no-such-program-anywhere', { PATH: dir }, SANDBOXED)).toBe(null);
      });
    });
  });

  await describe('launcher table', async () => {
    await it('findLauncher finds the opencode launcher and nothing for an unknown id', async () => {
      expect(findLauncher('opencode')?.program).toBe('opencode');
      expect(findLauncher('does-not-exist')).toBe(undefined);
    });

    await it('requireLauncher throws with the list of valid ids', async () => {
      expect(() => requireLauncher('does-not-exist')).toThrow(/opencode/);
    });

    await it('requireLauncher returns the launcher for a known id', async () => {
      expect(requireLauncher('opencode').id).toBe('opencode');
    });

    await it('launcherIds lists every launcher', async () => {
      expect(launcherIds()).toStrictEqual(['opencode', 'claude', 'pi']);
    });

    await it('the claude launcher starts the adapter binary with no arguments', async () => {
      const claude = requireLauncher('claude');
      expect(claude.program).toBe('claude-agent-acp');
      expect(claude.args).toStrictEqual([]);
      expect(claude.bundled).toBe(undefined);
      expect(claude.env).toBe(undefined);
    });

    await it('the pi launcher starts the pi-acp adapter with no arguments', async () => {
      const pi = requireLauncher('pi');
      expect(pi.program).toBe('pi-acp');
      expect(pi.title).toBe('Pi (pi-acp)');
      expect(pi.args).toStrictEqual([]);
      expect(pi.bundled).toBe(undefined);
      expect(pi.env).toBe(undefined);
    });

    await it('names a sign-in hint and an install command for claude and pi, and for opencode neither', async () => {
      expect(signInHintFor('claude')?.includes('ANTHROPIC_API_KEY')).toBe(true);
      expect(signInHintFor('pi')?.includes('pi auth login')).toBe(true);
      expect(installCommandFor('claude')?.includes('claude-agent-acp')).toBe(true);
      expect(installCommandFor('pi')).toBe('npm install --global @earendil-works/pi-coding-agent pi-acp');
      expect(signInHintFor('opencode')).toBe(null);
      expect(installCommandFor('opencode')).toBe(null);
      expect(signInHintFor('does-not-exist')).toBe(null);
    });

    await it('opencode stays the default agent', async () => {
      expect(DEFAULT_AGENT).toBe('opencode');
    });

    await it('DEFAULT_AGENT is a real launcher id', async () => {
      expect(findLauncher(DEFAULT_AGENT)).toBeTruthy();
    });

    await it('every LAUNCHERS entry is exactly {id, title, program, args} — a table of programs, not capabilities', async () => {
      for (const entry of LAUNCHERS) {
        expect(Object.keys(entry).sort()).toStrictEqual(['args', 'id', 'program', 'title']);
      }
    });
  });

  await describe('claude host detection', async () => {
    await it('finds claude-agent-acp on PATH, never as bundled', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const exe = join(dir, 'claude-agent-acp');
        writeFileSync(exe, '#!/bin/sh\n');
        chmodSync(exe, 0o755);
        const hostPath = which('claude-agent-acp', { PATH: dir }, NOT_SANDBOXED);
        expect(hostPath).toBe(exe);
        const [found] = detectAgents([
          { id: 'claude', hostPath, hostVersion: '0.114.0', bundledExists: false },
        ]);
        expect(found?.source).toBe('host');
        expect(found?.version).toBe('0.114.0');
      });
    });

    await it('reports not found when it is absent', async () => {
      const [found] = detectAgents([
        { id: 'claude', hostPath: null, hostVersion: null, bundledExists: false },
      ]);
      expect(found?.source).toBe('none');
    });
  });

  await describe('pi host detection', async () => {
    await it('finds pi-acp on PATH, never as bundled', async () => {
      if (process.platform === 'win32') return;
      await withTempDir(async (dir) => {
        const exe = join(dir, 'pi-acp');
        writeFileSync(exe, '#!/bin/sh\n');
        chmodSync(exe, 0o755);
        const hostPath = which('pi-acp', { PATH: dir }, NOT_SANDBOXED);
        expect(hostPath).toBe(exe);
        const [found] = detectAgents([{ id: 'pi', hostPath, hostVersion: null, bundledExists: false }]);
        expect(found?.source).toBe('host');
      });
    });

    await it('reports not found when it is absent', async () => {
      const [found] = detectAgents([{ id: 'pi', hostPath: null, hostVersion: null, bundledExists: false }]);
      expect(found?.source).toBe('none');
    });
  });

  await describe('lotsman agents report', async () => {
    const launcher = LAUNCHERS[0]!;
    const found = (source: AgentDetection['source']): AgentDetection => ({
      id: launcher.id,
      source,
      path: source === 'none' ? null : '/synthetic/opencode',
      version: source === 'none' ? null : '1.2.3',
    });

    await it('has a SOURCE column in the header', async () => {
      const lines = agentsReport(LAUNCHERS, [found('none')], null);
      expect(lines[0]!.includes('SOURCE')).toBe(true);
    });

    await it('labels host, bundled and not found, and names the choice', async () => {
      const host = agentsReport(LAUNCHERS, [found('host')], found('host'));
      expect(host[1]!.includes(' host ')).toBe(true);
      expect(host[host.length - 1]).toBe(
        `lotsman would use: ${launcher.id} (host, /synthetic/opencode, 1.2.3)`,
      );

      const bundled = agentsReport(LAUNCHERS, [found('bundled')], found('bundled'));
      expect(bundled[1]!.includes(' bundled ')).toBe(true);
      expect(bundled[bundled.length - 1]!.includes('(bundled,')).toBe(true);
    });

    await it('says an agent installed without its adapter needs one, with the command', async () => {
      const claude = LAUNCHERS.find((entry) => entry.id === 'claude')!;
      const bare: AgentDetection = {
        id: 'claude',
        source: 'none',
        path: null,
        version: null,
        needsAdapter: true,
      };
      const lines = agentsReport([claude], [bare], null);
      expect(lines[1]!).toContain('needs adapter');
      expect(lines[1]!).toContain('npm install --global @agentclientprotocol/claude-agent-acp');
      expect(lines[1]!.includes('NOT FOUND')).toBe(false);
    });

    await it('names an adapter the registry is ahead of, with both versions and the update command', async () => {
      const claude = LAUNCHERS.find((entry) => entry.id === 'claude')!;
      const host: AgentDetection = {
        id: 'claude',
        source: 'host',
        path: '/synthetic/bin/claude-agent-acp',
        version: null,
      };
      const update = {
        id: 'claude',
        label: 'Claude Code',
        packageName: '@agentclientprotocol/claude-agent-acp',
        installed: '0.118.1',
        latest: '0.119.2',
        command: 'npm install --global @agentclientprotocol/claude-agent-acp@0.119.2',
        path: '/synthetic/bin/claude-agent-acp',
      };
      const lines = agentsReport([claude], [host], host, [update]);
      const line = lines.find((entry) => entry.startsWith('update available'));
      expect(line).toBe(
        'update available: claude adapter 0.118.1 → 0.119.2 (lotsman agents --update claude, or: ' +
          'npm install --global @agentclientprotocol/claude-agent-acp@0.119.2)',
      );
      expect(agentsReport([claude], [host], host).some((entry) => entry.startsWith('update'))).toBe(false);
    });

    await it('lines up every column, whatever the length of the path', async () => {
      const long = { ...found('host'), path: '/synthetic/a/very/long/path/to/the/opencode' };
      const lines = agentsReport(LAUNCHERS, [long], long);
      const header = lines[0]!;
      const row = lines[1]!;
      for (const word of ['PROGRAM', 'SOURCE', 'STATE', 'COMMAND']) {
        const column = header.indexOf(word);
        expect(row[column - 1]).toBe(' ');
        expect(row[column]).not.toBe(' ');
      }
      expect(row.indexOf(long.path)).toBe(header.indexOf('STATE'));
      expect(row.indexOf(launcher.args.join(' '), row.indexOf(long.path))).toBe(header.indexOf('COMMAND'));
    });

    await it('says none is available, and never "bundled", when nothing was found', async () => {
      const lines = agentsReport(LAUNCHERS, [found('none')], null);
      expect(lines[1]!.includes('not found')).toBe(true);
      expect(lines[1]!.includes('NOT FOUND')).toBe(true);
      expect(lines[1]!.includes('bundled')).toBe(false);
      expect(lines[lines.length - 1]!.startsWith('lotsman would use: none')).toBe(true);
    });
  });

  await describe('lotsman agents — the setting lines', async () => {
    await it('names the setting and where the file is', async () => {
      const lines = settingsReport(
        '/synthetic/config/lotsman/settings.json',
        { version: 1, agent: { id: 'opencode', source: 'bundled' } },
        null,
      );
      expect(lines).toStrictEqual([
        'setting: the bundled opencode',
        'settings file: /synthetic/config/lotsman/settings.json',
      ]);
    });

    await it('says "none" for no setting, and carries a file problem', async () => {
      const lines = settingsReport('/synthetic/s.json', { version: 1, agent: null }, 'bad — using defaults');
      expect(lines[0]).toBe('setting: none (host, else bundled)');
      expect(lines[2]).toBe('settings problem: bad — using defaults');
    });
  });
};
