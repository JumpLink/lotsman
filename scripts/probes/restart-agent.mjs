#!/usr/bin/env node
/**
 * "Restart Agent" in a session row's menu (#433), in the real window: the stand-in agent, a throwaway home.
 *
 *   gjsify workspace lotsman-cli build && gjsify workspace lotsman-cli build:app:dev
 *   <werkstatt>/scripts/headless-run --size 360x720 -- node scripts/probes/restart-agent.mjs window|listen
 *
 * A first message hangs in its turn. The row's menu is opened with a right click and the agent restarted:
 * the window has to ask, the turn is cancelled, and another process loads the session. Then the same again
 * while nothing runs: no question, a third process. In `listen` a `lotsman listen` of this run's own hosts
 * the chat. Sizes: 360x720 and 900x720.
 *
 * `PROBE_SHOT=<prefix>` saves pictures, `PROBE_LANGUAGE=de` runs it in German. Where it clicks:
 * `PROBE_ROW`, `PROBE_ENTRY` and `PROBE_YES` (`X,Y`). Exits 1 on a failed check.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const how = process.argv[2];
const LIB = process.env.HEADLESS_RUN_LIB;
if (!['window', 'listen'].includes(how) || !LIB) {
  console.error('usage, under headless-run: restart-agent.mjs window|listen');
  process.exit(2);
}
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const home = mkdtempSync(join(tmpdir(), 'lotsman-restart-'));
const at = (...parts) => join(home, ...parts);
const wire = at('wire.jsonl');
for (const dir of ['bin', 'run', 'work', 'config/lotsman-devel', 'data', 'state', 'cache'])
  mkdirSync(at(dir), { recursive: true, mode: 0o700 });
for (const [file, value] of [
  ['users.json', { version: 1, users: [{ id: 'me', addresses: [] }] }],
  ['profiles.json', { version: 1, profiles: [{ id: 'public', data: 'public' }] }],
])
  writeFileSync(at('config/lotsman-devel', file), JSON.stringify(value), { mode: 0o600 });
writeFileSync(wire, '');

// The stand-in with a log of what it was sent, hanging only in a turn whose prompt says HANG.
const seam = "import { createInterface } from 'node:readline';";
const standIn = readFileSync(join(ROOT, 'scripts/stand-in-agent.mjs'), 'utf8')
  .replace(
    'if (HANG && !token.cancelled)',
    "if (JSON.stringify(prompt).includes('HANG') && !token.cancelled)",
  )
  .replace(
    seam,
    `${seam}
import { appendFileSync } from 'node:fs';
createInterface({ input: process.stdin }).on('line', (line) =>
  appendFileSync(${JSON.stringify(wire)}, JSON.stringify({ pid: process.pid, message: JSON.parse(line) }) + '\\n'));`,
  );
writeFileSync(at('agent.mjs'), standIn);
writeFileSync(at('bin/opencode'), `#!/bin/sh\n[ "$1" = acp ] || exit 1\nexec node "${at('agent.mjs')}"\n`, {
  mode: 0o755,
});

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
async function until(what, look, ms = 20_000) {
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
const received = () =>
  readFileSync(wire, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const pidsOf = (method) => received().flatMap(({ pid, message }) => (message.method === method ? [pid] : []));
/** The agent processes that loaded the session again. The probe of the options before the first chat does not. */
const loaded = () => [...new Set([...pidsOf('session/load'), ...pidsOf('session/resume')])];
const alive = (pid) => existsSync(`/proc/${pid}`);

/** Whether a process was started, over however many steps, by the given bundle. */
function startedBy(pid, bundle) {
  for (let at = pid; at > 1;) {
    if (readFileSync(`/proc/${at}/cmdline`, 'utf8').includes(`app/dist/${bundle}`)) return true;
    at = Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${at}/status`, 'utf8'))?.[1] ?? 0);
  }
  return false;
}

const wide = (process.env.HEADLESS_RUN_SIZE ?? process.env.PROBE_SIZE ?? '360x720').startsWith('900');
const spot = (name, fallback) => (process.env[name] ?? fallback).split(',');
const input = (steps, button = 'left') => {
  const helper = at(`input-${button}.js`);
  const source = readFileSync(join(LIB, 'headless-input.js'), 'utf8');
  writeFileSync(helper, button === 'left' ? source : source.replace('BTN_LEFT = 0x110', 'BTN_LEFT = 0x111'));
  spawnSync('gjs', ['-m', helper, ...steps]);
};
const shot = (name) => {
  if (process.env.PROBE_SHOT)
    spawnSync('gjs', ['-m', join(LIB, 'window-shot.js'), 'capture', `${process.env.PROBE_SHOT}-${name}.png`]);
};
const openMenu = async () => {
  input(['click', ...spot('PROBE_ROW', wide ? '120,130' : '180,130')], 'right');
  await sleep(500);
};

try {
  if (how === 'listen') {
    launch('lotsman.gjs.mjs', ['listen'], { LOTSMAN_PROFILE: 'development' });
    const dir = at('run/lotsman');
    await until(
      'listen hosts the sessions',
      () => existsSync(dir) && readdirSync(dir).some((f) => /^host-/.test(f)),
    );
  }
  launch('lotsman-app-dev.gjs.mjs', [], {
    LOTSMAN_APP_AGENT: 'opencode',
    LOTSMAN_APP_CWD: at('work'),
    LOTSMAN_APP_THINKING: '1',
    LOTSMAN_APP_PROMPT: 'HANG in this turn',
  });
  const [first] = await until('the first message is out', () => {
    const pids = pidsOf('session/prompt');
    return pids.length > 0 && pids;
  });
  const host = how === 'listen' ? 'lotsman.gjs.mjs' : 'lotsman-app-dev.gjs.mjs';
  check(startedBy(first, host), `the agent belongs to ${how}`);
  // The window asks its host every 2 s whose agent runs.
  await sleep(3500);
  shot('chat');
  if (!wide) input(['click', ...spot('PROBE_BACK', '24,24')]);
  await sleep(600);
  await openMenu();
  shot('menu');
  input(['click', ...spot('PROBE_ENTRY', wide ? '185,281' : '245,281')]);
  await sleep(700);
  shot('question');
  check(loaded().length === 0 && alive(first), 'a working agent is asked about first');
  input(['click', ...spot('PROBE_YES', wide ? '450,385' : '180,385')]);
  const second = await until('another process loads the session', () => loaded()[0]);
  check(second !== first && startedBy(second, host), `another process of ${how} has the session`);
  check(pidsOf('session/cancel').includes(first), 'the turn was cancelled first');
  await until('the old agent is gone', () => !alive(first));
  check(true, 'the old agent ended');

  await sleep(3500);
  await openMenu();
  shot('menu-idle');
  input(['click', ...spot('PROBE_ENTRY', wide ? '185,281' : '245,281')]);
  await until('a third process loads the session, unasked', () => loaded().length === 2);
  check(true, 'an idle agent restarts without a question');
  await until('the second agent is gone', () => !alive(second));
  await sleep(1500);
  shot('done');
  check(pidsOf('session/prompt').length === 1, 'no message was sent for it');
} catch (error) {
  check(false, error.message);
  shot('failed');
  for (const file of readdirSync(home).filter((name) => name.endsWith('.log')))
    console.log(
      `--- ${file}\n${readFileSync(at(file), 'utf8')
        .split('\n')
        .slice(-12)
        .map((line) => line.slice(0, 200))
        .join('\n')}`,
    );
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
