#!/usr/bin/env node
/**
 * A page from its card in the real window (ADR 0066): the stand-in agent, a throwaway home, the real tool, box and
 * viewer.
 *
 *   gjsify workspace lotsman-cli build && gjsify workspace lotsman-cli build:app:dev
 *   <werkstatt>/scripts/headless-run --size 900x800 -- node scripts/probes/open-page.mjs window|listen
 *
 * In `listen` a `lotsman listen` of this run's own has the session and keeps the page, and the window reads it.
 * The stand-in shows a page of 100 KB from a file of the working folder. The probe presses "Open Page", looks at the
 * viewer's process and its limit, reads what the page wrote into the entry, says no to its link, and closes the
 * window: then no viewer may be left. It never says yes, which would start a browser.
 *
 * On a small screen (`--size 360x740`) the page has to fill it, and its back button is pressed instead: the page ends and
 * the window stays.
 *
 * `PROBE_SHOT=<prefix>` saves pictures (each takes a few seconds), `PROBE_LANGUAGE=de` runs it in German. Where it
 * clicks: `PROBE_OPEN`, `PROBE_NO`, `PROBE_CLOSE`, `PROBE_BACK` (`X,Y`). Exits 1 on a failed check.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const how = process.argv[2];
const LIB = process.env.HEADLESS_RUN_LIB;
if (!['window', 'listen'].includes(how) || !LIB) {
  console.error('usage, under headless-run: open-page.mjs window|listen');
  process.exit(2);
}
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const home = mkdtempSync(join(tmpdir(), 'lotsman-page-'));
const at = (...parts) => join(home, ...parts);
for (const dir of ['bin', 'run', 'work', 'config/lotsman-devel', 'data', 'state', 'cache'])
  mkdirSync(at(dir), { recursive: true, mode: 0o700 });
for (const [file, value] of [
  ['users.json', { version: 1, users: [{ id: 'me', addresses: [] }] }],
  ['profiles.json', { version: 1, profiles: [{ id: 'public', data: 'public' }] }],
])
  writeFileSync(at('config/lotsman-devel', file), JSON.stringify(value), { mode: 0o600 });
// `systemd-run` finds the user manager here; everything else in this folder is the probe's own.
symlinkSync(join(process.env.XDG_RUNTIME_DIR, 'systemd'), at('run/systemd'));

const SAID = 'Take the second plan.';
writeFileSync(
  at('work/plans.html'),
  `<!doctype html><meta charset="utf-8"><style>
  body { font: 16px/1.5 system-ui; margin: 2rem; color: CanvasText; background: Canvas; color-scheme: light dark }
  .plans { display: flex; gap: 1rem; flex-wrap: wrap } .plans > div { border: 1px solid; border-radius: 12px; padding: 1rem }
</style><h1>Two plans</h1><p>A page the stand-in agent wrote.</p>
<div class="plans"><div><h2>One</h2><p>Three days, one person</p></div><div><h2>Two</h2><p>Two days, two people</p></div></div>
<script>
  const send = (method, params) => parent.postMessage({ method, params }, '*');
  send('ui/message', { role: 'user', content: [{ type: 'text', text: ${JSON.stringify(SAID)} }] });
  setTimeout(() => send('ui/open-link', { url: 'https://example.org/plans?from=page' }), 1500);
</script><!-- ${'.'.repeat(100 * 1024)} -->`,
);
const fragment = {
  title: 'Two plans',
  summary: 'The first takes three days, the second takes two.',
  blocks: [{ kind: 'page', file: at('work/plans.html') }],
};
writeFileSync(
  at('bin/opencode'),
  `#!/bin/sh
[ "$1" = acp ] || exit 1
export LOTSMAN_STANDIN_DELAY_MS=0 LOTSMAN_STANDIN_CHUNKS=1
export LOTSMAN_STANDIN_CALLS='${JSON.stringify([['lotsman', 'lotsman_show', fragment]])}'
exec node "${ROOT}/scripts/stand-in-agent.mjs"
`,
  { mode: 0o755 },
);

// Nothing of a Lotsman this may have been started from: its sockets, tokens and folders are not ours.
const outer = Object.entries(process.env).filter(([key]) => !/^(LOTSMAN|KURIER)_/.test(key));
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
  LANGUAGE: process.env.PROBE_LANGUAGE ?? 'en',
  GSK_RENDERER: 'cairo',
  GIO_USE_VFS: 'local',
  LOTSMAN_DEVICES: '0',
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failed += 1;
};
async function until(what, look, ms = 25_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const found = look();
    if (found) return found;
  }
  throw new Error(`waited ${ms / 1000} s in vain: ${what}`);
}
const children = [];
function launch(bundle, args, extra) {
  const child = spawn(
    'sh',
    [
      '-c',
      'log="$1"; shift; exec "$0" run --exec "$@" >>"$log" 2>&1',
      join(ROOT, 'node_modules/.bin/gjsify'),
      at(`${bundle}.log`),
      join(ROOT, 'app/dist', bundle),
      ...args,
    ],
    { env: { ...env, ...extra }, stdio: 'ignore', detached: true },
  );
  children.push(child);
}

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
/** The processes of viewers this window started: the scope's name has its process id. */
const viewers = () =>
  readdirSync('/proc').filter((pid) => {
    const unit = /lotsman-page-(\d+)-/.exec(/^\d+$/.test(pid) ? read(`/proc/${pid}/cgroup`) : '');
    return unit !== null && read(`/proc/${unit[1]}/environ`).includes(`HOME=${home}\0`);
  });
const limit = (pid) => {
  const group = /^0::(.*)$/m.exec(read(`/proc/${pid}/cgroup`))?.[1];
  return read(`/sys/fs/cgroup${group}/memory.max`).trim();
};
const small = Math.min(...(process.env.HEADLESS_RUN_SIZE ?? '900x800').split('x').map(Number)) < 600;
/** An eighth of the memory, at least 640 MB and at most 1 GB. */
const total = Number(/^MemTotal:\s+(\d+)/m.exec(read('/proc/meminfo'))[1]) * 1024;
const allowed = Math.min(1024, Math.max(640, Math.floor(total / 8 / 1024 ** 2))) * 1024 ** 2;
/** The window's process, from the name of a page's scope. */
let owner = null;
const spot = (name, fallback) => (process.env[name] ?? fallback).split(',');
const click = (name, fallback) =>
  spawnSync('gjs', ['-m', join(LIB, 'headless-input.js'), 'click', ...spot(name, fallback)]);
const shot = (name) => {
  if (process.env.PROBE_SHOT)
    spawnSync('gjs', ['-m', join(LIB, 'window-shot.js'), 'capture', `${process.env.PROBE_SHOT}-${name}.png`]);
};
const files = () => {
  const dir = at('data');
  return readdirSync(dir, { recursive: true }).map((name) => join(dir, name));
};

try {
  if (how === 'listen') {
    launch('lotsman.gjs.mjs', ['listen'], { LOTSMAN_PROFILE: 'development' });
    const dir = at('run/lotsman');
    await until(
      'listen hosts the sessions',
      () => existsSync(dir) && readdirSync(dir).some((name) => /^host-/.test(name)),
    );
  }
  launch('lotsman-app-dev.gjs.mjs', [], {
    LOTSMAN_APP_AGENT: 'opencode',
    LOTSMAN_APP_CWD: at('work'),
    LOTSMAN_APP_THINKING: '1',
    LOTSMAN_APP_PROMPT: 'Which plans are there?',
  });
  const kept = await until('the page is kept', () =>
    files().find((name) => /\.page\.[0-9a-f]{32}\.html$/.test(name)),
  );
  check((statSync(kept).mode & 0o777) === 0o600, 'the page is kept, for the person alone');
  check(
    readFileSync(kept).equals(readFileSync(at('work/plans.html'))),
    'it is the file of the working folder',
  );
  await sleep(2500);
  shot('card');
  check(viewers().length === 0, 'nothing runs before the person presses');
  click('PROBE_OPEN', small ? '74,260' : '333,305');
  await until('a viewer runs', () => viewers().length > 0);
  owner = /lotsman-page-(\d+)-/.exec(read(`/proc/${viewers()[0]}/cgroup`))[1];
  check(limit(viewers()[0]) === String(allowed), 'the viewer runs under its memory limit');
  await sleep(4000);
  shot('question');
  click('PROBE_NO', small ? '92,470' : '360,510');
  await sleep(800);
  shot('open');
  if (small) click('PROBE_BACK', '26,28');
  else click('PROBE_CLOSE', '877,123');
  await until('no viewer is left', () => viewers().length === 0, 8000);
  await sleep(1000);
  shot('after');
  const isThere = read(`/proc/${owner}/environ`).includes(`HOME=${home}\0`);
  check(
    isThere === small,
    small ? 'back ends the page, and the window stays' : 'the page ends with the window',
  );
  const transcripts = files().filter((name) => /\.jsonl$/.test(name));
  const text = transcripts.map(read).join('');
  check(
    transcripts.length > 0 && !text.includes('Three days, one person'),
    'the transcript has not the page',
  );
  check(!text.includes(SAID), 'what the page said was not sent');
  const unsent = files().concat(
    readdirSync(at('state'), { recursive: true }).map((name) => at('state', name)),
  );
  check(
    unsent.some(
      (name) =>
        !name.includes('.page.') && existsSync(name) && statSync(name).isFile() && read(name).includes(SAID),
    ),
    'it waits in the entry, kept as an unsent message',
  );
} catch (error) {
  check(false, error.message);
  shot('failed');
  for (const file of files().filter((name) => name.endsWith('.jsonl')))
    console.log(/lotsman_show: .{0,400}/.exec(read(file))?.[0] ?? `${file}: no answer of the tool`);
  for (const file of readdirSync(home).filter((name) => name.endsWith('.log'))) {
    const lines = read(at(file)).split('\n').slice(-12);
    console.log(`--- ${file}\n${lines.map((line) => line.slice(0, 200)).join('\n')}`);
  }
} finally {
  // Each was started as the leader of its own group, so nothing of anybody else's can be meant.
  for (const { pid } of children) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // It ended by itself.
    }
  }
  await sleep(1500);
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed === 0 ? 0 : 1);
