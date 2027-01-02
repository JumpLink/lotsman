/** Programs around the test, and what is left of them. */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

import {
  bwrapArgv,
  displaySocket,
  flatpakBoxArgv,
  flatpakEnv,
  openPage,
  outerEnv,
  type Box,
  type PageOptions,
  type PageProcess,
  type PageReport,
} from '@lotsman/page';

// `gjsify test` runs in the package's folder.
const root = process.cwd();
export const VIEWER = `${root}/dist/lotsman-page-viewer.gjs.mjs`;
export const OPEN_VIEW = `${root}/dist/tests/open-view.gjs.mjs`;
export const CALLER = `${root}/dist/tests/caller.gjs.mjs`;
export const OVER_WINDOW = `${root}/dist/tests/over-window.gjs.mjs`;
export const SHRINK_VIEW = `${root}/dist/tests/shrink-view.gjs.mjs`;
/** The viewer that asks for a WebKitGTK nobody has. Made by `scripts/test-flatpak.sh`; elsewhere the test makes it. */
export const NO_WEBKIT = `${root}/dist/tests/no-webkit.gjs.mjs`;
export const HOSTILE_PROGRAM = `${root}/tests/programs/hostile-program.js`;

export const page = (name: string): string => readFileSync(`${root}/tests/pages/${name}.html`, 'utf8');
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The same tests run in an installed Flatpak: `scripts/test-flatpak.sh`. */
export const IS_FLATPAK = existsSync('/.flatpak-info');

/** What a program that opens a box needs of the environment. */
export const boxEnv = (env = process.env): Record<string, string> =>
  (IS_FLATPAK ? flatpakEnv : outerEnv)(env);

/** The box as it is for a page, around `file`. */
export function boxAround(file: string): Box {
  return {
    bwrap: '/usr/bin/bwrap',
    display: displaySocket(process.env)!,
    runtimeDir: process.env['XDG_RUNTIME_DIR']!,
    viewer: file,
  };
}

/** A script of ours in the box of a page, without its limit. */
export const insideBox = (file: string, args: readonly string[] = []): string[] =>
  IS_FLATPAK
    ? flatpakBoxArgv(['/usr/bin/gjs', '-m', file, ...args], process.env)
    : bwrapArgv(boxAround(file), ['/usr/bin/gjs', '-m', '/page/viewer.mjs', ...args]);

export interface Opened {
  readonly page: PageProcess;
  readonly reports: PageReport[];
  /** The first report that fits, now or within `withinMs`; `null` when there is none. */
  until(fits: (report: PageReport) => boolean, withinMs?: number): Promise<PageReport | null>;
  /** The page's own message with that method. */
  said(method: string, withinMs?: number): Promise<{ params?: Record<string, unknown> } | null>;
}

export function open(html: string, more: Partial<PageOptions> = {}): Opened {
  const reports: PageReport[] = [];
  const opened = openPage({
    viewer: VIEWER,
    page: { html, title: 'A test page', madeBy: 'Made by a test', theme: 'light' },
    onReport: (report) => reports.push(report),
    ...more,
  });
  let isOver = false;
  void opened.ended.then(() => (isOver = true));
  const until: Opened['until'] = async (fits, withinMs = 20_000) => {
    const end = Date.now() + withinMs;
    for (;;) {
      const found = reports.find(fits);
      if (found) return found;
      if (isOver || Date.now() > end) return null;
      await sleep(20);
    }
  };
  return {
    page: opened,
    reports,
    until,
    async said(method, withinMs) {
      const isIt = (report: PageReport): boolean =>
        report.kind === 'data' && (report.data as { method?: unknown } | null)?.method === method;
      const found = await until(isIt, withinMs);
      return found?.kind === 'data' ? (found.data as { params?: Record<string, unknown> }) : null;
    },
  };
}

/** A program with JSON lines on stdout, for the runs without `openPage`. */
export function lines(argv: readonly string[], env: Record<string, string>) {
  const [program, ...args] = argv;
  const child: ChildProcessWithoutNullStreams = spawn(program!, args, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk));
  child.stdin.on('error', () => {});
  let isOver = false;
  child.on('exit', () => (isOver = true));
  return {
    child,
    errors: () => errors,
    said: (): Record<string, unknown>[] =>
      out
        .split('\n')
        .slice(0, -1)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            return [];
          }
        }),
    text: () => out,
    async until(done: () => boolean, withinMs = 20_000): Promise<boolean> {
      const end = Date.now() + withinMs;
      while (!done() && !isOver && Date.now() < end) await sleep(20);
      return done();
    },
  };
}

/**
 * What a program needs to be on the test's screen and nothing else. In a Flatpak without the bus: with it WebKit asks the
 * portal for boxes of its own, and here it is the page without any that counts.
 */
export const screenEnv = (): Record<string, string> => ({
  ...outerEnv(process.env),
  ...(IS_FLATPAK ? { DBUS_SESSION_BUS_ADDRESS: 'disabled:' } : {}),
  HOME: process.env['HOME'] ?? '/tmp',
  WAYLAND_DISPLAY: displaySocket(process.env)!,
  GDK_BACKEND: 'wayland',
  GSK_RENDERER: 'cairo',
  GTK_A11Y: 'none',
  GSETTINGS_BACKEND: 'memory',
  GIO_USE_VFS: 'local',
  GDK_DEBUG: 'no-portals',
});

/** The same for a program of the test's that opens a page. */
export const hostEnv = (): Record<string, string> => ({
  ...screenEnv(),
  ...boxEnv(),
  WAYLAND_DISPLAY: process.env['WAYLAND_DISPLAY']!,
});

/** Whether the scope is still there with somebody in it. */
export function isAlive(unit: string): boolean {
  const look = ['systemctl', '--user', 'show', unit, '--property=ActiveState'];
  const [program, ...args] = IS_FLATPAK ? ['flatpak-spawn', '--host', '--directory=/', ...look] : look;
  const shown = spawnSync(program!, args, { encoding: 'utf8', env: boxEnv() });
  // Nothing said is no answer: a page that nobody can look for must not pass for one that is gone.
  if (shown.status !== 0) throw new Error(`systemctl does not say how ${unit} is`);
  return /=(active|activating|deactivating)$/m.test(shown.stdout ?? '');
}

export async function isGone(unit: string, withinMs: number): Promise<boolean> {
  const end = Date.now() + withinMs;
  while (isAlive(unit)) {
    if (Date.now() > end) return false;
    await sleep(50);
  }
  return true;
}

/** The longest time this process did not get a turn while `during` ran, in ms. */
export async function longestGap(during: () => Promise<unknown>): Promise<number> {
  let last = Date.now();
  let longest = 0;
  const timer = setInterval(() => {
    longest = Math.max(longest, Date.now() - last);
    last = Date.now();
  }, 10);
  await during();
  clearInterval(timer);
  return Math.max(longest, Date.now() - last);
}
