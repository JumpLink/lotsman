#!/usr/bin/env node
/**
 * Interrupted sessions go on, end to end (ADR 0045): the real window, the stand-in agent, a throwaway home.
 *
 *   gjsify workspace lotsman-cli build && gjsify workspace lotsman-cli build:app:dev
 *   <werkstatt>/scripts/headless-run --size 900x700 -- node scripts/probes/continue-sessions.mjs restart|crash|term|reboot|quit|listen|listen-alone|folder|listen-folder|listen-dies
 *
 * It names a first session with `scripts/continue-after-restart.mjs`, as for a copy too old to record its
 * own, then has the agents start five more: two roots, a child, a grandchild, and the child of a root whose
 * own turn is over. All but that root are mid-turn when the window is restarted, killed (`crash`: SIGKILL,
 * `term`: SIGTERM, `reboot`: SIGTERM to the agents first and to the window 8 s later) or quit. Every cut
 * off session must be told exactly once, and the idle root must still hear from its child.
 *
 * In `listen` and `listen-alone` a `lotsman listen` of this run hosts the chats, and nothing is named from
 * outside. `listen` restarts it and the window together, with agents slow enough that the window finds some
 * sessions still waiting; `listen-alone` starts the window again only once all of them went on. The mode of
 * every session is read at the host throughout: Manual until the click on "Use Auto", whatever the stored
 * default is, with a card for every permission request.
 *
 * `folder` is about questions the person had not answered when the window was killed: one session whose
 * folder is removed meanwhile, which must start no agent, show a card and tell its parent, and one whose
 * folder is still there, which must be told that it got no answer. `PROBE_DISMISS_AT=X,Y` then dismisses the card;
 * `PROBE_FOLDER_AT=X,Y` clicks "Create the Folder and Go On" on it instead, and the session must go on.
 * `listen-folder` is the same with the chats in a `lotsman listen` of this run, which is killed with the window.
 *
 * Without either, a fourth start must leave the session standing still that was going on alone when the window was
 * killed, and go on with the other; `PROBE_STANDING_AT=X,Y` clicks "Continue All" on that notice.
 *
 * `listen-dies` is a `listen` that is killed while the window stays open, shortly after a restart somebody asked
 * for: the same window must go on with every session, once.
 *
 * `PROBE_KEEP_AUTO=1` runs `restart`, `crash`, `term` or `listen-alone` with the person's choice that sessions go
 * on in Auto after every restart: exactly those that ran in Auto do, one in Manual stays in it, nothing is
 * asked. `PROBE_ALWAYS_AT=X,Y` makes that choice on the card of the first session instead, by a click on
 * "Always", and the rest of the run then checks the same.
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
import { connectLink, LinkCaller, readHostFile } from '../../packages/core/src/host/local-link.ts';

const how = process.argv[2];
const inListen = how?.startsWith('listen') === true;
const LISTEN = ['listen', 'listen-alone', 'listen-folder', 'listen-dies'];
if (![...LISTEN, 'restart', 'crash', 'term', 'reboot', 'quit', 'folder'].includes(how)) {
  console.error(
    'usage: continue-sessions.mjs restart|crash|term|reboot|quit|listen|listen-alone|folder|listen-folder|listen-dies',
  );
  process.exit(2);
}
const LIB = process.env.HEADLESS_RUN_LIB;
if (!LIB) {
  console.error('run this under headless-run: it opens a real window');
  process.exit(2);
}

let keepAuto = process.env.PROBE_KEEP_AUTO === '1';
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
  JSON.stringify({
    version: 1,
    permissionMode: 'auto',
    mainSession: { default: { maxChildren: 9 } },
    ...(keepAuto ? { autoAfterRestart: true } : {}),
  }),
);
for (const [file, value] of [
  ['users.json', { version: 1, users: [{ id: 'me', addresses: [] }] }],
  ['profiles.json', { version: 1, profiles: [{ id: 'public', data: 'public' }] }],
])
  writeFileSync(at('config/lotsman-devel', file), JSON.stringify(value), { mode: 0o600 });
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
  )
  .replace(
    /(case 'session\/resume':[\s\S]*?)return reply\(id, (sessionState\(String\(params.sessionId \?\? SESSION_ID\)\))\);/,
    '$1return void setTimeout(() => reply(id, $2), Number(process.env.PROBE_LOAD_MS ?? 0));',
  );
if (!standIn.includes('PROBE_LOAD_MS')) throw new Error('the stand-in changed: its reopening is not slowed');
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
/** The `lotsman listen` of this run's own home. */
const listeners = () =>
  processes(
    `HOME=${home}`,
    ([program, flag, entry, command]) =>
      /(^|\/)gjs(-console)?$/.test(program) &&
      flag === '-m' &&
      entry.endsWith('lotsman.gjs.mjs') &&
      command === 'listen',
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
async function startListen(name, extra = {}) {
  spawn(
    'sh',
    [
      '-c',
      `exec "$0" run --exec "$1" listen >>"$2" 2>&1`,
      join(ROOT, 'node_modules/.bin/gjsify'),
      join(ROOT, 'app/dist/lotsman.gjs.mjs'),
      at(`${name}.log`),
    ],
    { env: { ...env, LOTSMAN_PROFILE: 'development', ...extra }, stdio: 'ignore', detached: true },
  ).unref();
  await until('listen hosts the sessions', () => {
    const address = hostAddress();
    return address && listeners().includes(address.pid);
  });
}
function hostAddress() {
  const dir = at('run/lotsman');
  const file = existsSync(dir) && readdirSync(dir).find((name) => /^host-.*\.json$/.test(name));
  return file ? readHostFile(join(dir, file)) : null;
}
/** Ask the host as a window of this machine does. */
async function onHost(work) {
  const caller = new LinkCaller(await connectLink(hostAddress()));
  try {
    return await work(caller);
  } finally {
    caller.link.close();
  }
}
/** Each live session at the host: its mode, its status and its open cards. */
const atHost = () =>
  onHost(async (caller) => {
    const live = new Map();
    for (const { id, status, cards } of await caller.call('list', {})) {
      const { sub, state } = await caller.call('attach', { id });
      await caller.call('detach', { sub });
      live.set(id, { mode: state.permissionMode, status, cards });
    }
    return live;
  });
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
async function start(from, title, prompt, root = false, over = {}) {
  const settings = { agent: 'opencode', mode: 'auto', cwd: at('work'), title, ...over };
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

/** Name `open` with the seed script, as for a copy too old for a record, and let the next copy go on with it. */
async function seed(open) {
  const [pid] = windows();
  quit();
  await gone(pid);
  const args = [
    join(ROOT, 'scripts/continue-after-restart.mjs'),
    '--name',
    'lotsman-devel',
    '--ran-auto',
    open,
  ];
  const seeded = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  check(seeded.status === 0, `the seed script takes the session (${(seeded.stdout + seeded.stderr).trim()})`);

  const since = Date.now();
  launch('second');
  await until('the seeded session goes on', () => prompts(since).some(({ id }) => id === open));
  check(true, 'a session named from outside goes on');
  await sleep(4000);
  shot('seeded');
  // By the person's choice it is in Auto again, and what Auto allows is not asked.
  if (keepAuto) return;
  // It runs in Manual until the person says otherwise, so its question waits: Allow.
  check(
    !received().some(({ at: when, message }) => when >= since && message.result?.outcome),
    'and asks first',
  );
  if (process.env.PROBE_ALWAYS_AT) {
    const settings = () => JSON.parse(readFileSync(at('config/lotsman-devel/settings.json'), 'utf8'));
    check(settings().autoAfterRestart === undefined, 'the choice is off until it is made');
    click(process.env.PROBE_ALWAYS_AT);
    await sleep(1500);
    keepAuto = settings().autoAfterRestart === true;
    check(keepAuto, '"Always" stores it');
    shot('always');
    check(
      !received().some(({ at: when, message }) => when >= since && message.result?.outcome),
      'and answers no card that was open already',
    );
  }
  click(process.env.PROBE_ALLOW_AT ?? '745,525');
}

/**
 * The restart with the chats in `listen`, checked at the host itself. Ends the run's own `listen` and window,
 * and starts them again.
 */
async function restartListen({ cutOff, names, open, other }) {
  const inAuto = (id) => keepAuto && id !== other;
  const [oldWindow] = windows();
  const [oldListen] = listeners();
  const journal = JSON.parse(readFileSync(join(stateDir, 'hosted-turns.json'), 'utf8'));
  check(
    cutOff.every((id) => id in journal) && Object.keys(journal).length === cutOff.length,
    `listen's journal names the ${cutOff.length} working sessions`,
  );
  const since = Date.now();
  process.kill(oldWindow, 'SIGTERM');
  process.kill(oldListen, 'SIGTERM');
  await gone(oldWindow);
  await until('listen ends', () => !listeners().includes(oldListen));

  // Every mode the host ever reports, and every permission that was granted, until the click.
  const seen = new Map();
  const look = async () => {
    const live = await atHost();
    for (const [id, { mode }] of live) seen.set(id, (seen.get(id) ?? new Set()).add(mode));
    return live;
  };
  const granted = (after) =>
    received().filter(
      ({ at: when, message }) => when >= after && message.result?.outcome?.outcome === 'selected',
    ).length;
  const told = (id) => prompts(since).filter((prompt) => prompt.id === id && /\(version /i.test(prompt.text));
  const allTold = async () => {
    await look();
    return cutOff.every((id) => told(id).length > 0);
  };
  const patiently = async (what, ready, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) if (await ready()) return true;
    check(false, `waited ${ms / 1000} s in vain: ${what}`);
    return false;
  };

  await startListen('listen-2', { PROBE_LOAD_MS: how === 'listen' ? '4000' : '0' });
  let early = null;
  if (how === 'listen') {
    launch('second');
    await until('the next window', () => windows().length === 1);
    // An agent already going on writes to a session that still waits for its place.
    await until('the first one goes on', () => cutOff.some((id) => told(id).length > 0));
    const from = cutOff.find((id) => told(id).length > 0);
    early = cutOff.findLast((id) => told(id).length === 0 && id !== open) ?? null;
    if (early) await ask(from, 'session_send', { id: early, message: 'Early word' });
    console.log(`     "Early word" goes to: ${early ? names[early] : 'nobody, none waits any more'}`);
  }
  await patiently('all are told', allTold, 90_000);
  if (how === 'listen-alone') {
    await sleep(3000);
    const live = await look();
    check(
      cutOff.every((id) => live.get(id)?.cards.length === (inAuto(id) ? 0 : 1)),
      `without a window each one ${keepAuto ? 'in Manual ' : ''}waits with a card`,
    );
    launch('second');
    await until('the next window', () => windows().length === 1);
  }
  await sleep(6000);
  shot('auto');
  let live = await look();
  for (const id of cutOff) {
    const modes = [...(seen.get(id) ?? ['never seen'])].join(', ');
    check(told(id).length === 1, `${names[id]} is told once (${told(id).length})`);
    const wanted = inAuto(id) ? 'auto' : 'manual';
    check(modes.split(', ').at(-1) === wanted, `${names[id]} is in ${wanted} at the host (${modes})`);
    if (!inAuto(id)) check(modes === 'manual', 'all along');
  }
  if (keepAuto) return report(prompts(since), since, names);
  check(
    cutOff.every((id) => live.get(id)?.cards.length === 1),
    'every permission request is an open card',
  );
  check(granted(since) === 0, `nothing is allowed before the click (${granted(since)})`);

  // The click is only for sessions the window went on with. What `listen` began alone stays in Manual.
  if (how === 'listen') {
    click(process.env.PROBE_AUTO_AT ?? '130,279');
    await sleep(3000);
    shot('after');
    live = await look();
    const auto = cutOff.filter((id) => live.get(id)?.mode === 'auto').length;
    check(auto === cutOff.length, `"Use Auto" puts the ${cutOff.length} into Auto at the host (${auto})`);
    check(granted(since) === 0, 'and answers no card that was open already');
  }

  // A message to a session that is busy and has no chat in the window waits for its turn and is not lost.
  await ask(open, 'session_send', { id: other, message: 'Later word' });
  await sleep(3000);
  const answered = Date.now();
  let byHand = 0;
  await onHost(async (caller) => {
    for (const [id, { cards }] of live)
      for (const question of cards)
        if (await caller.call('answer', { id, question, option: 'allow_once' })) byHand += 1;
  });
  await patiently(
    'the later message',
    () => prompts(answered).some(({ text }) => text.includes('Later word')),
    20_000,
  );
  await sleep(4000);
  const words = (word) => prompts(since).filter(({ text }) => text.includes(word)).length;
  check(words('Later word') === 1, `the message to a busy session arrives once (${words('Later word')})`);
  if (early)
    check(
      words('Early word') === 1,
      `the message to a waiting session arrives once (${words('Early word')})`,
    );
  if (how === 'listen')
    check(granted(answered) > byHand, 'and in Auto its permission is answered without a card');
  else {
    check(granted(answered) === byHand, `and in Manual its permission is a card again (${byHand} by hand)`);
    check((await look()).get(other)?.mode === 'manual', 'which the next window does not change');
  }
  shot('end');
  report(prompts(since), since, names);
}

/**
 * `listen` is killed while the window stays open, shortly after both were restarted on request. The very window
 * that was there must go on with every session, and be of use afterwards.
 */
async function listenDies({ cutOff, names, open }) {
  const told = (id, since) =>
    prompts(since).filter((prompt) => prompt.id === id && /\(version /i.test(prompt.text)).length;
  const all = (since) => cutOff.every((id) => told(id, since) > 0);
  const asked = Date.now();
  const [oldWindow] = windows();
  const [oldListen] = listeners();
  process.kill(oldWindow, 'SIGTERM');
  process.kill(oldListen, 'SIGTERM');
  await gone(oldWindow);
  await until('listen ends', () => !listeners().includes(oldListen));
  await startListen('listen-2');
  launch('second');
  await until('all go on after the restart', () => all(asked), 60_000);
  await sleep(2000);

  const [window] = windows();
  const [host] = listeners();
  const since = Date.now();
  process.kill(host, 'SIGKILL');
  await until('listen is gone', () => !listeners().includes(host));
  await sleep(1500);
  shot('dead');
  await startListen('listen-3');
  await until('all go on after the death', () => all(since), 25_000);
  await sleep(3000);
  shot('back');
  check(windows().join() === String(window), 'the window is the one that was there');
  for (const id of cutOff)
    check(told(id, since) === 1, `${names[id]} is told once after the death (${told(id, since)})`);
  const live = await atHost();
  check(
    cutOff.every((id) => live.get(id)?.mode === 'manual' && live.get(id).cards.length === 1),
    'each one is in Manual, with a card',
  );
  await ask(open, 'session_send', { id: cutOff[1], message: 'Later word' });
  await onHost(async (caller) => {
    const { cards } = live.get(cutOff[1]) ?? { cards: [] };
    for (const question of cards)
      await caller.call('answer', { id: cutOff[1], question, option: 'allow_once' });
  });
  await until(
    'a message reaches a session',
    () => prompts(since).some(({ text }) => text.includes('Later word')),
    15_000,
  );
  check(true, 'the window still delivers a message');
  report(prompts(since), since, names);
}

const recorded = () => {
  const file = join(stateDir, 'interrupted.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { sessions: [] };
};

/** Two sessions wait for the person, the window is killed, and the folder of one of them goes. */
async function lostFolder(open) {
  const manual = { mode: 'manual' };
  mkdirSync(at('tree'));
  const lost = await start(open, 'Lost tree', 'Say hello', false, { ...manual, cwd: at('tree') });
  const asker = await start(open, 'Asker', 'Say hello', false, manual);
  const { lastCwd } = JSON.parse(readFileSync(at('config/lotsman-devel/settings.json'), 'utf8'));
  check(lastCwd === undefined, `an agent's folder is not the next default (${lastCwd ?? 'none'})`);
  const journal = join(stateDir, 'hosted-turns.json');
  const hosted = () => (inListen && existsSync(journal) ? JSON.parse(readFileSync(journal, 'utf8')) : {});
  const asks = (id) => recorded().sessions.find((entry) => entry.id === id)?.asked ?? hosted()[id]?.asked;
  await until('both questions are on record', () => asks(lost) && asks(asker));
  console.log(`     on record: ${asks(lost)}`);
  rmSync(at('tree'), { recursive: true });

  const next = async (name) => {
    const [pid] = windows();
    process.kill(pid, 'SIGKILL');
    await gone(pid);
    if (inListen) {
      const [host] = listeners();
      process.kill(host, 'SIGKILL');
      await until('listen ends', () => !listeners().includes(host));
    }
    const since = Date.now();
    if (inListen) await startListen(`listen-${name}`);
    launch(name);
    await until('the next window', () => windows().length === 1);
    return since;
  };
  const since = await next('second');
  const to = (id) => prompts(since).filter((prompt) => prompt.id === id);
  await until('the other session goes on', () => to(asker).length > 0);
  await until('the parent is told', () => to(open).some(({ text }) => text.includes('Lost tree')));
  await sleep(3000);
  shot('card');
  const text = to(asker)[0].text;
  check(
    to(asker).length === 1 && /not answered|unbeantwortet/.test(text),
    'the session that goes on is told once',
  );
  const reached = received().filter(
    ({ at: when, message }) => when >= since && message.params?.sessionId === lost,
  );
  check(reached.length === 0, `no agent is started for the one without a folder (${reached.length})`);
  const notice = to(open)[0]?.text ?? '';
  check(!notice.includes(`"Lost tree" (${lost})\n`) && notice.includes('Asker'), 'nor is it said to go on');
  check(notice.includes(at('tree')) && notice.includes('not answered'), 'its parent learns why');
  const answered = received().filter(
    ({ at: when, message }) => when >= since && message.result?.outcome?.outcome === 'selected',
  );
  check(answered.length === 0, `nothing was allowed (${answered.length})`);
  check(
    recorded()
      .lost?.map(({ id }) => id)
      .join() === lost,
    'its question is kept for the person',
  );

  const again = await next('third');
  await sleep(5000);
  shot('card-again');
  check(recorded().lost?.[0]?.id === lost, 'over another restart too');
  // Killed twice within minutes, and either of the two may be the reason.
  const told = [open, asker].filter((id) => prompts(again).some((prompt) => prompt.id === id));
  check(told.length === 1, `the two that ran both times go on one at a time (${told.length})`);
  check(!!asks(asker), 'and the question of the one that waits is still on record');
  if (process.env.PROBE_FOLDER_AT) {
    check(!existsSync(at('tree')), 'nothing makes the folder by itself');
    const tapped = Date.now();
    click(process.env.PROBE_FOLDER_AT);
    const went = () => prompts(tapped).filter((prompt) => prompt.id === lost);
    await until('the session without a folder goes on', () => went().length > 0, 20_000);
    await sleep(3000);
    shot('folder-made');
    check(existsSync(at('tree')) && readdirSync(at('tree')).length === 0, 'the tap makes the folder, empty');
    const words = went()[0]?.text ?? '';
    check(went().length === 1, `its session goes on, once (${went().length})`);
    check(words.includes(at('tree')) && words.includes('it is empty'), 'the agent is told about its folder');
    check(words.includes('not answered'), 'and that its question got no answer');
    check(!recorded().lost?.some(({ id }) => id === lost), 'and the card is gone');
  } else if (process.env.PROBE_DISMISS_AT) {
    click(process.env.PROBE_DISMISS_AT);
    await sleep(1500);
    shot('dismissed');
    check(!recorded().lost?.some(({ id }) => id === lost), 'until the card is dismissed');
  } else {
    // It was alone on trial, so this time it is known which one it was.
    const [guilty] = told;
    const other = guilty === open ? asker : open;
    const last = await next('fourth');
    const reached = (id, from = last) => prompts(from).some((prompt) => prompt.id === id);
    await until('the other one goes on', () => reached(other));
    await sleep(3000);
    shot('standing');
    const still = recorded()
      .sessions.filter((entry) => entry.still)
      .map(({ id }) => id);
    check(!reached(guilty), 'the one that was going on alone is not started again');
    check(still.join() === guilty, `and it alone is on record as standing still (${still.length})`);
    if (process.env.PROBE_STANDING_AT) {
      click(process.env.PROBE_STANDING_AT);
      await until('it goes on at the tap', () => reached(guilty), 20_000);
      await sleep(1500);
      shot('standing-gone');
      check(!recorded().sessions.some((entry) => entry.still), 'and nothing stands still any more');
    }
  }
}

function report(now, since, names) {
  for (const { at: when, id, text } of now)
    console.log(
      `     +${((when - since) / 1000).toFixed(1)} s ${names[id] ?? id}: ${text.replaceAll('\n', ' ').slice(0, 400)}`,
    );
}

try {
  // A session to begin with, from a copy that then ends with nothing running.
  if (inListen) await startListen('listen-1');
  launch('first', { LOTSMAN_APP_THINKING: '1', LOTSMAN_APP_PROMPT: 'Synthetic beginning' });
  const open = await until('the first prompt', () => idOf('Synthetic beginning'));
  await sleep(4000);
  let pid;
  let since;
  if (how === 'folder' || how === 'listen-folder') await lostFolder(open);
  else {
    if (!inListen) await seed(open);

    // With the choice for Auto one session is in Manual, and must stay there.
    const other = await start(open, 'Other root', 'HANG', true, keepAuto ? { mode: 'manual' } : {});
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

    const names = {
      [open]: 'open',
      [other]: 'other root',
      [child]: 'child',
      [grandchild]: 'grandchild',
      [idle]: 'idle root',
      [waited]: 'awaited child',
    };

    if (how === 'listen-dies') await listenDies({ cutOff, names, open });
    else if (inListen) await restartListen({ cutOff, names, open, other });
    else {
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
        check(
          allowed().length === 0,
          'nothing is allowed before the yes, a parent woken by its child included',
        );
        click(process.env.PROBE_AUTO_AT);
      }
      await until(
        'all are told',
        () => cutOff.every((id) => told().some((prompt) => prompt.id === id)),
        90_000,
      );
      await sleep(10_000);
      shot('after');

      const now = prompts(since);
      report(now, since, names);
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
      if (keepAuto) {
        // Each session has an agent of its own, so its process says whose request was allowed.
        const pidOf = (id) =>
          received().findLast(({ at: when, message }) => when >= since && message.params?.sessionId === id)
            ?.pid;
        const granted = new Set(
          received()
            .filter(
              ({ at: when, message }) => when >= since && message.result?.outcome?.outcome === 'selected',
            )
            .map(({ pid: agent }) => agent),
        );
        for (const id of [...cutOff, idle]) {
          const auto = granted.has(pidOf(id));
          check(auto === (id !== other), `${names[id]} goes on in ${auto ? 'Auto' : 'Manual'}`);
        }
      } else if (!process.env.PROBE_AUTO_AT)
        check(allowed().length === 0, 'nothing is allowed without the person');
    }
  }
} catch (error) {
  check(false, error.message);
  shot('failed');
} finally {
  for (const own of [...windows(), ...listeners()]) process.kill(own, 'SIGTERM');
  await sleep(1500);
  for (const own of [...windows(), ...listeners()]) process.kill(own, 'SIGKILL');
  for (const own of voices()) process.kill(own, 'SIGTERM');
  if (failed)
    for (const log of ['listen-1', 'listen-2', 'listen-3', 'first', 'second', 'third'])
      if (existsSync(at(`${log}.log`)))
        console.log(`--- ${log}\n${readFileSync(at(`${log}.log`), 'utf8').slice(-2500)}`);
  if (process.env.PROBE_KEEP) console.log(`kept: ${home}`);
  else rmSync(home, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
