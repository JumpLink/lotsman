#!/usr/bin/env node
/**
 * Can an MCP server that was OFF when a session began be switched on later (ADR 0052)? Measured on the
 * real agents, with no login, no cost and none of the person's files: a throwaway HOME, and a local
 * stand-in for the model API that answers "ok" and notes which tools each request offered the model.
 *
 * Per agent: `session/new` with server `one`, a prompt, then `two` is added the way Lotsman does it
 * (`resume`: `session/resume` with the new list; `respawn`: a new process and `session/load`, which is
 * what Pi needs because its list is fixed at spawn), a prompt, then `two` is taken away again.
 *
 * `own`: which servers the agent starts by itself, from its own files (a user file and one in the folder),
 * although `session/new` names only `one`. Lotsman does not control those.
 *
 * Usage: node scripts/probes/acp-mcp-switch-on.mjs claude|opencode|pi [resume|respawn|own]
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const MODEL = 'claude-sonnet-4-5';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function runMcpServer() {
  const name = process.env.PROBE_NAME;
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  appendFileSync(process.env.PROBE_LOG, `${name} started ${process.pid}\n`);
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const m = JSON.parse(line);
      if (m.id === undefined || !m.method) return;
      const result =
        m.method === 'initialize'
          ? {
              protocolVersion: m.params?.protocolVersion ?? '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name, version: '0' },
            }
          : m.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: `probe_${name}`,
                    description: name,
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              }
            : {};
      send({ jsonrpc: '2.0', id: m.id, result });
    })
    .on('close', () => process.exit(0));
}

/** The model API: one short answer per request, the offered `probe_*` tools noted. */
function fakeApi(offers) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ input_tokens: 1, data: [] }));
      }
      const request = JSON.parse(body);
      // Named anywhere counts: an agent may hide MCP tools behind a search and only name them.
      if (process.env.PROBE_TOOLS)
        console.log('   tools:', (request.tools ?? []).map((tool) => tool.name).join(' '));
      offers.push([...new Set(body.match(/probe_(?:one|two)/g) ?? [])].sort().join(',') || '(none)');
      const message = {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: request.model,
        usage: { input_tokens: 1, output_tokens: 1 },
      };
      if (!request.stream) {
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({ ...message, stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }),
        );
      }
      res.setHeader('content-type', 'text/event-stream');
      for (const event of [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const AGENTS = {
  claude: { program: 'claude-agent-acp', args: [] },
  opencode: { program: 'opencode', args: ['acp'] },
  pi: { program: 'pi-acp', args: [] },
};

async function probe(id, how) {
  const root = mkdtempSync(join(tmpdir(), 'lotsman-switch-on-'));
  const log = join(root, 'mcp.log');
  const home = join(root, 'home');
  const cwd = join(root, 'work');
  for (const dir of [home, cwd, join(root, 'config', 'opencode'), join(root, 'pi')])
    mkdirSync(dir, { recursive: true });
  const offers = [];
  const api = await fakeApi(offers);
  const url = `http://127.0.0.1:${api.address().port}`;
  writeFileSync(
    join(root, 'config', 'opencode', 'opencode.json'),
    JSON.stringify({
      model: `anthropic/${MODEL}`,
      provider: { anthropic: { options: { baseURL: `${url}/v1`, apiKey: 'none' } } },
    }),
  );
  writeFileSync(
    join(root, 'pi', 'models.json'),
    JSON.stringify({ providers: { anthropic: { baseUrl: url } } }),
  );
  writeFileSync(
    join(root, 'pi', 'settings.json'),
    JSON.stringify({
      defaultProvider: 'anthropic',
      defaultModel: MODEL,
      packages: [resolve('pi-extension')],
    }),
  );
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_STATE_HOME: join(root, 'state'),
    PI_CODING_AGENT_DIR: join(root, 'pi'),
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: 'none',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  const server = (name) => ({
    name,
    command: process.execPath,
    args: [SELF, '--mcp'],
    env: [
      { name: 'PROBE_LOG', value: log },
      { name: 'PROBE_NAME', value: name },
    ],
  });
  /** The same server as an agent's own file spells it. */
  const entry = (name) => ({
    command: process.execPath,
    args: [SELF, '--mcp'],
    env: { PROBE_LOG: log, PROBE_NAME: name },
  });
  const openCodeEntry = (name) => ({
    type: 'local',
    command: [process.execPath, SELF, '--mcp'],
    environment: { PROBE_LOG: log, PROBE_NAME: name },
  });
  const OWN = ['user', 'project', 'local'];
  if (how === 'own') {
    const write = (path, value) => writeFileSync(path, JSON.stringify(value));
    write(join(home, '.claude.json'), {
      mcpServers: { user: entry('user') },
      projects: { [cwd]: { mcpServers: { local: entry('local') } } },
    });
    write(join(cwd, '.mcp.json'), { mcpServers: { project: entry('project') } });
    const config = join(root, 'config', 'opencode', 'opencode.json');
    write(config, { ...JSON.parse(readFileSync(config, 'utf8')), mcp: { user: openCodeEntry('user') } });
    write(join(cwd, 'opencode.json'), { mcp: { project: openCodeEntry('project') } });
    write(join(root, 'pi', 'mcp.json'), { mcpServers: { user: entry('user') } });
    mkdirSync(join(cwd, '.pi'));
    write(join(cwd, '.pi', 'mcp.json'), { mcpServers: { local: entry('local') } });
  }
  /** What `withMcpEnv` puts into Pi's environment. */
  const piEnv = (servers) =>
    id === 'pi'
      ? {
          LOTSMAN_MCP_SERVERS: JSON.stringify(
            servers.map((s) => ({
              name: s.name,
              config: {
                command: s.command,
                args: s.args,
                env: Object.fromEntries(s.env.map((e) => [e.name, e.value])),
              },
            })),
          ),
        }
      : {};
  const started = (name) =>
    (existsSync(log) ? readFileSync(log, 'utf8') : '')
      .split('\n')
      .filter((line) => line.startsWith(`${name} started`))
      .map((line) => Number(line.split(' ')[2]));
  const alive = (name) =>
    started(name).filter((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    }).length;

  const open = async (servers) => {
    const agent = spawn(AGENTS[id].program, AGENTS[id].args, {
      env: { ...env, ...piEnv(servers) },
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
    });
    let n = 0;
    const call = (method, params) =>
      new Promise((done) => {
        const rpc = ++n;
        const timer = setTimeout(() => done({ error: { message: `${method}: no answer in 60 s` } }), 60_000);
        waiting.set(rpc, (m) => (clearTimeout(timer), done(m)));
        agent.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rpc, method, params })}\n`);
      });
    const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return { agent, call, init: init.result };
  };
  const close = async (agent) => {
    const gone = new Promise((done) => agent.once('exit', done));
    agent.kill();
    await Promise.race([gone, pause(5000)]);
  };

  let read = 0;
  /** The union over the step's requests: an agent also asks for a title, without tools. */
  const seen = () =>
    [...new Set(offers.slice(read).flatMap((offer) => offer.split(',')))].filter((name) => name !== '(none)');
  const report = (step) =>
    console.log(
      `  ${step.padEnd(12)} model sees: ${(seen().sort().join(',') || '(not named)').padEnd(20)} in ${offers.length - read} requests; one: ${alive('one')} alive/${started('one').length} started, two: ${alive('two')}/${started('two').length}`,
    );
  let live = await open([server('one')]);
  try {
    const caps = live.init?.agentCapabilities;
    console.log(
      id,
      JSON.stringify(live.init?.agentInfo),
      'load',
      caps?.loadSession,
      'resume',
      caps?.sessionCapabilities?.resume !== undefined,
    );
    const session = await live.call('session/new', { cwd, mcpServers: [server('one')] });
    if (session.error) return console.log('  session/new', JSON.stringify(session.error));
    const sessionId = session.result.sessionId;
    const prompt = async (step) => {
      const answer = await live.call('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'Say ok.' }],
      });
      if (answer.error) console.log(`  ${step}: prompt`, JSON.stringify(answer.error));
      report(step);
      read = offers.length;
    };
    const change = async (servers) => {
      if (how === 'respawn') {
        await close(live.agent);
        live = await open(servers);
      }
      const method = how === 'respawn' ? 'session/load' : 'session/resume';
      const answer = await live.call(method, { sessionId, cwd, mcpServers: servers });
      if (answer.error) console.log(`  ${method}`, JSON.stringify(answer.error));
      await pause(3000);
    };
    await pause(3000);
    await prompt('only one');
    if (how === 'own')
      return console.log(
        `  started by itself: ${OWN.filter((name) => started(name).length > 0).join(', ') || 'none'}`,
      );
    await change([server('one'), server('two')]);
    await prompt('two on');
    await change([server('one')]);
    await prompt('two off');
  } finally {
    await close(live.agent);
    api.close();
    api.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--mcp') runMcpServer();
else {
  const id = process.argv[2];
  if (!AGENTS[id]) throw new Error('name an agent: claude, opencode or pi');
  await probe(id, process.argv[3] ?? (id === 'pi' ? 'respawn' : 'resume'));
  process.exit(0);
}
