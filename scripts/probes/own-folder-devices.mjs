#!/usr/bin/env node
/**
 * *Own Working Folder* on a paired device, and one that somebody removed (ADR 0060, points 20 and 24): two throwaway homes
 * with a repository and a real `lotsman listen` each, paired with each other, and the real window of the first. The
 * window's part is `app/tests/probes/own-folder-devices.ts`.
 *
 *   gjsify workspace lotsman-cli build
 *   ./node_modules/.bin/gjsify build app/tests/probes/own-folder-devices.ts --app gjs --profile development \
 *     --outfile app/dist/probe-own-folder-devices.gjs.mjs
 *   <werkstatt>/scripts/headless-run --size 360x720 -- unshare -Urnpf --mount-proc node scripts/probes/own-folder-devices.mjs
 *
 * `unshare -Urnpf --mount-proc` gives the two a network of their own, so that no device outside hears of them; the probe refuses to
 * run in one with a way out. And processes of their own: those outside could not be read, and what cannot be read keeps a
 * folder. An hour is two seconds.
 *
 * `PROBE_SHOT=<prefix>` saves pictures (in German). `PROBE_THERE=<bundle>` is the other device's `listen`, for one from
 * before the switch together with `PROBE_OLDER=1`. Exits 1 on a failed check.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.HEADLESS_RUN_LIB) {
  console.error('run it under headless-run');
  process.exit(2);
}
execFileSync('ip', ['link', 'set', 'lo', 'up']);
if (
  Object.values(networkInterfaces())
    .flat()
    .some((one) => !one.internal)
) {
  console.error('run it under unshare -Urnpf --mount-proc');
  process.exit(2);
}
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = join(ROOT, 'app/dist/lotsman.gjs.mjs');
const root = mkdtempSync(join(tmpdir(), 'lotsman-own-devices-'));
const outer = Object.entries(process.env).filter(([key]) => !/^(LOTSMAN|KURIER|GIT)_/.test(key));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failed += 1;
};
async function until(what, look, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const found = look();
    if (found) return found;
  }
  throw new Error(`waited ${ms / 1000} s in vain: ${what}`);
}

/** One device: a home, a repository with a remote, and what runs in it. */
function device(name, setup) {
  const at = (...parts) => join(root, name, ...parts);
  for (const dir of ['bin', 'run', 'work/example', 'config/lotsman-devel', 'data', 'state', 'cache'])
    mkdirSync(at(dir), { recursive: true, mode: 0o700 });
  const write = (file, text, mode = 0o600) => {
    writeFileSync(at(file), text, { mode });
    chmodSync(at(file), mode);
  };
  const config = (file, value) =>
    write(`config/lotsman-devel/${file}`, JSON.stringify({ version: 1, ...value }));
  config('users.json', { users: [{ id: 'me', addresses: [] }] });
  config('profiles.json', { profiles: [{ id: 'public', data: 'public' }] });
  const repository = at('work/example');
  config('settings.json', setup ? { folderSetup: { [join(repository, '.git')]: setup } } : {});
  write(
    'bin/opencode',
    `#!/bin/sh\n[ "$1" = acp ] || exit 1\nexec node "${ROOT}/scripts/stand-in-agent.mjs"\n`,
    0o755,
  );
  const env = {
    ...Object.fromEntries(outer),
    HOME: at(),
    SHELL: '/bin/sh',
    PATH: `${at('bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
    XDG_RUNTIME_DIR: at('run'),
    XDG_CONFIG_HOME: at('config'),
    XDG_DATA_HOME: at('data'),
    XDG_STATE_HOME: at('state'),
    XDG_CACHE_HOME: at('cache'),
    WAYLAND_DISPLAY: join(process.env.XDG_RUNTIME_DIR, process.env.WAYLAND_DISPLAY),
    LANGUAGE: 'de',
    GSK_RENDERER: 'cairo',
    GIO_USE_VFS: 'local',
    GTK_USE_PORTAL: '0',
    GDK_DEBUG: 'no-portals',
    GJSIFY_LOCALE_DIR: join(ROOT, 'app/dist/locale'),
    LOTSMAN_PROFILE: 'development',
    LOTSMAN_DATA_DIR: at('data/lotsman-devel'),
    LOTSMAN_FOLDER_HOUR_MS: '2000',
    LOTSMAN_STANDIN_DELAY_MS: '50',
    LOTSMAN_STANDIN_UNIQUE_ID: '1',
  };
  const git = (...args) =>
    execFileSync(
      'git',
      ['-C', repository, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
      {
        env,
        stdio: 'pipe',
      },
    );
  git('init', '-q', '-b', 'main');
  write('work/example/one', 'one\n');
  write('work/example/.gitignore', '.env\nbuilt\n');
  git('add', '-A');
  git('commit', '-qm', 'first');
  git('branch', 'taken');
  execFileSync('git', ['clone', '-q', '--bare', repository, at('work/origin.git')], { env });
  git('remote', 'add', 'origin', at('work/origin.git'));
  git('fetch', '-q', 'origin');
  return { name, at, env, repository };
}

const children = [];
function launch({ name, at, env }, what, bundle, args, extra = {}) {
  const log = at(`${what}.log`);
  const child = spawn(
    'sh',
    [
      '-c',
      'log="$1"; shift; exec "$0" run --exec "$@" >>"$log" 2>&1',
      join(ROOT, 'node_modules/.bin/gjsify'),
      log,
      bundle,
      ...args,
    ],
    { env: { ...env, ...extra }, stdio: 'ignore', detached: true },
  );
  children.push(child);
  child.on('exit', (code) => (child.ended = code ?? 1));
  return {
    child,
    name: `${name} ${what}`,
    log,
    said: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''),
  };
}
const kill = (child, signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // It ended by itself.
  }
};

try {
  const here = device('here');
  const there = device('there', 'sleep 3; echo ready > built');
  const code = launch(there, 'pair', CLI, [
    'devices',
    'pair',
    '--address',
    '127.0.0.1',
    '--name',
    'Werkbank',
  ]);
  const uri = await until('the code', () => /gjsify-peer:\S+/.exec(code.said())?.[0]);
  const scan = launch(here, 'scan', CLI, ['devices', 'pair', uri, '--name', 'Schreibtisch']);
  await until('both are paired', () => code.child.ended !== undefined && scan.child.ended !== undefined);
  check(code.child.ended === 0 && scan.child.ended === 0, 'the two are paired');

  const port = '47733';
  const far = launch(there, 'listen', process.env.PROBE_THERE ?? CLI, ['listen', '--device-port', port]);
  const near = launch(here, 'listen', CLI, ['listen']);
  for (const one of [far, near])
    await until(`${one.name} hosts`, () => /Sitzungen:|sessions:/.test(one.said()));
  const list = () =>
    JSON.parse(
      execFileSync(
        join(ROOT, 'node_modules/.bin/gjsify'),
        ['run', '--exec', CLI, 'devices', 'list', '--json'],
        {
          env: here.env,
        },
      ).toString(),
    );
  execFileSync(
    join(ROOT, 'node_modules/.bin/gjsify'),
    ['run', '--exec', CLI, 'devices', 'address', list()[0].id, `127.0.0.1:${port}`],
    { env: here.env, stdio: 'ignore' },
  );
  await until('they are connected', () => /verbunden|connected/.test(near.said()), 60_000);

  const window = launch(here, 'window', join(ROOT, 'app/dist/probe-own-folder-devices.gjs.mjs'), [], {
    LOTSMAN_APP_AGENT: 'opencode',
    LOTSMAN_APP_CWD: here.repository,
    PROBE_SHOT: process.env.PROBE_SHOT ?? '',
    PROBE_FAR: there.at(),
    PROBE_OLDER: process.env.PROBE_OLDER ?? '',
  });
  await until('the window ended', () => window.child.ended !== undefined, 170_000);
  const lines = window.said().split('\n');
  console.log(lines.filter((line) => /^(ok|FAIL| {5}labels)/.test(line)).join('\n'));
  check(window.child.ended === 0, 'the window’s part');
  if (window.child.ended !== 0)
    console.log(
      lines
        .filter((line) => !line.startsWith('$'))
        .slice(-8)
        .join('\n'),
    );
  // What this device writes down says nothing of the other one's folders and branches.
  check(
    !/feat\/|there\/work|worktrees\//.test(near.said()),
    'no path and no branch of the other device in the log here',
  );
} catch (error) {
  check(false, error.message);
  for (const name of ['here', 'there'])
    for (const file of readdirSync(join(root, name)).filter((one) => one.endsWith('.log')))
      console.log(
        `--- ${name} ${file}\n${readFileSync(join(root, name, file), 'utf8')
          .split('\n')
          .slice(-20)
          .join('\n')}`,
      );
} finally {
  // Each was started as the leader of its own group, so nothing of anybody else's can be meant.
  for (const child of children) kill(child, 'SIGTERM');
  await sleep(1500);
  for (const child of children) kill(child, 'SIGKILL');
  if (!process.env.PROBE_KEEP) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed === 0 ? 0 : 1);
