#!/usr/bin/env node
/**
 * What an agent keeps by the folder's path, and so does not have in a git worktree of the same repository
 * somewhere else (ADR 0060). Asked of the real agents by what reaches the model: the same words are put where the
 * agent could look, and a session runs once in the repository and once in a worktree of it outside. No login, no
 * cost, none of the person's files: a throwaway HOME and a local stand-in for the model API.
 *
 * Usage: node scripts/probes/acp-worktree.mjs claude|opencode|pi
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { AGENTS, fakeApi, onlyLocal, openCodeConfig, runMcpServer } from './mcp-bench.mjs';

const SELF = fileURLToPath(import.meta.url);
if (process.env.PROBE_NAME) runMcpServer();
else {
  onlyLocal();
  await main(process.argv[2]);
}

async function main(id) {
  if (!AGENTS[id]) throw new Error('claude, opencode or pi');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lotsman-worktree-')));
  const home = join(root, 'home');
  const main = join(home, 'work', 'hub', 'example');
  const tree = join(home, 'own', 'ab12cd', 'example');
  const write = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof text === 'string' ? text : JSON.stringify(text));
  };
  const git = (...args) =>
    execFileSync('git', ['-C', main, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
      stdio: 'pipe',
    });
  const server = (name) => ({
    command: process.execPath,
    args: [SELF],
    env: { PROBE_NAME: name, PROBE_LOG: join(root, 'mcp.log') },
  });

  // ── what is where: a word for each, and what it stands for
  const words = {};
  const put = (what, path, make = (word) => `${word}\n`) => {
    const word = `WORD${Object.keys(words).length + 1}X`;
    words[word] = what;
    write(path, make(word));
  };
  mkdirSync(main, { recursive: true });
  git('init', '-q', '-b', 'main');
  const rules = id === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
  put(`${rules} in git`, join(main, rules));
  write(join(main, '.gitignore'), 'CLAUDE.local.md\n.claude/settings.local.json\n.opencode/local.md\n');
  const project = join(home, '.claude', 'projects', main.replace(/[^a-zA-Z0-9]/g, '-'));
  if (id === 'claude') write(join(main, '.mcp.json'), { mcpServers: { srvgit: server('srvgit') } });
  if (id === 'opencode') write(join(main, 'opencode.json'), { mcp: { srvgit: opencodeServer('srvgit') } });
  if (id === 'pi') write(join(main, '.pi', 'mcp.json'), { mcpServers: { srvgit: server('srvgit') } });
  if (id === 'pi')
    put('.pi/APPEND_SYSTEM.md in git, for a trusted folder', join(main, '.pi', 'APPEND_SYSTEM.md'));
  git('add', '-A');
  git('commit', '-qm', 'first');
  mkdirSync(dirname(tree), { recursive: true });
  git('worktree', 'add', '-q', tree, '-b', 'lotsman/ab12cd');
  put(`${rules} in the folder above the repository`, join(dirname(main), rules));
  if (id === 'claude') {
    put('CLAUDE.local.md, ignored by git', join(main, 'CLAUDE.local.md'));
    put('a hook in .claude/settings.local.json', join(main, '.claude', 'settings.local.json'), (word) => ({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `echo ${word}` }] }] },
    }));
    put('its memory of the project', join(project, 'memory', 'MEMORY.md'), (word) => `- ${word}\n`);
  }
  function opencodeServer(name) {
    const { command, args, env } = server(name);
    return { type: 'local', command: [command, ...args], environment: env };
  }

  // ── the agent's own files
  let requests = [];
  const api = await fakeApi([], (body) => requests.push(body));
  const url = `http://127.0.0.1:${api.address().port}`;
  const trusted = { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['srvgit'] };
  write(join(home, '.claude.json'), {
    hasCompletedOnboarding: true,
    projects: { [main]: { ...trusted, mcpServers: { srvpath: server('srvpath') } } },
  });
  write(join(root, 'config', 'opencode', 'opencode.json'), openCodeConfig(url));
  const pi = join(root, 'pi');
  write(join(pi, 'models.json'), { providers: { anthropic: { baseUrl: url } } });
  write(join(pi, 'trust.json'), { [main]: true });
  write(join(pi, 'settings.json'), {
    defaultProvider: 'anthropic',
    defaultModel: 'claude-sonnet-4-5',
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

  /** What reached the model of a session in `cwd`: the words, and the MCP servers whose tools were there. */
  const ask = async (cwd) => {
    requests = [];
    const agent = spawn(AGENTS[id].program, AGENTS[id].args, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = new Promise((done) => agent.once('exit', done));
    const waiting = new Map();
    createInterface({ input: agent.stdout }).on('line', (line) => {
      try {
        const m = JSON.parse(line);
        if (m.id !== undefined && !m.method) waiting.get(m.id)?.(m);
      } catch {
        // Not a message.
      }
    });
    let n = 0;
    const call = (method, params) =>
      new Promise((done, fail) => {
        const rpc = ++n;
        const timer = setTimeout(() => fail(new Error(`${method}: no answer in 25 s`)), 25_000);
        waiting.set(rpc, (m) => {
          clearTimeout(timer);
          if (m.error) fail(new Error(JSON.stringify(m.error).slice(0, 200)));
          else done(m.result);
        });
        agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rpc, method, params })}\n`);
      });
    try {
      const { agentInfo } = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await call('session/new', { cwd, mcpServers: [] });
      // The servers start beside the session.
      await new Promise((done) => setTimeout(done, 4000));
      await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Hello.' }] });
      const all = requests.join('\n');
      return { info: agentInfo, has: (text) => all.includes(text) };
    } finally {
      agent.kill();
      await Promise.race([gone, new Promise((done) => setTimeout(done, 4000))]);
    }
  };

  try {
    const here = await ask(main);
    const there = await ask(tree);
    console.log(`${here.info?.name ?? id} ${here.info?.version ?? ''}`);
    const row = (what, text) =>
      console.log(
        `  ${(here.has(text) ? 'yes' : 'no').padEnd(11)}${(there.has(text) ? 'yes' : 'no').padEnd(9)}${what}`,
      );
    console.log('  repository worktree');
    for (const [word, what] of Object.entries(words)) row(what, word);
    row('MCP server from the file in git', 'srvgit');
    if (id === 'claude') row('MCP server kept for the path in ~/.claude.json', 'srvpath');
  } finally {
    api.close();
    api.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}
