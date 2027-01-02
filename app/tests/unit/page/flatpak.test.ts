/**
 * The box of a page inside a Flatpak (ADR 0066). Whether it holds is measured in an installed one:
 * `packages/page/scripts/test-flatpak.sh`.
 */

import { describe, expect, it } from '@gjsify/unit';
import { spawnSync } from 'node:child_process';

import {
  flatpakBoxArgv,
  flatpakEnv,
  guardArgv,
  instanceFrom,
  isInFlatpak,
  parseFromViewer,
  parseGuardLine,
} from '@lotsman/page';

const UNIT = 'app-flatpak-org.example.Host-42.scope';
const LIMIT = { memoryMax: 640 * 1024 ** 2, tasksMax: 256 };

export default async () => {
  await describe('the box of a page in a Flatpak', async () => {
    const env = { LANG: 'de_DE.UTF-8', HOME: '/home/somebody', API_TOKEN: 'synthetic', LC_ALL: '$(id)' };
    const argv = flatpakBoxArgv(['/usr/bin/gjs', '-m', '/app/bin/viewer.mjs'], env);

    await it('is a second instance without network, which ends with us', () => {
      expect(argv[0]).toBe('flatpak-spawn');
      for (const flag of ['--sandbox', '--no-network', '--watch-bus', '--directory=/'])
        expect(argv).toContain(flag);
      expect(argv.slice(-3)).toStrictEqual(['/usr/bin/gjs', '-m', '/app/bin/viewer.mjs']);
    });

    await it('gets the display and nothing else: no host, no bus, no file, no graphics card', () => {
      expect(argv.filter((one) => one.startsWith('--sandbox-'))).toStrictEqual([
        '--sandbox-flag=share-display',
      ]);
      expect(argv.some((one) => /^--(host|env|expose|forward|share-pids)/.test(one))).toBe(false);
    });

    await it('is told the language and nothing else of the person', () => {
      expect(argv).toContain('LANG=de_DE.UTF-8');
      expect(argv).toContain('HOME=/tmp');
      expect(argv.join(' ')).not.toContain('somebody');
      expect(argv.join(' ')).not.toContain('synthetic');
      expect(argv.join(' ')).not.toContain('$(id)');
      expect(argv.join(' ')).not.toContain('WEBKIT_DISABLE');
    });

    await it('clears the environment once more, whatever the portal had in its own', () => {
      const at = argv.indexOf('/bin/sh');
      const [shell, ...args] = [...argv.slice(at, -3), '/usr/bin/env'];
      const outside = {
        WAYLAND_DISPLAY: 'wayland-7',
        XDG_RUNTIME_DIR: '/run/user/1',
        API_TOKEN: 'synthetic',
      };
      const { stdout } = spawnSync(shell!, args, { env: outside, encoding: 'utf8' });
      expect(stdout).toContain('WAYLAND_DISPLAY=wayland-7');
      expect(stdout).toContain('XDG_RUNTIME_DIR=/run/user/1');
      expect(stdout).toContain('GSK_RENDERER=cairo');
      expect(stdout).not.toContain('API_TOKEN');
    });

    await it('needs the viewer where the second instance has it too', () => {
      expect(isInFlatpak('/app/bin/viewer.mjs')).toBe(true);
      expect(isInFlatpak('/home/somebody/viewer.mjs')).toBe(false);
    });

    await it('reaches the portal, and hands on no key of the environment', () => {
      const given = { PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x', API_TOKEN: 'synthetic' };
      expect(flatpakEnv(given)).toStrictEqual({ PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x' });
    });
  });

  await describe('the limit of a page in a Flatpak', async () => {
    await it('is set by a helper on the host, whose words are arguments and no part of a script', () => {
      const argv = guardArgv('42', LIMIT, 'guard-1.scope');
      expect(argv.slice(0, 5)).toStrictEqual(['flatpak-spawn', '--host', '--directory=/', '/bin/sh', '-c']);
      expect(argv.slice(6, 11)).toStrictEqual(['sh', '42', '671088640', '256', 'guard-1.scope']);
      for (const script of [argv[5]!, argv[11]!])
        expect(spawnSync('/bin/sh', ['-n', '-c', script], { encoding: 'utf8' }).status).toBe(0);
    });

    await it('is only there when the kernel has said so', () => {
      expect(parseGuardLine(`limit 671088640 0 256 ${UNIT}`)).toStrictEqual({
        limit: { memoryMax: 671088640, swapMax: 0, tasksMax: 256 },
        unit: UNIT,
      });
      for (const line of [
        `limit max 0 256 ${UNIT}`,
        `limit 671088640 max 256 ${UNIT}`,
        `limit 671088640 0 max ${UNIT}`,
        `limit 671088640 0 256 ${UNIT} more`,
        'limit 671088640 0 256 session-1.scope',
        'limit   ',
        '',
      ])
        expect(parseGuardLine(line)).toBe(null);
    });

    await it('ends with the reason', () => {
      expect(parseGuardLine('end oom-kill')).toStrictEqual({ result: 'oom-kill' });
      expect(parseGuardLine('end ')).toBe(null);
    });

    await it('belongs to the instance the viewer names', () => {
      expect(instanceFrom('[Application]\nname=org.example.Host\n\n[Instance]\ninstance-id=42\n')).toBe('42');
      expect(instanceFrom('[Instance]\ninstance-id=../../x\n')).toBe(null);
      const ready = (instance: unknown) => parseFromViewer(JSON.stringify({ event: 'ready', instance }));
      expect(ready('42')).toStrictEqual({ event: 'ready', instance: '42' });
      for (const wrong of ['../x', '', '4 2', 42, '1'.repeat(21)])
        expect(ready(wrong)).toStrictEqual({ event: 'ready' });
    });
  });
};
