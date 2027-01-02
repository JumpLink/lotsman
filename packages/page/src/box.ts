/**
 * The command line that shuts a viewer in: a scope with a memory limit around bubblewrap around GJS. Pure: whoever
 * starts it looks up the paths. Inside a Flatpak there is another one (`flatpak.ts`).
 *
 * **There is no weaker form of it.** Each part fails when it cannot do its work, and then nothing after it starts: no
 * `--unshare-…-try` for what counts, no fallback without the scope, no setting.
 */

import { strictScopeArgv } from '@lotsman/core';

import { PAGE_MEMORY_MAX, PAGE_TASKS_MAX } from './limits.ts';

/** Where the viewer's file is inside. The only file in there that is not the system's. */
const VIEWER_INSIDE = '/page/viewer.mjs';

export const GJS = '/usr/bin/gjs';

export interface Box {
  /** bubblewrap, as a full path. */
  readonly bwrap: string;
  /** The compositor's socket, as a full path. */
  readonly display: string;
  /** The person's runtime directory. Only its name is used: inside it is an empty folder with one socket. */
  readonly runtimeDir: string;
  /** The bundle of `viewer/main.ts`, as a full path without links in it. */
  readonly viewer: string;
  /** The person's language, for the words GTK brings itself. Looked at, see `localeVariables`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The variables that name a language, when they look like one. All others stay outside. */
export function localeVariables(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of ['LANG', 'LANGUAGE', 'LC_ALL', 'LC_MESSAGES']) {
    const value = env[name];
    if (value !== undefined && /^[\w.@:-]{1,64}$/.test(value)) kept[name] = value;
  }
  return kept;
}

/** The environment of a viewer, whatever box it is in, but for the two names of the display. */
export function insideVariables(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return {
    PATH: '/usr/bin',
    HOME: '/tmp',
    LANG: 'C.UTF-8',
    ...localeVariables(env),
    GDK_BACKEND: 'wayland',
    // Drawn by the processor: the graphics card would need /dev/dri and /sys, and starts more slowly (ADR 0066).
    GSK_RENDERER: 'cairo',
    // What is not in here, GTK would look for and wait for: accessibility, dconf, gvfs, the settings portal.
    GTK_A11Y: 'none',
    GSETTINGS_BACKEND: 'memory',
    GIO_USE_VFS: 'local',
    GDK_DEBUG: 'no-portals',
  };
}

/**
 * Nothing of the person is in here: no home, no session bus, no accessibility bus, no environment, no network. What
 * stays is `/usr` to read, an empty `/tmp` in memory and one socket, the display.
 */
export function bwrapArgv(box: Box, inside: readonly string[]): string[] {
  const argv = [box.bwrap, '--unshare-all', '--die-with-parent', '--new-session', '--clearenv'];
  argv.push('--hostname', 'page');
  argv.push('--ro-bind', '/usr', '/usr');
  for (const dir of ['bin', 'sbin', 'lib', 'lib64']) argv.push('--symlink', `usr/${dir}`, `/${dir}`);
  for (const file of ['/etc/fonts', '/etc/ld.so.cache', '/etc/alternatives'])
    argv.push('--ro-bind-try', file, file);
  argv.push(
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--perms',
    '0700',
    '--dir',
    box.runtimeDir,
  );
  // WebKit's own sandbox, inside this one, binds these and fails without them. Empty is enough.
  for (const dir of ['block', 'bus', 'class', 'dev', 'devices']) argv.push('--dir', `/sys/${dir}`);
  argv.push('--ro-bind', box.viewer, VIEWER_INSIDE);
  argv.push('--ro-bind', box.display, `${box.runtimeDir}/wayland-0`);
  const set = {
    XDG_RUNTIME_DIR: box.runtimeDir,
    WAYLAND_DISPLAY: 'wayland-0',
    ...insideVariables(box.env ?? {}),
  };
  for (const [name, value] of Object.entries(set)) argv.push('--setenv', name, value);
  return [...argv, '--chdir', '/tmp', '--', ...inside];
}

export interface PageScope {
  readonly unit: string;
  readonly slice?: string;
  readonly owner: string | null;
  /** Less than `PAGE_MEMORY_MAX`; more is not to be had. */
  readonly memoryMax?: number;
}

/** `argv` under the limits of a page (ADR 0047), or not at all. */
export function pageScopeArgv(argv: readonly string[], scope: PageScope): string[] {
  const { unit, slice, owner, memoryMax = PAGE_MEMORY_MAX } = scope;
  return strictScopeArgv(argv, {
    unit,
    owner,
    description: 'Lotsman page',
    ...(slice === undefined ? {} : { slice }),
    limit: { memoryMax: Math.min(memoryMax, PAGE_MEMORY_MAX), swapMax: 0, tasksMax: PAGE_TASKS_MAX },
  });
}

/** The whole command line of a viewer. */
export function viewerArgv(box: Box, scope: PageScope): string[] {
  return pageScopeArgv(bwrapArgv(box, [GJS, '-m', VIEWER_INSIDE]), scope);
}

/**
 * The environment for `systemd-run`, which has to find the person's user manager. bubblewrap clears it once more. The
 * bus is left out: where a program runs on a bus of its own, that one has no user manager.
 */
export function outerEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of ['PATH', 'XDG_RUNTIME_DIR']) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}

/** The compositor's socket from the environment, or `null` where there is none. */
export function displaySocket(env: Readonly<Record<string, string | undefined>>): string | null {
  const name = env['WAYLAND_DISPLAY'];
  if (!name) return null;
  if (name.startsWith('/')) return name;
  const dir = env['XDG_RUNTIME_DIR'];
  return dir ? `${dir}/${name}` : null;
}

/** The limit in the text of a group's `memory.max`, or `null`. `max` is none. */
export function memoryLimitFrom(shown: string): number | null {
  const value = shown.trim();
  return /^\d+$/.test(value) ? Number(value) : null;
}
