/**
 * Can this device open a page, how fast, and for how much memory? For a phone, and for measuring anywhere:
 *
 *   gjsify workspace @lotsman/page build && gjsify workspace @lotsman/page build:check
 *   gjs -m lotsman-page-check.gjs.mjs          # with lotsman-page-viewer.gjs.mjs beside it; about 30 s
 *   gjs -m lotsman-page-check.gjs.mjs hand     # a page to try with the hand, for at most 90 s
 *
 * **It prints numbers and yes or no, and nothing else**: no path, no name, no text of an error. It needs no agent, no
 * login and no network, writes no file, and everything it starts is gone when it ends, also when it is killed.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  bwrapArgv,
  displaySocket,
  isSmallScreen,
  openPage,
  outerEnv,
  pageScopeArgv,
  type PageProcess,
  type PageReport,
} from '@lotsman/page';

import { FORM, HAND, table, type Told } from './check-pages.ts';

const env = { ...process.env };
const viewer = join(dirname(fileURLToPath(import.meta.url)), 'lotsman-page-viewer.gjs.mjs');
const nothing = ['/usr/bin/true'];
const MIB = 1024 ** 2;

const say = (what: string, value: string | number | boolean | null): void =>
  console.log(
    `${what}: ${value === null ? '-' : typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`,
  );
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
const run = (argv: readonly string[], given = outerEnv(env)): { ok: boolean; out: string } => {
  const done = spawnSync(argv[0]!, argv.slice(1), { env: given, encoding: 'utf8', timeout: 10_000 });
  return { ok: done.status === 0, out: done.stdout ?? '' };
};
const version = (text: string): string | null => /\d+(\.\d+)+|\d+/.exec(text)?.[0] ?? null;
/** `yes 1.2.3`: nothing of what a program says but its version. */
const has = (what: string, { ok, out }: { ok: boolean; out: string }): boolean => {
  say(what, ok ? `yes ${version(out) ?? ''}`.trim() : 'no');
  return ok;
};

/** Over ssh nobody says where the screen is. */
function findDisplay(): void {
  const dir = env['XDG_RUNTIME_DIR'];
  if (env['WAYLAND_DISPLAY'] || !dir || !existsSync(dir)) return;
  const name = readdirSync(dir).find((one) => /^wayland-\d+$/.test(one));
  if (name) env['WAYLAND_DISPLAY'] = name;
}

const meminfo = (key: string): number | null => {
  const kib = new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(read('/proc/meminfo'))?.[1];
  return kib === undefined ? null : Math.round(Number(kib) / 1024);
};

/** A number of the group a page's processes are in. */
function group(page: PageProcess, file: string): number | null {
  const path = /^0::(.*)$/m.exec(read(`/proc/${page.pid}/cgroup`))?.[1];
  const value =
    path && page.unit && path.endsWith(`/${page.unit}`) ? read(`/sys/fs/cgroup${path}/${file}`) : '';
  return /^\d+/.test(value) ? Number.parseInt(value, 10) : null;
}
const inMb = (bytes: number | null): number | null => (bytes === null ? null : Math.round(bytes / MIB));

interface Seen {
  readonly why: string;
  readonly problem: string | null;
  readonly shownMs: number | null;
  readonly loadedMs: number | null;
  readonly closedMs: number;
  readonly nowMb: number | null;
  readonly peakMb: number | null;
  readonly limitMb: number | null;
  readonly tasks: number | null;
  readonly told: Told;
}

async function show(html: string, stayMs: number, untilClosed = false): Promise<Seen> {
  const began = Date.now();
  let shownMs: number | null = null;
  let loadedMs: number | null = null;
  let told: Told = {};
  let isOver = false;
  const onReport = (report: PageReport): void => {
    if (report.kind === 'shown') shownMs = Date.now() - began;
    if (report.kind === 'loaded') loadedMs = Date.now() - began;
    if (report.kind === 'data') told = { ...told, ...(report.data as Told) };
  };
  const page = openPage({
    viewer,
    env,
    // Lotsman's own id: a shell may look up in its desktop entry how the keyboard and the window share the screen.
    page: {
      html,
      title: 'Check',
      madeBy: 'Lotsman',
      theme: 'light',
      back: 'Back',
      appId: 'eu.jumplink.Lotsman',
    },
    onReport,
  });
  const ended = page.ended.then((end) => {
    isOver = true;
    return end;
  });
  while (loadedMs === null && !isOver && Date.now() - began < 35_000) await sleep(20);
  for (const end = Date.now() + stayMs; !isOver && Date.now() < end;) await sleep(untilClosed ? 200 : 50);
  const numbers = {
    nowMb: inMb(group(page, 'memory.current')),
    peakMb: inMb(group(page, 'memory.peak')),
    limitMb: inMb(group(page, 'memory.max')),
    tasks: group(page, 'pids.current'),
  };
  const closing = Date.now();
  page.close();
  const end = await ended;
  return {
    why: end.why,
    problem: end.why === 'no-page' ? end.problem : null,
    shownMs,
    loadedMs,
    closedMs: Date.now() - closing,
    ...numbers,
    told,
  };
}

function parts(): void {
  const bwrap = has('bubblewrap', run(['bwrap', '--version']));
  const box = {
    bwrap: '/usr/bin/bwrap',
    display: displaySocket(env) ?? '/nonexistent',
    runtimeDir: env['XDG_RUNTIME_DIR'] ?? '/nonexistent',
    viewer,
  };
  const bare = ['bwrap', '--unshare-all', '--ro-bind', '/', '/'];
  say('user namespace', bwrap && run([...bare, ...nothing]).ok);
  say(
    'a second one inside',
    bwrap && run([...bare, '--proc', '/proc', '--dev', '/dev', ...bare, ...nothing]).ok,
  );
  const scope = { unit: `lotsman-page-check-${process.pid}.scope`, owner: null };
  say('scope with a memory limit', run(pageScopeArgv(nothing, scope)).ok);
  const look =
    "imports.gi.versions.WebKit='6.0';const W=imports.gi.WebKit;" +
    'print([W.get_major_version(),W.get_minor_version(),W.get_micro_version()].join("."))';
  has('WebKitGTK 6', run(['gjs', '-c', look]));
  has('GJS', run(['gjs', '--version']));
  const display = displaySocket(env);
  say('Wayland', display !== null && existsSync(display));
  say('the viewer is beside this file', existsSync(viewer));
  say('the whole box', run(bwrapArgv(box, nothing)).ok);
  say('memory MB', meminfo('MemTotal'));
  say('memory free for use MB', meminfo('MemAvailable'));
}

function numbers(name: string, seen: Seen): void {
  const opens = seen.loadedMs !== null;
  say(`${name}: opens`, opens);
  if (!opens) {
    // Our own word for it, one of a fixed list.
    say(`${name}: missing`, seen.problem ?? seen.why);
    return;
  }
  say(`${name}: ms to the window`, seen.shownMs);
  say(`${name}: ms until loaded`, seen.loadedMs);
  say(`${name}: ms to close`, seen.closedMs);
  say(`${name}: MB`, seen.nowMb);
  say(`${name}: MB at most`, seen.peakMb);
  say(`${name}: MB allowed`, seen.limitMb);
  say(`${name}: processes and threads`, seen.tasks);
  say(`${name}: pictures a second while it scrolls`, seen.told.frames ?? null);
}

findDisplay();
if (process.argv[2] === 'hand') {
  const { loadedMs, why, told } = await show(HAND, 90_000, true);
  say('opens', loadedMs !== null);
  say('touches', told.touches ?? 0);
  say('scrolled with the finger, px', told.scrolled ?? 0);
  say('height before, px', told.tallest ?? null);
  say('lowest height, px', told.lowest ?? null);
  say('letters typed', told.letters ?? 0);
  say('the field stayed in sight', told.inSight ?? null);
  say('closed by you', why === 'closed');
} else {
  parts();
  const first = await show(FORM, 2500);
  numbers('form, first time', first);
  if (first.loadedMs !== null) {
    const { width = 0, height = 0, ratio = 0 } = first.told;
    say('page px', `${width} x ${height}`);
    say('scale', ratio);
    say('small screen', isSmallScreen({ width, height }));
    numbers('form, second time', await show(FORM, 2500));
    numbers('table of 2 MB', await show(table(), 4000));
  }
  say('memory free for use at the end MB', meminfo('MemAvailable'));
  const units = run([
    'systemctl',
    '--user',
    'list-units',
    '--plain',
    '--no-legend',
    `lotsman-page-${process.pid}-*`,
  ]);
  say('nothing left running', units.ok && units.out.trim() === '');
}
process.exit(0);
