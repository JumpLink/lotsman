#!/usr/bin/env node
/**
 * Interrupted sessions go on, end to end (ADR 0045): the real window, the stand-in agent, a throwaway home.
 *
 *   gjsify workspace lotsman-cli build && gjsify workspace lotsman-cli build:app:dev
 *   <werkstatt>/scripts/headless-run --size 900x700 -- node scripts/probes/continue-sessions.mjs restart|crash|term|reboot|quit
 *
 * It names a first session with `scripts/continue-after-restart.mjs`, as for a copy too old to record its
 * own, then has the agents start five more: two roots, a child, a grandchild, and the child of a root whose
 * own turn is over. All but that root are mid-turn when the window is restarted, killed (`crash`: SIGKILL,
 * `term`: SIGTERM, `reboot`: SIGTERM to the agents first and to the window 8 s later) or quit. Every cut
 * off session must be told exactly once, and the idle root must still hear from its child.
 *
 * `PROBE_SHOT=<prefix>` saves pictures; `PROBE_AUTO_AT=X,Y` clicks there once the Auto question is up, and
 * `PROBE_CONTINUE_AT=X,Y` on the offer after a quit. Exits 1 on a failed check.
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

import { controlInbox } from '../../app/src/core/control-inbox.ts';

const how = process.argv[2];
if (!['restart', 'crash', 'term', 'reboot', 'quit'].includes(how)) {
  console.error('usage: continue-sessions.mjs restart|crash|term|reboot|quit');
  process.exit(2);
}
const LIB = process.env.HEADLESS_RUN_LIB;
if (!LIB) {
  console.error('run this under headless-run: it opens a real window');
  process.exit(2);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const APP_ID = 'eu.jumplink.Lotsman.Devel';
const home = mkdtempSync(join(tmpdir(), 'lotsman-continue-'));
const at = (...parts) => join(home, ...parts);
const stateDir = at('state', 'lotsman-devel');
const wire = at('wire.jsonl');
for (const dir of ['bin', 'run', 'work', 'config/lotsman-devel', 'data', 'state', 'cache'])
  mkdirSync(at(dir), { recursive: true, mode: 0o700 });
writeFileSync(
  at('config/lotsman-devel/settings.json'),
  JSON.stringify({ version: 1, permissionMode: 'auto', mainSession: { default: { maxChildren: 9 } } }),
);
writeFileSync(wire, '');

// The stand-in, with a turn that only hangs when its prompt says HANG, and a log of what it was sent.
const standIn = readFileSync(join(ROOT, 'scripts/stand-in-agent.mjs'), 'utf8')
  .replace(
    'if (HANG && !token.cancelled)',
    "if (JSON.stringify(prompt).includes('HANG') && !token.cancelled)",
  )
  .replace(
    "import { createInterface } from 'node:readline';",
    `import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
createInterface({ input: process.stdin }).on('line', (line) =>
  appendFileSync(${JSON.stringify(wire)}, JSON.stringify({ at: Date.now(), pid: process.pid, message: JSON.parse(line) }) + '\\n'));`,
  );
writeFileSync(at('agent.mjs'), standIn);
// Agents may only start agents Lotsman knows, so the stand-in answers to the name of one.
writeFileSync(at('bin/opencode'), `#!/bin/sh\n[ "$1" = acp ] || exit 1\nexec node "${at('agent.mjs')}"\n`, {
  mode: 0o755,
});

const env = {
  ...process.env,
  HOME: home,
  PATH: `${at('bin')}:${process.env.PATH}`,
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
  LOTSMAN_APP_AGENT: 'opencode',
  LOTSMAN_APP_CWD: at('work'),
  LOTSMAN_STANDIN_UNIQUE_ID: '1',
  LOTSMAN_STANDIN_PERMISSION: '1',
  LOTSMAN_STANDIN_DELAY_MS: '250',
};
for (const key of Object.keys(env))
  if (/^(LOTSMAN|KURIER)_(SESSION|MAIN|TOOLS|STATE|DATA)/.test(key)) delete env[key];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failed += 1;
};
async function until(what, look, ms = 40_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const found = look();
    if (found) return found;
  }
  throw new Error(`waited ${ms / 1000} s in vain: ${what}`);
}

/** The processes started with `variable` in their environment whose command line `matches`. */
function processes(variable, matches) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return (
          matches(readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')) &&
          readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(variable)
        );
      } catch {
        return false;
      }
    })
    .map(Number);
}
/** The windows of this run's own home, not the `gjsify run` above one: nobody else's can match. */
const windows = () =>
  processes(
    `HOME=${home}`,
    ([program, flag, entry]) =>
      /(^|\/)gjs(-console)?$/.test(program) && flag === '-m' && entry.endsWith('lotsman-app-dev.gjs.mjs'),
  );
/** Voices the window woke on this run's private bus. They outlive the bus and hold its output open. */
const voices = () =>
  processes(`HEADLESS_RUN_DISPLAY=${process.env.HEADLESS_RUN_DISPLAY}`, ([program]) =>
    /xdg-dbus-proxy$|bwrap$|speech-provider/.test(program),
  );
function launch(name, extra = {}) {
  const command = `exec "$0" run --exec "$1" >>"$2" 2>&1`;
  const args = [
    join(ROOT, 'node_modules/.bin/gjsify'),
    join(ROOT, 'app/dist/lotsman-app-dev.gjs.mjs'),
    at(`${name}.log`),
  ];
  spawn('sh', ['-c', command, ...args], {
    env: { ...env, ...extra },
    stdio: 'ignore',
    detached: true,
  }).unref();
}
const gone = (pid) => until(`${pid} ends`, () => !windows().includes(pid));
const quit = () => spawnSync('gapplication', ['action', APP_ID, 'quit'], { env });

const received = () =>
  readFileSync(wire, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const prompts = (since = 0) =>
  received()
    .filter(({ at: when, message }) => when >= since && message.method === 'session/prompt')
    .map(({ at: when, message }) => ({
      at: when,
      id: message.params.sessionId,
      text: message.params.prompt.map((block) => block.text ?? '').join('\n'),
    }));
const idOf = (word) => prompts().find(({ text }) => text.includes(word))?.id;
/** What proves a session's own requests, as its agent got it for `lotsman mcp`. */
function tokenOf(id) {
  const pid = received().findLast(({ message }) => message.params?.sessionId === id)?.pid;
  const opened = received().findLast((line) => line.pid === pid && line.message.params?.mcpServers)?.message;
  for (const server of opened?.params.mcpServers ?? [])
    for (const { name, value } of server.env ?? []) if (name === 'LOTSMAN_SESSION_TOKEN') return value;
  return undefined;
}
const inbox = controlInbox(stateDir);
async function ask(from, kind, args) {
  const token = await until(`a token for ${from}`, () => tokenOf(from));
  const id = inbox.submit(kind, { args, token });
  const answer = await inbox.wait(id, { maxPolls: 120 });
  if (!answer?.ok) throw new Error(`${kind}: ${answer?.text ?? 'no answer'}`);
}
async function start(from, title, prompt, root = false) {
  const settings = { agent: 'opencode', mode: 'auto', cwd: at('work'), title };
  await ask(from, 'session_start', { prompt: `${prompt} (${title})`, settings, ...(root ? { root } : {}) });
  return until(`${title} is prompted`, () => idOf(`(${title})`));
}
function shot(name) {
  if (process.env.PROBE_SHOT)
    spawnSync('gjs', [
      '-m',
      join(LIB, 'window-shot.js'),
      'capture',
      `${process.env.PROBE_SHOT}-${how}-${name}.png`,
    ]);
}
function click(where) {
  spawnSync('gjs', ['-m', join(LIB, 'headless-input.js'), 'click', ...where.split(',')]);
}

try {
  // A session to begin with, from a copy that then ends with nothing running.
  launch('first', { LOTSMAN_APP_THINKING: '1', LOTSMAN_APP_PROMPT: 'Synthetic beginning' });
  const open = await until('the first prompt', () => idOf('Synthetic beginning'));
  await sleep(4000);
  let [pid] = windows();
  quit();
  await gone(pid);

  const seed = [
    join(ROOT, 'scripts/continue-after-restart.mjs'),
    '--name',
    'lotsman-devel',
    '--ran-auto',
    open,
  ];
  const seeded = spawnSync(process.execPath, seed, { env, encoding: 'utf8' });
  check(seeded.status === 0, `the seed script takes the session (${(seeded.stdout + seeded.stderr).trim()})`);

  let since = Date.now();
  launch('second');
  await until('the seeded session goes on', () => prompts(since).some(({ id }) => id === open));
  check(true, 'a session named from outside goes on');
  // It runs in Manual until the person says otherwise, so its question waits: Allow.
  await sleep(4000);
  shot('seeded');
  check(
    !received().some(({ at: when, message }) => when >= since && message.result?.outcome),
    'and asks first',
  );
  click(process.env.PROBE_ALLOW_AT ?? '745,525');

  const other = await start(open, 'Other root', 'HANG', true);
  const child = await start(open, 'Child', 'HANG');
  const grandchild = await start(child, 'Grandchild', 'HANG');
  const idle = await start(open, 'Idle root', 'Say hello', true);
  const waited = await start(idle, 'Awaited child', 'HANG');
  await ask(child, 'session_send', { id: open, message: 'HANG on, please' });
  await until('the open session works again', () =>
    prompts().some(({ id, text }) => id === open && text.includes('HANG on')),
  );
  await sleep(4000);
  const record = JSON.parse(readFileSync(join(stateDir, 'interrupted.json'), 'utf8'));
  const cutOff = [open, other, child, grandchild, waited];
  check(
    cutOff.every((id) => record.sessions.some((entry) => entry.id === id)) &&
      record.sessions.length === cutOff.length,
    `the record names the ${cutOff.length} working sessions (it has ${record.sessions.length})`,
  );
  shot('before');

  [pid] = windows();
  since = Date.now();
  // As the tool files it: without a proof, and answered by the restart itself.
  if (how === 'restart') inbox.submit('restart');
  else if (how === 'crash') process.kill(pid, 'SIGKILL');
  else if (how === 'term') process.kill(pid, 'SIGTERM');
  else if (how === 'reboot') {
    for (const agent of processes(`HOME=${home}`, (args) => args.includes(at('agent.mjs'))))
      process.kill(agent, 'SIGTERM');
    await sleep(8000);
    process.kill(pid, 'SIGTERM');
  } else quit();
  await gone(pid);
  if (how !== 'restart') launch('third');
  const [next] = await until('the next copy', () => (windows().length ? windows() : null));
  check(next !== pid && windows().length === 1, 'one new copy runs');

  const answers = () =>
    received()
      .filter(({ at: when, message }) => when >= since && message.result?.outcome)
      .map(
        ({ at: when, message }) =>
          `+${((when - since) / 1000).toFixed(1)} s ${JSON.stringify(message.result.outcome)}`,
      );
  // A window that ends cancels its open questions; only a chosen option lets something happen.
  const allowed = () => answers().filter((line) => line.includes('selected'));
  const told = () => prompts(since).filter(({ text }) => text.includes('Lotsman'));
  if (how === 'quit') {
    await sleep(6000);
    check(prompts(since).length === 0, 'after a quit nothing goes on by itself');
    shot('offer');
    if (process.env.PROBE_CONTINUE_AT) click(process.env.PROBE_CONTINUE_AT);
  }
  await until('the first one goes on', () => told().length >= 1);
  await sleep(1500);
  shot('going-on');
  if (process.env.PROBE_AUTO_AT) {
    await until(
      'all are told',
      () => cutOff.every((id) => told().some((prompt) => prompt.id === id)),
      90_000,
    );
    await sleep(4000);
    shot('auto');
    check(allowed().length === 0, 'nothing is allowed before the yes, a parent woken by its child included');
    click(process.env.PROBE_AUTO_AT);
  }
  await until('all are told', () => cutOff.every((id) => told().some((prompt) => prompt.id === id)), 90_000);
  await sleep(10_000);
  shot('after');

  const now = prompts(since);
  const names = {
    [open]: 'open',
    [other]: 'other root',
    [child]: 'child',
    [grandchild]: 'grandchild',
    [idle]: 'idle root',
    [waited]: 'awaited child',
  };
  for (const { at: when, id, text } of now)
    console.log(
      `     +${((when - since) / 1000).toFixed(1)} s ${names[id] ?? id}: ${text.replaceAll('\n', ' ').slice(0, 400)}`,
    );
  const cut = now.filter(({ text }) => /\(version /i.test(text));
  for (const id of cutOff) {
    const times = cut.filter((prompt) => prompt.id === id).length;
    check(times === 1, `${names[id]} is told once (${times})`);
  }
  check(now[0]?.id === open, 'the open session goes first');
  if (process.env.PROBE_AUTO_AT)
    check(
      now.some(({ id, text }) => id === idle && text.includes('Awaited child')),
      'the idle root hears from its child',
    );
  console.log(`     permission answers: ${answers().join(', ') || 'none'}`);
  if (!process.env.PROBE_AUTO_AT) check(allowed().length === 0, 'nothing is allowed without the person');
} catch (error) {
  check(false, error.message);
  shot('failed');
} finally {
  for (const own of windows()) process.kill(own, 'SIGTERM');
  await sleep(1500);
  for (const own of windows()) process.kill(own, 'SIGKILL');
  for (const own of voices()) process.kill(own, 'SIGTERM');
  if (failed && !process.env.PROBE_SHOT)
    for (const log of ['first', 'second', 'third'])
      if (existsSync(at(`${log}.log`)))
        console.log(`--- ${log}\n${readFileSync(at(`${log}.log`), 'utf8').slice(-2500)}`);
  if (process.env.PROBE_KEEP) console.log(`kept: ${home}`);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
