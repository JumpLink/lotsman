#!/usr/bin/env node
/**
 * What the real agents do with `TMPDIR` (ADR 0057 point 18): whether their shell and their MCP servers inherit
 * it, and what each leaves in it and in `/tmp`. No login, no cost, none of the person's files: a throwaway home,
 * a local stand-in for the model API, and a `/tmp` of its own that goes with the probe.
 *
 * Usage: node scripts/probes/acp-tmpdir.mjs claude|opencode|pi [length of the folder's path]
 *   PROBE_OWN=/somewhere  Claude Code's settings.json sets a TMPDIR of its own: does that one win?
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { AGENTS, fakeApi, openCodeConfig, runMcpServer } from './mcp-bench.mjs';

const SELF = fileURLToPath(import.meta.url);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Again with no network but this computer and with an empty `/tmp`, so nothing is left in the real one. */
function apart() {
  if (process.env.PROBE_APART) return;
  const { status } = spawnSync(
    'unshare',
    [
      '-rnm',
      'sh',
      '-c',
      'ip link set lo up && mount -t tmpfs tmpfs /tmp && exec "$@"',
      'sh',
      process.execPath,
      ...process.argv.slice(1),
    ],
    { stdio: 'inherit', env: { ...process.env, PROBE_APART: '1' } },
  );
  process.exit(status ?? 1);
}

/** Names only, and Node's compile cache as one: it is many files. */
const tree = (dir, depth = 3) =>
  !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const kind = entry.isDirectory() ? '/' : entry.isSocket() ? ' (socket)' : '';
        const below =
          entry.isDirectory() && depth > 1 && entry.name !== 'node-compile-cache'
            ? tree(join(dir, entry.name), depth - 1)
            : [];
        return [`${entry.name}${kind}`, ...below.map((one) => `${entry.name}/${one}`)];
      });

async function look(id, length) {
  const root = mkdtempSync('/tmp/p-');
  const home = join(root, 'home');
  const cwd = join(home, 'project');
  const pi = join(root, 'pi');
  const config = join(root, 'config', 'opencode');
  let own = join(root, 'own');
  if (length > own.length) own += `/${'x'.repeat(length - own.length - 1)}`;
  const log = join(root, 'mcp.log');
  const said = join(root, 'shell.log');
  for (const dir of [cwd, pi, config, own]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const api = await fakeApi([]);
  const url = `http://127.0.0.1:${api.address().port}`;
  const write = (file, value) => writeFileSync(file, JSON.stringify(value));
  write(join(config, 'opencode.json'), openCodeConfig(url));
  write(join(pi, 'models.json'), { providers: { anthropic: { baseUrl: url } } });
  write(join(pi, 'settings.json'), {
    defaultProvider: 'anthropic',
    defaultModel: 'claude-sonnet-4-5',
    packages: [resolve('pi-extension')],
  });
  write(join(pi, 'trust.json'), { [cwd]: true });
  write(join(home, '.claude.json'), { hasCompletedOnboarding: true });
  if (process.env.PROBE_OWN) {
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(process.env.PROBE_OWN, { recursive: true });
    write(join(home, '.claude', 'settings.json'), { env: { TMPDIR: process.env.PROBE_OWN } });
  }
  const server = { command: process.execPath, args: [SELF, '--mcp'] };
  const serverEnv = { PROBE_LOG: log, PROBE_NAME: 'one' };
  const agent = spawn(AGENTS[id].program, AGENTS[id].args, {
    cwd,
    stdio: ['pipe', 'pipe', process.env.PROBE_STDERR ? 'inherit' : 'ignore'],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: own,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_CACHE_HOME: join(root, 'cache'),
      XDG_STATE_HOME: join(root, 'state'),
      PI_CODING_AGENT_DIR: pi,
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_API_KEY: 'none',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      LOTSMAN_MCP_SERVERS: JSON.stringify([{ name: 'one', config: { ...server, env: serverEnv } }]),
    },
  });
  const waiting = new Map();
  createInterface({ input: agent.stdout }).on('line', (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id !== undefined && !m.method) waiting.get(m.id)?.(m);
    else if (m.method === 'session/request_permission') {
      const { optionId } = m.params.options.find(({ kind }) => kind === 'allow_once');
      const result = { outcome: { outcome: 'selected', optionId } };
      agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n`);
    }
  });
  let n = 0;
  const call = (method, params) =>
    new Promise((done, fail) => {
      const rpc = ++n;
      const timer = setTimeout(() => fail(new Error(`${method}: no answer in 60 s`)), 60_000);
      waiting.set(rpc, (m) => {
        clearTimeout(timer);
        if (m.error) fail(new Error(`${method}: ${JSON.stringify(m.error)}`));
        else done(m.result);
      });
      agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rpc, method, params })}\n`);
    });
  await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const env = Object.entries(serverEnv).map(([name, value]) => ({ name, value }));
  const { sessionId } = await call('session/new', { cwd, mcpServers: [{ name: 'one', ...server, env }] });
  const command = `echo $TMPDIR > ${said}; mktemp >> ${said}`;
  await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `SHELL: ${command} END` }] });
  await pause(2000);
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : 'nothing');
  const show = (text) => text.replaceAll(own, '$TMPDIR').replaceAll('\n', ' | ');
  console.log(`${id}, a folder of ${own.length} bytes`);
  console.log('  shell sees      ', show(read(said)));
  console.log('  MCP server sees ', show(read(log).split(' ').at(-1)));
  console.log('  in $TMPDIR      ', tree(own).join('  ') || 'nothing');
  console.log(
    '  in /tmp         ',
    tree('/tmp')
      .filter((one) => !one.startsWith('p-'))
      .join('  ') || 'nothing',
  );
  const gone = new Promise((done) => agent.once('exit', done));
  agent.kill();
  await Promise.race([gone, pause(5000)]);
  await pause(500);
  console.log('  $TMPDIR after   ', tree(own).join('  ') || 'nothing');
  console.log(
    '  its size        ',
    spawnSync('du', ['-sk', own], { encoding: 'utf8' }).stdout.split('\t')[0],
    'KiB',
  );
  api.close();
  api.closeAllConnections();
}

if (process.argv[2] === '--mcp') runMcpServer();
else {
  const [id, length = '0'] = process.argv.slice(2);
  if (!AGENTS[id]) throw new Error('usage: claude|opencode|pi [length]');
  apart();
  await look(id, Number(length));
  process.exit(0);
}
