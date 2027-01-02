/** The command line that shuts a page in (ADR 0066). Whether it holds is measured in `packages/page/tests`. */

import { describe, expect, it } from '@gjsify/unit';

import {
  bwrapArgv,
  displaySocket,
  localeVariables,
  memoryLimitFrom,
  outerEnv,
  isSmallScreen,
  PAGE_MEMORY_MAX,
  PAGE_MEMORY_MIN,
  pageMemoryMax,
  pageScopeArgv,
  viewerArgv,
  type Box,
} from '@lotsman/page';

const BOX: Box = {
  bwrap: '/usr/bin/bwrap',
  display: '/run/user/1000/wayland-7',
  runtimeDir: '/run/user/1000',
  viewer: '/opt/app/viewer.mjs',
  env: { LANG: 'de_DE.UTF-8', HOME: '/home/somebody', API_TOKEN: 'synthetic', LC_ALL: '$(id)' },
};
const SCOPE = { unit: 'page-1.scope', owner: 'app-x\\x2dy.scope' };

/** Every `flag a b` in `argv`. */
const pairs = (argv: readonly string[], flag: string): string[] =>
  argv.flatMap((one, at) => (one === flag ? [`${argv[at + 1]} ${argv[at + 2]}`] : []));

export default async () => {
  await describe('the box of a page', async () => {
    const argv = viewerArgv(BOX, SCOPE);

    await it('is the scope, then bubblewrap, then the viewer, without a shell or a way around', () => {
      expect(argv.slice(0, 4)).toStrictEqual(['systemd-run', '--user', '--scope', '--quiet']);
      const [inner, viewer] = [argv.indexOf('--') + 1, argv.lastIndexOf('--') + 1];
      expect(argv[inner]).toBe('/usr/bin/bwrap');
      expect(argv.slice(viewer)).toStrictEqual(['/usr/bin/gjs', '-m', '/page/viewer.mjs']);
      expect(argv.includes('sh')).toBe(false);
    });

    await it('has no network, no environment, and dies with its host', () => {
      for (const flag of ['--unshare-all', '--clearenv', '--die-with-parent', '--new-session'])
        expect(argv).toContain(flag);
      expect(argv.some((one) => one.startsWith('--share'))).toBe(false);
    });

    await it('sees the system, its own file and the display, all to read only', () => {
      expect(pairs(argv, '--ro-bind')).toStrictEqual([
        '/usr /usr',
        '/opt/app/viewer.mjs /page/viewer.mjs',
        '/run/user/1000/wayland-7 /run/user/1000/wayland-0',
      ]);
      expect(pairs(argv, '--ro-bind-try').every((one) => one.startsWith('/etc/'))).toBe(true);
      expect(argv.some((one) => /^--(dev-)?bind/.test(one))).toBe(false);
    });

    await it('is told the language and nothing else of the person', () => {
      const set = pairs(argv, '--setenv');
      expect(set).toContain('LANG de_DE.UTF-8');
      expect(set).toContain('HOME /tmp');
      expect(argv.join(' ')).not.toContain('somebody');
      expect(argv.join(' ')).not.toContain('synthetic');
      expect(localeVariables({ LANG: 'C', LC_ALL: '$(id)', PATH: '/x' })).toStrictEqual({ LANG: 'C' });
    });

    await it('never turns the sandbox of WebKit off', () => {
      expect(argv.join(' ')).not.toContain('WEBKIT_DISABLE');
    });

    await it('has the limits of a page, which can be lowered and not raised', () => {
      expect(argv).toContain(`--property=MemoryMax=${1024 ** 3}`);
      expect(argv).toContain('--property=MemorySwapMax=0');
      expect(argv).toContain('--property=OOMPolicy=kill');
      expect(argv).toContain('--property=BindsTo=app-x\\\\x2dy.scope');
      expect(argv.some((one) => one.startsWith('--slice'))).toBe(false);
      const limit = (memoryMax: number) =>
        pageScopeArgv(['true'], { ...SCOPE, memoryMax }).find((one) => one.includes('MemoryMax'));
      expect(limit(1000)).toBe('--property=MemoryMax=1000');
      expect(limit(PAGE_MEMORY_MAX * 2)).toBe(`--property=MemoryMax=${PAGE_MEMORY_MAX}`);
      expect(pageScopeArgv(['true'], { ...SCOPE, slice: 'x.slice' })).toContain('--slice=x.slice');
    });

    await it('goes around any program', () => {
      expect(bwrapArgv(BOX, ['/usr/bin/true']).slice(-2)).toStrictEqual(['--', '/usr/bin/true']);
    });
  });

  await describe('around the box', async () => {
    await it('finds the display, and none under X11', () => {
      const dir = { XDG_RUNTIME_DIR: '/run/user/1' };
      expect(displaySocket({ ...dir, WAYLAND_DISPLAY: 'wayland-0' })).toBe('/run/user/1/wayland-0');
      expect(displaySocket({ ...dir, WAYLAND_DISPLAY: '/tmp/w' })).toBe('/tmp/w');
      expect(displaySocket({ ...dir, DISPLAY: ':0' })).toBe(null);
      expect(displaySocket({ WAYLAND_DISPLAY: 'wayland-0' })).toBe(null);
    });

    await it('gives systemd-run what it needs, without the bus of the program', () => {
      const env = {
        PATH: '/usr/bin',
        XDG_RUNTIME_DIR: '/run/user/1',
        DBUS_SESSION_BUS_ADDRESS: 'x',
        KEY: 'y',
      };
      expect(outerEnv(env)).toStrictEqual({ PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1' });
    });

    await it('reads the limit back, and takes no limit for none', () => {
      expect(memoryLimitFrom('1073741824\n')).toBe(1024 ** 3);
      expect(memoryLimitFrom('max\n')).toBe(null);
      expect(memoryLimitFrom('')).toBe(null);
    });

    await it('gives a page an eighth of the memory, between what one needs and 1 GB', () => {
      const GIB = 1024 ** 3;
      expect(pageMemoryMax(6 * GIB)).toBe(768 * 1024 ** 2);
      for (const total of [8, 16, 64]) expect(pageMemoryMax(total * GIB)).toBe(PAGE_MEMORY_MAX);
      for (const total of [0, 2, 4]) expect(pageMemoryMax(total * GIB)).toBe(PAGE_MEMORY_MIN);
      // What the kernel names is a little less than what was sold, and a limit is a whole number of MB.
      expect(pageMemoryMax(5.6 * GIB) % 1024 ** 2).toBe(0);
    });
  });

  await describe('a small screen', async () => {
    await it('is a phone, also on its side, and no tablet', () => {
      for (const [width, height] of [
        [360, 740],
        [740, 360],
        [480, 1000],
      ] as const)
        expect(isSmallScreen({ width, height })).toBe(true);
      for (const [width, height] of [
        [600, 1024],
        [1280, 800],
        [1920, 1080],
      ] as const)
        expect(isSmallScreen({ width, height })).toBe(false);
    });
  });
};
