/**
 * The argv that shuts a page process in: a systemd scope with a memory limit around bubblewrap around `gjs`.
 * Pure but for reading the environment. `box`: `scope` (limit only), `bwrap` (both) or `flatpak`.
 */
import GLib from 'gi://GLib';

const env = (name) => GLib.getenv(name);
export const LIMIT_MB = 1024;

let count = 0;
export function scopeName() {
  count += 1;
  return `page-probe-${GLib.get_monotonic_time()}-${count}.scope`;
}

/** ADR 0047's flags, with the 1 GB every page gets here. No swap: the limit is the limit. */
function scopeArgv(unit, limitMb, oomPolicy) {
  return [
    'systemd-run',
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    '--expand-environment=no',
    `--unit=${unit}`,
    `--property=MemoryMax=${limitMb}M`,
    '--property=MemorySwapMax=0',
    '--property=TasksMax=256',
    `--property=OOMPolicy=${oomPolicy}`,
    '--',
  ];
}

/**
 * Nothing of the person is in here: no home, no session bus, no runtime directory, no environment, no network.
 * What stays is /usr (read only), a private /tmp and ONE socket, the display.
 */
function bwrapArgv({ probeDir, display, waylandFd, gpu, nestedSandbox }) {
  const uid = new Array(...GLib.get_user_runtime_dir().split('/')).pop();
  const run = `/run/user/${uid}`;
  const argv = ['bwrap', '--unshare-all', '--die-with-parent', '--new-session', '--clearenv'];
  argv.push('--ro-bind', '/usr', '/usr');
  for (const dir of ['bin', 'sbin', 'lib', 'lib64']) argv.push('--symlink', `usr/${dir}`, `/${dir}`);
  for (const file of ['/etc/fonts', '/etc/ld.so.cache', '/etc/alternatives'])
    argv.push('--ro-bind-try', file, file);
  argv.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--perms', '0700', '--dir', run);
  if (gpu) argv.push('--dev-bind-try', '/dev/dri', '/dev/dri', '--ro-bind-try', '/sys', '/sys');
  // WebKit's own sandbox inside ours binds these and fails without them. Empty is enough.
  else for (const dir of ['block', 'bus', 'class', 'dev', 'devices']) argv.push('--dir', `/sys/${dir}`);
  argv.push('--ro-bind', probeDir, '/page-process');
  const set = {
    PATH: '/usr/bin',
    HOME: '/tmp',
    XDG_RUNTIME_DIR: run,
    LANG: env('LANG') ?? 'C.UTF-8',
    GDK_BACKEND: 'wayland',
    GTK_A11Y: 'none',
    GSETTINGS_BACKEND: 'memory',
    GIO_USE_VFS: 'local',
    // No portal and no bus: GTK would otherwise wait for a settings portal that is not there.
    GDK_DEBUG: 'no-portals',
    ...(gpu ? {} : { GSK_RENDERER: 'cairo' }),
    ...(nestedSandbox ? {} : { WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1' }),
  };
  if (waylandFd !== undefined) set.WAYLAND_SOCKET = String(waylandFd);
  else {
    argv.push('--ro-bind', display, `${run}/wayland-0`);
    set.WAYLAND_DISPLAY = 'wayland-0';
  }
  for (const [name, value] of Object.entries(set)) argv.push('--setenv', name, value);
  argv.push('--chdir', '/tmp', '--');
  return argv;
}

/**
 * Inside a Flatpak: the portal starts a second sandbox of the same app, without its rights. No bubblewrap of
 * ours, and no scope: the limit has to come from elsewhere (README).
 */
function flatpakArgv({ gpu }) {
  return [
    'flatpak-spawn',
    '--sandbox',
    '--no-network',
    '--directory=/', // ours does not exist in there
    '--watch-bus', // ends the page when we end
    '--clear-env',
    '--sandbox-flag=share-display',
    ...(gpu ? ['--sandbox-flag=share-gpu'] : ['--env=GSK_RENDERER=cairo']),
    '--env=GTK_A11Y=none',
    '--env=GDK_DEBUG=no-portals',
    '--env=PATH=/app/bin:/usr/bin',
    'gjs',
    '-m',
    '/app/page-process/viewer.js',
  ];
}

export function pageArgv(options) {
  const { box = 'bwrap', probeDir, unit, limitMb = LIMIT_MB, oomPolicy = 'kill', gpu = false } = options;
  const { waylandFd, nestedSandbox = true } = options;
  if (box === 'flatpak') return flatpakArgv({ gpu });
  const name = options.display ?? env('WAYLAND_DISPLAY');
  const display = name.startsWith('/') ? name : `${GLib.get_user_runtime_dir()}/${name}`;
  const scope = scopeArgv(unit, Math.min(limitMb, LIMIT_MB), oomPolicy);
  if (box === 'bwrap')
    return [
      ...scope,
      ...bwrapArgv({ probeDir, display, waylandFd, gpu, nestedSandbox }),
      '/usr/bin/gjs',
      '-m',
      '/page-process/viewer.js',
    ];
  // The bus of the headless helper, not the one `systemd-run` needed.
  const vars = [`DBUS_SESSION_BUS_ADDRESS=${env('DBUS_SESSION_BUS_ADDRESS')}`];
  vars.push(waylandFd === undefined ? `WAYLAND_DISPLAY=${display}` : `WAYLAND_SOCKET=${waylandFd}`);
  if (!gpu) vars.push('GSK_RENDERER=cairo');
  return [...scope, 'env', ...vars, 'gjs', '-m', `${probeDir}/viewer.js`];
}
