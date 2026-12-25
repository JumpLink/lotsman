#!/usr/bin/env node
/**
 * *Own Working Folder* with `lotsman listen` as the host (ADR 0060): a real `listen` and the real window as its
 * viewer, on a repository, a home and a bus of their own, with the stand-in agent. The window's part is
 * `app/tests/probes/own-folder-listen.ts`.
 *
 *   gjsify workspace lotsman-cli build
 *   ./node_modules/.bin/gjsify build app/tests/probes/own-folder-listen.ts --app gjs --profile development \
 *     --outfile app/dist/probe-own-folder-listen.gjs.mjs
 *   <werkstatt>/scripts/headless-run --size 360x720 -- node scripts/probes/own-folder-listen.mjs
 *
 * It also kills the service while it makes a worktree: the next one has to say that it is there without waiting,
 * keep what is too young to tell, and at a later start take it back.
 *
 * `PROBE_CHILD=1` is the other half: an agent asks for a worktree for a session below it, over the real `lotsman
 * mcp`, once run at once, once refused, and on cards that wait for the person's yes.
 *
 * `PROBE_SETUP=1`: ready to work. The service fetches, copies what `.worktreeinclude` names and runs the setup command
 * the person typed in the window: waited for, stopped, not waited for (*Start Now*), and failed.
 *
 * `PROBE_SAVE=1`: *Remove Now* in the window's *Disk Use*, with the question about ignored files, and the way back in the
 * chat, which the service goes: with a branch that moved on, with the repository moved away, and with the setup command.
 * At the end the window is killed while it saves and while it deletes, and a new service goes on from there.
 *
 * `PROBE_ARCHIVE=1`: with an hour of two seconds. The window archives a chat, the service saves and removes its folder, and
 * a message brings it back the same, byte for byte. Also: the question about ignored files under the banner, a message while
 * the repository is away, a delete with and without the folder, and a sub-session that was ended.
 *
 * `PROBE_SHOT=<prefix>` saves pictures (in German). `PROBE_LISTEN=<bundle>` is the service, for one from before the
 * switch together with `PROBE_OLDER=1`. Exits 1 on a failed check.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.HEADLESS_RUN_LIB) {
  console.error('run it under headless-run');
  process.exit(2);
}
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LISTEN = process.env.PROBE_LISTEN ?? join(ROOT, 'app/dist/lotsman.gjs.mjs');
const home = mkdtempSync(join(tmpdir(), 'lotsman-own-listen-'));
const at = (...parts) => join(home, ...parts);
const repository = at('work/example');
for (const dir of [
  'bin',
  'run',
  'work/example',
  'config/lotsman-devel',
  'data/applications',
  'state',
  'cache',
])
  mkdirSync(at(dir), { recursive: true, mode: 0o700 });
const write = (file, text, mode = 0o600) => {
  writeFileSync(at(file), text, { mode });
  chmodSync(at(file), mode);
};
write(
  'config/lotsman-devel/users.json',
  JSON.stringify({ version: 1, users: [{ id: 'me', addresses: [] }] }),
);
write(
  'config/lotsman-devel/profiles.json',
  JSON.stringify({ version: 1, profiles: [{ id: 'public', data: 'public' }] }),
);
write(
  'bin/opencode',
  // What is in `tool` is called by the first agent to start after it was written, and by no other.
  `#!/bin/sh\n[ "$1" = acp ] || exit 1\necho $$ >>"${at('agents')}"\n` +
    `if mv "${at('tool')}" "${at('tool')}.$$" 2>/dev/null; then export LOTSMAN_STANDIN_TOOL="$(cat "${at('tool')}.$$")"; fi\nexec node "${ROOT}/scripts/stand-in-agent.mjs"\n`,
  0o755,
);
// *Open Folder* ends here and in no file manager on somebody's screen.
write('bin/show-folder', `#!/bin/sh\necho "$1" >"${at('opened')}"\n`, 0o755);
write(
  'data/applications/show-folder.desktop',
  `[Desktop Entry]\nType=Application\nName=Show\nExec=${at('bin/show-folder')} %f\nMimeType=inode/directory;\n`,
);
write('config/mimeapps.list', '[Default Applications]\ninode/directory=show-folder.desktop\n');

const outer = Object.entries(process.env).filter(([key]) => !/^(LOTSMAN|KURIER|GIT)_/.test(key));
const env = {
  ...Object.fromEntries(outer),
  HOME: home,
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
  LOTSMAN_DEVICES: '0',
  LOTSMAN_STANDIN_DELAY_MS: '50',
  LOTSMAN_STANDIN_UNIQUE_ID: '1',
};
const below = process.env.PROBE_CHILD === '1';
const saves = process.env.PROBE_SAVE === '1';
const archives = process.env.PROBE_ARCHIVE === '1';
if (archives)
  Object.assign(env, { LOTSMAN_FOLDER_HOUR_MS: '2000', LOTSMAN_DATA_DIR: at('data/lotsman-devel') });
const ready = process.env.PROBE_SETUP === '1' || saves || archives;
const settings = (askBeforeStart) =>
  write(
    'config/lotsman-devel/settings.json',
    JSON.stringify({
      version: 1,
      sessionTools: 'all',
      folderSetup: { [join(repository, '.git')]: 'echo done > built' },
      mainSession: { default: { roots: [repository], askBeforeStart } },
    }),
  );
if (below || saves || archives) settings(false);
const git = (...args) =>
  execFileSync(
    'git',
    ['-C', repository, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { env, stdio: 'pipe' },
  )
    .toString()
    .trim();
git('init', '-q', '-b', 'main');
write('work/example/one', 'one\n');
write('work/example/.gitattributes', '*.big filter=slow\n');
write('work/example/a.big', 'x\n');
git('add', '-A');
git('commit', '-qm', 'first');
git('branch', 'taken');
git('config', 'filter.slow.smudge', below || ready ? 'cat' : 'sleep 3; cat');
if (ready) {
  write('work/example/.gitignore', '.env\nbuilt\n');
  write('work/example/.worktreeinclude', '.env\n');
  write('work/example/.env', 'SECRET=synthetic\n');
  git('add', '-A');
  git('commit', '-qm', 'rules');
  execFileSync('git', ['clone', '-q', '--bare', repository, at('work/origin.git')], { env });
  git('remote', 'add', 'origin', at('work/origin.git'));
  git('fetch', '-q', 'origin');
  // Pushed by somebody else since.
  write('work/example/newest', 'new\n');
  git('add', '-A');
  git('commit', '-qm', 'newest');
  git('push', '-q', at('work/origin.git'), 'main');
  git('reset', '-q', '--hard', 'HEAD~1');
}
if (below) {
  // A folder of the repository whose `.git` leads out of it.
  execFileSync('git', ['clone', '-q', '--bare', repository, at('work/other.git')], { env });
  mkdirSync(at('work/example/planted'));
  write('work/example/planted/.git', `gitdir: ${at('work/other.git')}\n`);
  execFileSync('git', ['-C', at('work/other.git'), 'config', 'core.bare', 'false'], { env });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failed += 1;
};
async function until(what, look, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const found = look();
    if (found) return found;
  }
  throw new Error(`waited ${ms / 1000} s in vain: ${what}`);
}
const children = [];
function launch(bundle, args, extra = {}) {
  const log = at(`${children.length}.log`);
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
  return { child, said: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}
const kill = (child, signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // It ended by itself.
  }
};
const hosts = () => {
  const dir = at('run/lotsman');
  return existsSync(dir) && readdirSync(dir).some((file) => /^host-/.test(file));
};
const listen = async (what) => {
  const begun = Date.now();
  const started = launch(LISTEN, ['listen']);
  await until(
    `${what}: listen hosts the sessions`,
    () => hosts() && /Sitzungen:|sessions:/.test(started.said()),
  );
  console.log(`     ${what}: listen hosts after ${Date.now() - begun} ms`);
  return started;
};
/** Whether `pid` was started, over however many steps, by `ancestor`. */
const startedBy = (pid, ancestor) => {
  for (let one = pid; one > 1;) {
    if (one === ancestor) return true;
    try {
      one = Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${one}/status`, 'utf8'))?.[1] ?? 0);
    } catch {
      return false;
    }
  }
  return false;
};
const notesDir = at('data/lotsman-devel/worktrees.d');
const notes = () =>
  existsSync(notesDir)
    ? readdirSync(notesDir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => ({
          file,
          note: JSON.parse(readFileSync(join(notesDir, file), 'utf8')),
        }))
    : [];

try {
  const service = await listen('first');
  const older = process.env.PROBE_OLDER ? { PROBE_OLDER: '1' } : {};
  // The window finds `lotsman mcp` beside itself, by the names a build gives the two.
  mkdirSync(at('app'));
  copyFileSync(join(ROOT, 'app/dist/probe-own-folder-listen.gjs.mjs'), at('app/lotsman-app.gjs.mjs'));
  symlinkSync(join(ROOT, 'app/dist/lotsman.gjs.mjs'), at('app/lotsman.gjs.mjs'));
  const window = launch(at('app/lotsman-app.gjs.mjs'), [], {
    LOTSMAN_APP_AGENT: 'opencode',
    LOTSMAN_APP_CWD: repository,
    PROBE_SHOT: process.env.PROBE_SHOT ?? '',
    PROBE_MAKING: 'Arbeitsordner wird angelegt',
    PROBE_START: 'Jetzt starten',
    PROBE_OPENED: at('opened'),
    PROBE_TOOL: at('tool'),
    PROBE_SETUPS: at('setups'),
    PROBE_AGENTS: at('agents'),
    ...older,
    ...(saves ? { PROBE_SETUP: '' } : {}),
  });
  const ended = () => window.child.ended !== undefined;
  const agents = new Map();
  const look = () => {
    for (const file of [at('agents'), at('setups')].filter(existsSync))
      for (const pid of readFileSync(file, 'utf8').trim().split('\n').map(Number))
        // One that is over already, like a setup command that fails at once, tells nothing.
        if (!agents.has(pid) && existsSync(`/proc/${pid}`))
          agents.set(pid, startedBy(pid, service.child.pid));
    return ended() || window.said().includes('MAKING') || window.said().includes('SAVING');
  };
  await until('the window is through', look, archives ? 170_000 : 90_000);
  check(
    agents.size > (ready && !saves && !archives ? 2 : 0) && [...agents.values()].every(Boolean),
    'every agent and setup belongs to the service',
  );
  if (!older.PROBE_OLDER && !below && !ready) {
    // Before the window goes: what it asked for is the service's work.
    kill(service.child, 'SIGKILL');
    check(
      notes().some(({ note }) => note.state === 'making'),
      'the service was killed while it made one',
    );
  }
  const bundles = () =>
    (existsSync(notesDir) ? readdirSync(notesDir) : []).filter((f) => f.endsWith('.bundle'));
  const killedIn = [];
  if (saves && !ended()) {
    // The window saves a folder with a lot in it. Wherever this meets it, nothing may be lost.
    const id = /SAVING (\w+)/.exec(window.said())[1];
    const about = () => notes().find(({ file }) => file === `${id}.json`).note;
    const place = about().path;
    const count = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).length : 0);
    const before = count(place);
    const wait = process.env.PROBE_KILL ?? 'saving';
    await until(
      `the window is ${wait}`,
      () =>
        wait === 'deleting'
          ? about().state === 'deleting'
          : readdirSync(notesDir).some((name) => name.startsWith(`.work-${id}-`)),
      30_000,
    );
    kill(window.child, 'SIGKILL');
    killedIn.push(about().state);
    kill(service.child, 'SIGKILL');
    await sleep(300);
    const away = join(dirname(dirname(place)), `${id}.old`, 'example');
    check(
      [place, away].some((dir) => count(dir) === before) || bundles().includes(`${id}.bundle`),
      `killed while “${about().state}”: the folder or its bundle is there`,
    );
    await listen('after the crash');
    await until('it goes on', () => ['made', 'saved'].includes(about().state));
    await until('and tidies', () => !readdirSync(notesDir).some((name) => name.startsWith('.work-')));
    console.log(`     it was “${killedIn[0]}”, and now it is “${about().state}”`);
    if (about().state === 'made') check(count(place) === before, 'the whole folder is at its place');
    else {
      check(!existsSync(place) && !existsSync(dirname(away)), 'the folder is gone');
      const read = at('by-hand');
      execFileSync('git', ['clone', '-q', repository, read], { env });
      execFileSync('git', ['-C', read, 'fetch', '-q', join(notesDir, `${id}.bundle`), 'refs/lotsman/saved'], {
        env,
      });
      const files = execFileSync('git', ['-C', read, 'ls-tree', '-r', '--name-only', 'FETCH_HEAD^3'], {
        env,
      });
      check(files.toString().trim().split('\n').length === 3000, 'and its bundle has all 3000 new files');
    }
    window.child.ended ??= 0;
  }
  await until('the window ended', ended);
  console.log(
    window
      .said()
      .split('\n')
      .filter((line) => /^(ok|FAIL| {4})/.test(line))
      .join('\n'),
  );
  check(killedIn.length > 0 ? !/^FAIL/m.test(window.said()) : window.child.ended === 0, 'the window’s part');
  if (!older.PROBE_OLDER && !below && !ready) {
    const left = notes().find(({ note }) => note.sessions.length === 0);
    const second = await listen('after the crash');
    await sleep(1500);
    check(existsSync(join(notesDir, left.file)), 'what is too young to tell stays');
    kill(second.child, 'SIGTERM');
    await until('it ends', () => second.child.ended !== undefined);
    // Eleven minutes later.
    writeFileSync(join(notesDir, left.file), JSON.stringify({ ...left.note, madeAt: Date.now() - 660_000 }));
    await listen('later');
    await until('the start takes back what no chat got', () => !existsSync(join(notesDir, left.file)));
    check(!existsSync(left.note.path), 'its folder is gone');
    check(!git('worktree', 'list').includes(left.note.path), 'and git knows nothing of it');
    check(!git('branch', '--list', left.note.branch), 'nor of its branch');
    check(
      notes().length === 1 && existsSync(join(notes()[0].note.path, 'one')),
      'the one of a chat is still there',
    );
  }
} catch (error) {
  check(false, error.message);
  for (const file of readdirSync(home).filter((name) => name.endsWith('.log')))
    console.log(`--- ${file}\n${readFileSync(at(file), 'utf8').split('\n').slice(-25).join('\n')}`);
} finally {
  // Each was started as the leader of its own group, so nothing of anybody else's can be meant.
  for (const child of children) kill(child, 'SIGTERM');
  await sleep(1500);
  for (const child of children) kill(child, 'SIGKILL');
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed === 0 ? 0 : 1);
