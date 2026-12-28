/**
 * Runs `app/tests/probes/window-memory.ts` on a throwaway profile full of synthetic sessions.
 *
 * ```sh
 * cd app
 * ../node_modules/.bin/gjsify build tests/probes/window-memory.ts --app gjs --profile development --outfile dist/window-memory.gjs.mjs
 * node ../scripts/probes/window-memory.mjs <werkstatt>/scripts/headless-run [bundle]
 * ```
 *
 * `LOTSMAN_PROBE_SESSIONS` (300) sessions, `LOTSMAN_PROBE_LONG` (20) of them with a transcript of
 * `LOTSMAN_PROBE_LONG_KB` (3000); the watch file says what else it reads. Prints one line of JSON per step and at last
 * what was `kept` that should not be; then, or when a widget was used after its end, it fails.
 * `LOTSMAN_PROBE_LISTEN=1` lets a `lotsman listen` of this run host the chats, so that the window only views them;
 * it needs `dist/lotsman.gjs.mjs` (`gjsify workspace lotsman-cli build`).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [runner, bundle = 'dist/window-memory.gjs.mjs'] = process.argv.slice(2);
if (!runner) throw new Error('usage: window-memory.mjs <headless-run> [bundle]');
const number = (name, otherwise) => Number(process.env[`LOTSMAN_PROBE_${name}`] ?? otherwise);
const [sessions, long, longKb] = [number('SESSIONS', 300), number('LONG', 20), number('LONG_KB', 3000)];

const dir = mkdtempSync(join(tmpdir(), 'lotsman-window-memory-'));
const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const WORDS = 'Synthetic words about **boats**, `moorings` and tides – enough to wrap over a line or two. ';
function* turns(id, bytes, minutes) {
  let written = 0;
  for (let turn = 0; written < bytes; turn++) {
    const lines = [{ kind: 'user', text: `Question ${turn}`, at: at(minutes), sessionId: id, prompt: true }];
    for (let call = 0; call < 5; call++) {
      const tool = {
        kind: 'execute',
        title: `Survey pier ${turn}-${call}`,
        rawInput: { command: 'survey pier' },
      };
      const base = {
        kind: 'tool',
        text: tool.title,
        at: at(minutes),
        sessionId: id,
        toolCallId: `t${turn}-${call}`,
      };
      lines.push({ ...base, tool: { ...tool, status: 'pending' } });
      const content = [{ type: 'content', content: { type: 'text', text: WORDS.repeat(30) } }];
      lines.push({ ...base, tool: { ...tool, status: 'completed', content } });
    }
    for (let chunk = 0; chunk < 20; chunk++)
      lines.push({
        kind: 'agent',
        text: `${WORDS}${chunk % 5 === 4 ? '\n\n' : ''}`,
        at: at(minutes),
        sessionId: id,
      });
    for (const line of lines) {
      const text = `${JSON.stringify(line)}\n`;
      written += text.length;
      yield text;
    }
  }
}
/** `LOTSMAN_PROBE_NOTES` lines about finished scripts at the end of each long chat, with a long command each. */
function* taskNotes(id, minutes) {
  const [from, to] = [at(minutes + 3), at(minutes)];
  for (let n = 0; n < number('NOTES', 0); n++) {
    const title = `${n} ${'cd ~/fixture; ./survey --all 2>&1 | tail -5 && echo done; '.repeat(7)}`;
    const task = { event: 'ended', kind: 'script', state: 'completed', title, from, to };
    const text = `Background script finished after 3 min: ${title}`;
    yield `${JSON.stringify({ kind: 'system', text, at: to, sessionId: id, task })}\n`;
  }
}
const data = join(dir, 'data');
mkdirSync(join(data, 'sessions.d'), { recursive: true, mode: 0o700 });
writeFileSync(join(data, 'sessions.json'), '{"version":2,"layout":"sessions.d"}\n');
for (let i = 0; i < sessions; i++) {
  const isLong = i < long;
  const id = isLong ? `ses_long_${i}` : `ses_short_${i - long}`;
  const minutes = i * 7;
  const head = {
    id,
    agent: 'stand-in',
    principal: 'local',
    cwd: dir,
    title: isLong ? `Long ${i}` : `Short ${i - long}`,
    createdAt: at(minutes),
    updatedAt: at(minutes),
    ...(i >= long && i % 4 === 3 ? { parent: `ses_short_${i - long - 1}` } : {}),
  };
  writeFileSync(join(data, 'sessions.d', `${id}.json`), `${JSON.stringify(head, null, 2)}\n`);
  writeFileSync(
    join(data, 'sessions.d', `${id}.jsonl`),
    [...turns(id, isLong ? longKb * 1024 : 4096, minutes), ...(isLong ? taskNotes(id, minutes) : [])].join(
      '',
    ),
  );
}

const env = {
  ...process.env,
  LOTSMAN_PROBE_DIR: dir,
  LOTSMAN_PROBE_LONG: String(long),
  LOTSMAN_DATA_DIR: data,
  LOTSMAN_STATE_DIR: join(dir, 'state'),
  // Nothing of the person's own: no settings, no agents' folders, no cache, no paired devices.
  HOME: dir,
  XDG_DATA_HOME: join(dir, 'xdg-data'),
  XDG_CONFIG_HOME: join(dir, 'xdg-config'),
  XDG_STATE_HOME: join(dir, 'xdg-state'),
  XDG_CACHE_HOME: join(dir, 'xdg-cache'),
  XDG_RUNTIME_DIR: join(dir, 'run'),
  GIO_USE_VFS: 'local',
  LOTSMAN_DEVICES: '0',
  LOTSMAN_APP_AGENT: 'stand-in',
  LOTSMAN_APP_NO_OPTIONS_PROBE: '1',
  LOTSMAN_STANDIN_CONFIG: '1',
  LOTSMAN_STANDIN_MARKDOWN: '1',
  LOTSMAN_STANDIN_DELAY_MS: process.env.LOTSMAN_STANDIN_DELAY_MS ?? '5',
};
mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
const gjsify = resolve('../node_modules/.bin/gjsify');
let code = 1;
let listen;
try {
  if (process.env.LOTSMAN_PROBE_LISTEN === '1') {
    listen = spawn(gjsify, ['run', '--exec', 'dist/lotsman.gjs.mjs', 'listen'], {
      env: { ...env, LOTSMAN_PROFILE: 'development' },
      stdio: process.env.LOTSMAN_PROBE_LOG ? 'inherit' : 'ignore',
      // A group of its own: `gjsify run` does not hand a signal on to the program it starts.
      detached: true,
    });
    const sockets = join(env.XDG_RUNTIME_DIR, 'lotsman');
    const hosts = () => existsSync(sockets) && readdirSync(sockets).some((name) => name.startsWith('host-'));
    for (let tries = 0; !hosts(); tries++) {
      if (tries === 100) throw new Error('lotsman listen does not host');
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  const window = spawn(resolve(runner), ['--size', '1280x800', '--', gjsify, 'run', bundle], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  let kept;
  for (const stream of [window.stdout, window.stderr])
    createInterface({ input: stream }).on('line', (line) => {
      if (process.env.LOTSMAN_PROBE_LOG) console.error(line);
      if (!line.startsWith('PROBE ')) return void log.push(line);
      console.log(line.slice(6));
      kept = JSON.parse(line.slice(6)).kept ?? kept;
    });
  const late = setTimeout(() => window.kill(), number('TIMEOUT', 170) * 1000);
  await new Promise((done) => window.on('close', done));
  clearTimeout(late);
  // GJS's own words for a widget used after it was let go, and GTK's for anything done wrong with one.
  const wrong = log.filter((line) => /has been already (disposed|finalized)|CRITICAL/.test(line));
  const kinds = [
    ...new Set(wrong.map((line) => line.replace(/^.*?\d\d\.\d+: /, '').replace(/0x[0-9a-f]+/g, ''))),
  ];
  if (wrong.length > 0) console.log(JSON.stringify({ wrong: wrong.length, kinds: kinds.slice(0, 8) }));
  // Not told at all: it ended before its last step.
  if (kept === undefined) console.error(log.slice(-30).join('\n'));
  if (kept === 'nothing' && wrong.length === 0) code = 0;
} finally {
  if (listen?.pid) {
    const gone = new Promise((done) => listen.on('close', done));
    process.kill(-listen.pid);
    await gone;
  }
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
