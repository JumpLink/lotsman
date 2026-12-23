#!/usr/bin/env node
/**
 * Does what an agent's own files name really stay off when Lotsman says so (ADR 0052 point 8)? Counted on
 * the real agents by the processes that start, never by what an adapter says it accepts: the servers here
 * write their start into a file. No login, no cost, none of the person's files: a throwaway HOME and a local
 * stand-in for the model API.
 *
 * The folder tree is the one that made a switched-off server run: a parent folder with `.mcp.json` and
 * `enableAllProjectMcpServers`, the session two folders below it. The rule itself is not copied here: it is
 * the code Lotsman runs (`packages/core/src/agents/own-mcp.ts`).
 *
 *   hold   every way a session reaches the agent (new, resume, load in a new process), with the agent's own
 *          servers on and off; for Claude Code also a subagent whose file names a server
 *   cost   processes and memory (PSS) of one session with nine servers: all, one, only Lotsman's
 *   files  which files the agent loads from, one server per place
 *
 * Exits with 1 when something started that should not have.
 *
 * Usage: node scripts/probes/acp-mcp-own-files.mjs claude|opencode|pi [hold|cost|files]
 */
import { spawn } from 'node:child_process';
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
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { withMcpHold } from '../../packages/core/src/agents/own-mcp.ts';
import { sessionMeta } from '../../packages/core/src/session-meta.ts';
import { ownMcpServers } from '../../packages/core/src/agents/own-mcp-files.ts';
import { AGENTS, fakeApi, runMcpServer } from './mcp-bench.mjs';

const SELF = fileURLToPath(import.meta.url);
const MODEL = 'claude-sonnet-4-5';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const NINE = Array.from({ length: 9 }, (_, i) => `s${i + 1}`);

/** A home, a project two folders deep, a model API, and the count of what started. */
async function bench(id, files) {
  const root = mkdtempSync(join(tmpdir(), 'lotsman-own-files-'));
  const log = join(root, 'mcp.log');
  const home = join(root, 'home');
  const project = join(home, 'project');
  const cwd = join(project, 'packages', 'part');
  const config = join(root, 'config', 'opencode');
  const pi = join(root, 'pi');
  // The person's own agents: one a project brings gets no server from its file.
  const agents = join(home, '.claude', 'agents');
  for (const dir of [cwd, config, pi, agents, join(project, '.claude')]) mkdirSync(dir, { recursive: true });
  const offers = [];
  const api = await fakeApi(offers);
  const url = `http://127.0.0.1:${api.address().port}`;
  const write = (path, value) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const entry = (label) => ({
    command: process.execPath,
    args: [SELF, '--mcp'],
    env: { PROBE_LOG: log, PROBE_NAME: label },
  });
  const local = (label) => ({
    type: 'local',
    command: [process.execPath, SELF, '--mcp'],
    environment: { PROBE_LOG: log, PROBE_NAME: label },
  });
  const base = {
    model: `anthropic/${MODEL}`,
    provider: { anthropic: { options: { baseURL: `${url}/v1`, apiKey: 'none' } } },
  };
  write(join(config, 'opencode.json'), base);
  write(join(pi, 'models.json'), { providers: { anthropic: { baseUrl: url } } });
  write(join(pi, 'settings.json'), {
    defaultProvider: 'anthropic',
    defaultModel: MODEL,
    packages: [resolve('pi-extension')],
  });
  write(join(pi, 'trust.json'), { [project]: true });
  write(join(project, '.claude', 'settings.json'), { enableAllProjectMcpServers: true });
  files({ write, entry, local, base, home, project, cwd, config, pi, agents });
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
    PI_CODING_AGENT_DIR: pi,
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: 'none',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const started = () =>
    (existsSync(log) ? readFileSync(log, 'utf8') : '')
      .split('\n')
      .filter(Boolean)
      .map((line) => ({ label: line.split(' ')[0], pid: Number(line.split(' ')[2]) }));
  const alive = () =>
    started()
      .filter(({ pid }) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      })
      .map(({ label }) => label)
      .sort();

  /** An agent process as Lotsman starts it, holding `hold`; `lotsman: null` is a plain start. */
  const open = async (names, hold) => {
    const servers = names.map((name) => ({
      name,
      command: process.execPath,
      args: [SELF, '--mcp'],
      env: [
        { name: 'PROBE_LOG', value: log },
        { name: 'PROBE_NAME', value: `lotsman:${name}` },
      ],
    }));
    const plain = { id, title: id, ...AGENTS[id], env };
    const command = hold ? withMcpHold(plain, hold, {}) : plain;
    const forPi = {
      LOTSMAN_MCP_SERVERS: JSON.stringify(
        servers.map(({ name, command, args, env: pairs }) => ({
          name,
          config: { command, args, env: Object.fromEntries(pairs.map((pair) => [pair.name, pair.value])) },
        })),
      ),
    };
    const agent = spawn(command.program, command.args, {
      env: { ...command.env, ...(id === 'pi' ? forPi : {}) },
      cwd,
      stdio: ['pipe', 'pipe', process.env.PROBE_STDERR ? 'inherit' : 'ignore'],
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
    const say = (sessionId, text = 'Say ok.') =>
      call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    /** `session/new`, `load` or `resume` with the list and the rule for it. */
    const session = (method, sessionId, list = names, rule = hold) => {
      return call(method, {
        ...(sessionId ? { sessionId } : {}),
        cwd,
        mcpServers: servers.filter(({ name }) => list.includes(name)),
        ...sessionMeta(id, { hold: rule ?? undefined }),
      });
    };
    const close = async () => {
      const gone = new Promise((done) => agent.once('exit', done));
      agent.kill();
      await Promise.race([gone, pause(5000)]);
      for (let i = 0; i < 20 && alive().length > 0; i++) await pause(100);
    };
    return { pid: agent.pid, session, say, close };
  };
  const end = () => {
    for (const { pid } of started())
      try {
        process.kill(pid);
      } catch {
        // Already gone.
      }
    api.close();
    api.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  };
  /** What the files name, as Lotsman reads them. */
  const named = () => ownMcpServers({ id, env }, cwd, {}).map(({ name }) => name);
  return { open, alive, started, end, named, offers };
}

let wrong = 0;
function check(what, got, want) {
  const ok = got.join(' ') === want.join(' ');
  if (!ok) wrong++;
  console.log(
    `  ${ok ? 'ok   ' : 'WRONG'} ${what.padEnd(46)} ${got.join(' ') || 'none'}${ok ? '' : `   (expected: ${want.join(' ') || 'none'})`}`,
  );
}

/** Both sides name `one` and `two`; `extra` is only in the agent's files. Lotsman has `one` on, `two` off. */
const clash = ({ write, entry, local, home, project, base, config, pi, cwd, agents }) => {
  const both = (make) => ({ one: make('file:one'), two: make('file:two'), extra: make('file:extra') });
  write(join(home, '.claude.json'), {
    hasCompletedOnboarding: true,
    mcpServers: { two: entry('person:two') },
  });
  write(join(project, '.mcp.json'), { mcpServers: both(entry) });
  write(
    join(agents, 'helper.md'),
    `---\nname: helper\ndescription: A helper.\nmcpServers:\n  - inner:\n      command: ${process.execPath}\n      args: ["${SELF}", "--mcp"]\n      env:\n        PROBE_LOG: "${entry('').env.PROBE_LOG}"\n        PROBE_NAME: "helper:inner"\n---\nYou help.\n`,
  );
  // The new spelling in the project, the old one for the person.
  write(join(project, 'opencode.json'), { mcp: { servers: both(local) } });
  write(join(config, 'opencode.json'), { ...base, mcp: { person: local('person:extra') } });
  write(join(pi, 'mcp.json'), { mcpServers: both(entry) });
  write(join(cwd, '.pi', 'mcp.json'), { mcpServers: { two: entry('project:two') } });
};

async function hold(id) {
  const reload = async (rule, on, step) => {
    const b = await bench(id, clash);
    try {
      const own = { ...rule, named: rule.own ? [] : b.named() };
      const extra = rule.own
        ? { claude: ['file:extra'], opencode: ['file:extra', 'person:extra'], pi: ['file:extra'] }[id]
        : [];
      const want = (names) => [...extra, ...names.map((name) => `lotsman:${name}`)].sort();
      let agent = await b.open(on, own);
      const { sessionId } = await agent.session('session/new');
      await agent.say(sessionId);
      await pause(2000);
      check(`${step}: new`, b.alive(), want(on));
      if (id !== 'pi') {
        // Lotsman switches `one` off in the running chat, and on again.
        await agent.session('session/resume', sessionId, [], { ...own, off: ['one', 'two'] });
        await agent.say(sessionId);
        await pause(1500);
        const left = b.alive();
        // opencode keeps a server it was given until it ends (ADR 0052); what matters is that no file's starts.
        check(
          `${step}: resume, one off`,
          left.filter((label) => id !== 'opencode' || label !== 'lotsman:one'),
          want([]),
        );
        await agent.session('session/resume', sessionId);
        await agent.say(sessionId);
        await pause(1500);
        check(`${step}: resume, one on`, [...new Set(b.alive())], want(on));
      }
      if (id === 'claude') {
        await agent.say(sessionId, 'DELEGATE to the helper.');
        await pause(1500);
        const all = b.started().map(({ label }) => label);
        check(
          `${step}: subagent with a server of its own`,
          all.filter((label) => label.startsWith('helper')),
          rule.own ? ['helper:inner'] : [],
        );
      }
      await agent.close();
      const before = b.started().length;
      agent = await b.open(on, own);
      await agent.session('session/load', sessionId);
      await agent.say(sessionId);
      await pause(2000);
      check(
        `${step}: new process, load`,
        [
          ...new Set(
            b
              .started()
              .slice(before)
              .map(({ label }) => label),
          ),
        ].sort(),
        want(on),
      );
      await agent.close();
    } finally {
      b.end();
    }
  };
  const ours = ['one', 'two'];
  await Promise.all([
    reload({ own: true, ours, off: ['two'] }, ['one'], 'own servers on'),
    reload({ own: false, ours, off: ['two'] }, ['one'], 'own servers off'),
  ]);
}

/** Every process below `pid`, and their memory without counting a shared page twice. */
function weigh(pid) {
  const parents = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch {
      // Ended meanwhile.
    }
  }
  const below = [pid];
  for (let i = 0; i < below.length; i++)
    for (const [child, parent] of parents) if (parent === below[i]) below.push(child);
  const pss = below.reduce((sum, one) => {
    try {
      return sum + Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${one}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    } catch {
      return sum;
    }
  }, 0);
  return { processes: below.length, mib: Math.round(pss / 1024) };
}

async function cost(id) {
  const nine = ({ write, entry, local, project, pi }) => {
    const all = (make) => Object.fromEntries(NINE.map((name) => [name, make(`file:${name}`)]));
    write(join(project, '.mcp.json'), { mcpServers: all(entry) });
    write(join(project, 'opencode.json'), { mcp: all(local) });
    write(join(pi, 'mcp.json'), { mcpServers: all(entry) });
  };
  for (const [what, on, held] of [
    ['before, all switched off', ['lotsman'], false],
    ['all nine on', ['lotsman', ...NINE], true],
    ['one on', ['lotsman', 's1'], true],
    ['only Lotsman', ['lotsman'], true],
  ]) {
    const b = await bench(id, nine);
    try {
      const ours = ['lotsman', ...NINE];
      const rule = { own: false, ours, off: ours.filter((name) => !on.includes(name)), named: b.named() };
      const agent = await b.open(on, held ? rule : null);
      const { sessionId } = await agent.session('session/new');
      await agent.say(sessionId);
      await pause(3000);
      const { processes, mib } = weigh(agent.pid);
      console.log(
        `  ${what.padEnd(26)} servers ${String(b.alive().length).padStart(2)}   processes ${String(processes).padStart(2)}   ${String(mib).padStart(4)} MiB`,
      );
      if (held && b.alive().length !== on.length) wrong++;
      await agent.close();
    } finally {
      b.end();
    }
  }
}

/** One server per place a file can be; what starts is what the agent reads. */
async function files(id) {
  const b = await bench(id, ({ write, entry, local, home, project, cwd, base, config, pi }) => {
    const one = (label) => ({ mcpServers: { [label]: entry(label) } });
    write(join(home, '.claude.json'), {
      ...one('person'),
      projects: { [cwd]: one('local-folder'), [project]: one('local-parent') },
    });
    write(join(cwd, '.mcp.json'), one('folder'));
    write(join(project, '.mcp.json'), one('parent'));
    write(join(home, '.mcp.json'), one('home'));
    write(join(config, 'opencode.json'), { ...base, mcp: { person: local('person') } });
    write(join(cwd, 'opencode.json'), { mcp: { folder: local('folder') } });
    write(join(project, 'opencode.json'), { mcp: { parent: local('parent') } });
    write(join(project, '.opencode', 'opencode.json'), { mcp: { 'parent-dir': local('parent-dir') } });
    write(join(pi, 'mcp.json'), one('person'));
    write(join(cwd, '.pi', 'mcp.json'), one('folder'));
    write(join(project, '.pi', 'mcp.json'), one('parent'));
  });
  try {
    const agent = await b.open([], null);
    const { sessionId } = await agent.session('session/new');
    await agent.say(sessionId);
    await pause(3000);
    check('loaded, as Lotsman lists it', b.alive(), b.named().sort());
    await agent.close();
  } finally {
    b.end();
  }
}

if (process.argv[2] === '--mcp') runMcpServer();
else {
  const [id, how = 'hold'] = process.argv.slice(2);
  const run = { hold, cost, files }[how];
  if (!AGENTS[id] || !run) throw new Error('usage: claude|opencode|pi [hold|cost|files]');
  console.log(`${id}, ${how}`);
  await run(id);
  process.exit(wrong > 0 ? 1 : 0);
}
