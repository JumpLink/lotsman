/**
 * `lotsman listen` under systemd and the person's shell PATH. The shell cases run a real `/bin/sh` with a
 * fake HOME, on both runtimes, because the failure was a PATH nobody's rc had touched.
 */

import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { adoptShellPath, mergePath, readShellPath, which } from '@lotsman/core';

const NOT_SANDBOXED = { flatpakInfoExists: false };

function withHome(run: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'lotsman-shell-path-'));
  try {
    run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** A home whose rc puts `<home>/agents` on PATH, with an executable `fake-agent` in it. */
function homeWithAgent(home: string, rc: string, banner = false): string {
  const bin = join(home, 'agents');
  mkdirSync(bin);
  const program = join(bin, 'fake-agent');
  writeFileSync(program, '#!/bin/sh\necho agent\n');
  chmodSync(program, 0o755);
  writeFileSync(join(home, rc), `${banner ? 'echo welcome\n' : ''}export PATH="${bin}:$PATH"\n`);
  return bin;
}

function serviceEnv(home: string, shell: string): NodeJS.ProcessEnv {
  return { HOME: home, SHELL: shell, PATH: '/usr/local/bin:/usr/bin:/bin' };
}

export default async () => {
  await describe('mergePath', async () => {
    await it("puts the shell's entries first and keeps the rest of the current PATH", async () => {
      expect(mergePath('/a:/usr/bin', '/shim:/usr/bin')).toBe('/a:/usr/bin:/shim');
    });
    await it('drops empty entries, which would mean the working directory', async () => {
      expect(mergePath('/a::/b', ':/c:')).toBe('/a:/b:/c');
    });
  });

  await describe('readShellPath / adoptShellPath', async () => {
    await it('finds an agent the bash rc put on PATH, as a systemd service could not', async () => {
      withHome((home) => {
        const bin = homeWithAgent(home, '.bashrc', true);
        const env = serviceEnv(home, '/bin/bash');
        expect(which('fake-agent', env, NOT_SANDBOXED)).toBeNull();
        expect(adoptShellPath(env, NOT_SANDBOXED, 'linux')).toBe(true);
        expect((env['PATH'] ?? '').split(':')).toContain(bin);
        expect(which('fake-agent', env, NOT_SANDBOXED)).toBe(join(bin, 'fake-agent'));
      });
    });
    await it('reads a zsh rc too, when zsh is installed', async () => {
      const zsh = ['/usr/bin/zsh', '/bin/zsh'].find((path) => existsSync(path));
      if (!zsh) return;
      withHome((home) => {
        const bin = homeWithAgent(home, '.zshrc');
        expect((readShellPath(serviceEnv(home, zsh)) ?? '').split(':')).toContain(bin);
      });
    });
    await it('keeps the entries the service was given', async () => {
      withHome((home) => {
        homeWithAgent(home, '.bashrc');
        const env = { ...serviceEnv(home, '/bin/bash'), PATH: '/opt/shim:/usr/bin' };
        adoptShellPath(env, NOT_SANDBOXED, 'linux');
        expect((env['PATH'] ?? '').split(':')).toContain('/opt/shim');
      });
    });
    await it('changes nothing inside a Flatpak, where the host shell is asked per start', async () => {
      withHome((home) => {
        homeWithAgent(home, '.bashrc');
        const env = serviceEnv(home, '/bin/bash');
        expect(adoptShellPath(env, { flatpakInfoExists: true }, 'linux')).toBe(false);
        expect(env['PATH']).toBe('/usr/local/bin:/usr/bin:/bin');
      });
    });
  });
};
