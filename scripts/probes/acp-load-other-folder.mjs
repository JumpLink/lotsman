#!/usr/bin/env node
/**
 * Can an agent go on with a session whose folder is gone (ADR 0045)? Asked of the real agents in two ways:
 * the folder made again, empty, and `session/load` with another folder. No error is no proof, because an
 * agent may start empty without a word. What counts is what reaches the model: the words of the first turn
 * in the request after the load, and the folder the agent names there. No login, no cost, none of the
 * person's files: a throwaway HOME and a local stand-in for the model API.
 *
 *   same       the folder is made again at its path
 *   other      `session/load` in another folder, the old one gone
 *   resume     the same with `session/resume`, for an agent that has it
 *   back       after `other`: a new process loads it in the new folder; both turns must be there
 *   unknown    an id no agent has, which shows how a miss looks
 *
 * Usage: node scripts/probes/acp-load-other-folder.mjs claude|opencode|pi
 * `PROBE_STDERR=1` shows what the agent says on stderr.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { AGENTS, fakeApi, onlyLocal, openCodeConfig } from './mcp-bench.mjs';

const MODEL = 'claude-sonnet-4-5';
const FIRST = 'The word is PLUM-SEVEN.';
const SECOND = 'The colour is TEAL-NINE.';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function bench(id) {
  const root = mkdtempSync(join(tmpdir(), 'lotsman-other-folder-'));
  const home = join(root, 'home');
  const work = join(home, 'work');
  const old = join(work, 'old-tree');
  const other = join(work, 'other-tree');
  const config = join(root, 'config', 'opencode');
  const pi = join(root, 'pi');
  for (const dir of [old, other, config, pi]) mkdirSync(dir, { recursive: true });
  let requests = [];
  const api = await fakeApi([], (body) => requests.push(body));
  const url = `http://127.0.0.1:${api.address().port}`;
  const write = (path, value) => writeFileSync(path, JSON.stringify(value));
  write(join(home, '.claude.json'), { hasCompletedOnboarding: true });
  write(join(config, 'opencode.json'), openCodeConfig(url));
  write(join(pi, 'models.json'), { providers: { anthropic: { baseUrl: url } } });
  write(join(pi, 'settings.json'), {
    defaultProvider: 'anthropic',
    defaultModel: MODEL,
    packages: [resolve('pi-extension')],
  });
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

  const open = async (cwd) => {
    const agent = spawn(AGENTS[id].program, AGENTS[id].args, {
      env,
      cwd,
      stdio: ['pipe', 'pipe', process.env.PROBE_STDERR ? 'inherit' : 'ignore'],
    });
    const waiting = new Map();
    const updates = [];
    createInterface({ input: agent.stdout }).on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.id !== undefined && !m.method) waiting.get(m.id)?.(m);
      else if (m.method === 'session/update') updates.push(JSON.stringify(m.params.update));
    });
    let n = 0;
    const call = (method, params) =>
      new Promise((done, fail) => {
        const rpc = ++n;
        const timer = setTimeout(() => fail(new Error(`${method}: no answer in 60 s`)), 60_000);
        waiting.set(rpc, (m) => {
          clearTimeout(timer);
          if (m.error) fail(new Error(JSON.stringify(m.error).slice(0, 160)));
          else done(m.result);
        });
        agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rpc, method, params })}\n`);
      });
    const { agentCapabilities, agentInfo } = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    return {
      info: agentInfo,
      canResume: agentCapabilities?.sessionCapabilities?.resume !== undefined,
      updates,
      session: (method, sessionId) =>
        call(method, { ...(sessionId ? { sessionId } : {}), cwd, mcpServers: [] }),
      say: async (sessionId, text) => {
        requests = [];
        await call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
        await pause(500);
        if (requests.length === 0) throw new Error('the agent never asked the stand-in');
        // The one that carries the prompt and the tools; a title is asked for without tools.
        return requests.filter((body) => body.includes(text) && JSON.parse(body).tools?.length > 0).at(-1);
      },
      close: async () => {
        const gone = new Promise((done) => agent.once('exit', done));
        agent.kill();
        await Promise.race([gone, pause(5000)]);
      },
    };
  };
  const end = () => {
    api.close();
    api.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  };
  return { open, end, old, other };
}

const words = (body = '') => [
  body.includes(FIRST) ? 'first turn' : '',
  body.includes(SECOND) ? 'second turn' : '',
];
const say = (what, text) => console.log(`  ${what.padEnd(9)} ${text}`);
const yes = (value) => (value ? 'yes' : 'NO');

/** Open the session in `cwd` with `method`, prompt it and say what reached the model. */
async function goOn(b, what, cwd, method, sessionId, text) {
  const agent = await b.open(cwd);
  try {
    if (method === 'session/resume' && !agent.canResume) return say(what, 'the agent has no session/resume');
    await agent.session(method, sessionId);
    await pause(500);
    const replayed = agent.updates.some((update) => update.includes(FIRST));
    const body = await agent.say(sessionId, text);
    const held = words(body).filter(Boolean).join(' and ') || 'NOTHING';
    say(
      what,
      `the model has: ${held}; replayed: ${yes(replayed)}; names the new folder: ${yes(body?.includes(b.other))}, the old one: ${yes(body?.includes(b.old))}`,
    );
  } catch (error) {
    say(what, `refused: ${error.message}`);
  } finally {
    await agent.close();
  }
}

async function run(id) {
  /** A session with one turn in a folder that is then removed. */
  const stored = async () => {
    const b = await bench(id);
    const agent = await b.open(b.old);
    const { sessionId } = await agent.session('session/new');
    await agent.say(sessionId, FIRST);
    if (!run.named) console.log(`${id}: ${agent.info?.name} ${agent.info?.version}`);
    run.named = true;
    await agent.close();
    rmSync(b.old, { recursive: true });
    return { b, sessionId };
  };
  const cases = {
    same: async ({ b, sessionId }) => {
      mkdirSync(b.old);
      await goOn(b, 'same', b.old, 'session/load', sessionId, SECOND);
    },
    other: async ({ b, sessionId }) => {
      await goOn(b, 'other', b.other, 'session/load', sessionId, SECOND);
      await goOn(b, 'back', b.other, 'session/load', sessionId, 'And now?');
    },
    resume: async ({ b, sessionId }) => {
      await goOn(b, 'resume', b.other, 'session/resume', sessionId, SECOND);
      await goOn(b, 'back', b.other, 'session/load', sessionId, 'And now?');
    },
    unknown: ({ b }) =>
      goOn(b, 'unknown', b.other, 'session/load', '00000000-0000-4000-8000-000000000000', SECOND),
  };
  for (const test of Object.values(cases)) {
    const made = await stored();
    try {
      await test(made);
    } finally {
      made.b.end();
    }
  }
}

const [id] = process.argv.slice(2);
if (!AGENTS[id]) throw new Error('usage: claude|opencode|pi');
onlyLocal();
await run(id);
process.exit(0);
