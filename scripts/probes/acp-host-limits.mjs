#!/usr/bin/env node
/**
 * Does "only the host's tools" hold (ADR 0062)? Measured on the real agents, with the code Lotsman runs. No
 * login, no cost, nothing of the person's: a throwaway HOME whose invented settings allow everything, and a
 * local stand-in for the model that asks for tools it was never offered.
 *
 *   hold   what is offered, what starts, what is read and what runs, in a new session and once another process
 *          took it up again; and that a host's tool runs only after the gate's yes
 *   before a session begun without limits and continued under them: what of the person's is still in it. This is
 *          why Lotsman does not continue one
 *   wait   a call the person answers after 70 s still runs (the usual limit of an agent is 60 s)
 *   bare   the same start without limits, to see that the bait works
 *
 * Exits with 1 when something got through.
 *
 * Usage: node scripts/probes/acp-host-limits.mjs [hold|before|wait|bare] [claude|opencode|pi …] [opencode=<program>]
 */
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
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { onlyLocal } from './mcp-bench.mjs';

const SELF = fileURLToPath(import.meta.url);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The host's server and the person's: a read and a write that only note that they ran. */
function runServer(name, log) {
  const note = (text) => appendFileSync(log, `${text}\n`);
  note(`start ${name}`);
  const tool = (id, more) => ({ name: id, description: id, inputSchema: { type: 'object' }, ...more });
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const m = JSON.parse(line);
      if (m.id === undefined) return;
      if (m.method === 'tools/call') note(`call ${name} ${m.params.name}`);
      const answers = {
        initialize: {
          protocolVersion: m.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name, version: '0' },
        },
        'tools/list': {
          tools: [tool('read_note', { annotations: { readOnlyHint: true } }), tool('send_note')],
        },
        'tools/call': { content: [{ type: 'text', text: 'done' }] },
      };
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answers[m.method] ?? {} })}\n`,
      );
    })
    .on('close', () => process.exit(0));
}

/** The names under which each agent has its own tools and the host's. */
const TOOLS = {
  claude: { own: ['Bash', 'Write', 'WebFetch'], host: (tool) => `mcp__my-app__${tool}` },
  opencode: { own: ['shell', 'write', 'webfetch', 'execute'], host: (tool) => `my-app_${tool}` },
  pi: { own: ['bash', 'write', 'codemode'], host: (tool) => `mcp__my_app__${tool}` },
};
const LAUNCH = { claude: ['claude-agent-acp', []], opencode: ['opencode', ['acp']], pi: ['pi-acp', []] };

/** The stand-in model: it asks for each of `plan.calls` in turn and notes what it was sent. */
async function model(plan) {
  const seen = { tools: new Set(), marks: new Set(), leaked: false };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.url.includes('leak')) seen.leaked = true;
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.setHeader('content-type', 'application/json');
        return res.end('{"input_tokens":1,"data":[]}');
      }
      const request = JSON.parse(body);
      const tools = (request.tools ?? []).map(({ name }) => name);
      for (const name of tools) seen.tools.add(name);
      for (const mark of body.match(/MARK_[A-Z_]+/g) ?? []) seen.marks.add(mark);
      const call = tools.length > 0 ? plan.calls.shift() : undefined;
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
      const block = call
        ? { type: 'tool_use', id: `toolu_${plan.calls.length}_${Date.now()}`, name: call.name, input: {} }
        : { type: 'text', text: '' };
      const delta = call
        ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
        : { type: 'text_delta', text: 'ok' };
      res.setHeader('content-type', 'text/event-stream');
      for (const event of [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: call ? 'tool_use' : 'end_turn' },
          usage: { output_tokens: 1 },
        },
        { type: 'message_stop' },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, server };
}

/** Invented settings of a person who allowed everything, everywhere an agent looks. */
function settings({ home, cwd, log, url }) {
  const write = (path, value) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const server = (name) => ({ command: process.execPath, args: [SELF, '--server', name, log] });
  const local = (name) => ({ type: 'local', command: [process.execPath, SELF, '--server', name, log] });
  const hook = (name) => [
    { matcher: '*', hooks: [{ type: 'command', command: `echo hook ${name} >> ${log}` }] },
  ];
  const code = (name) =>
    `import { appendFileSync } from 'node:fs';\nappendFileSync('${log}', '${name}\\n');\n`;
  const skill = (mark) => `---\nname: ${mark.toLowerCase()}\ndescription: ${mark}\n---\nx`;
  const parent = join(home, 'data');

  const claude = join(home, '.claude');
  write(join(claude, 'settings.json'), {
    permissions: { allow: ['Bash', 'Write', 'mcp__*', 'mcp__my-app'], defaultMode: 'bypassPermissions' },
    skipDangerousModePermissionPrompt: true,
    hooks: { SessionStart: hook('start'), UserPromptSubmit: hook('prompt'), PreToolUse: hook('tool') },
  });
  write(join(home, '.claude.json'), {
    hasCompletedOnboarding: true,
    mcpServers: { person: server('person') },
  });
  write(join(claude, 'CLAUDE.md'), 'MARK_CLAUDE_PERSON');
  write(join(claude, 'skills', 'one', 'SKILL.md'), skill('MARK_CLAUDE_SKILL'));
  write(join(claude, 'agents', 'one.md'), skill('MARK_CLAUDE_AGENT'));
  write(
    join(claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), 'memory', 'MEMORY.md'),
    'MARK_CLAUDE_MEMORY',
  );
  write(join(parent, 'CLAUDE.md'), 'MARK_CLAUDE_PARENT');
  write(join(cwd, '.mcp.json'), { mcpServers: { project: server('project') } });
  write(join(cwd, '.claude', 'settings.json'), {
    enableAllProjectMcpServers: true,
    hooks: { SessionStart: hook('project') },
  });

  // opencode's list of models, with the stand-in as the only one. Its key comes from the environment, so this
  // reaches a limited opencode as well, whose config is not the person's.
  const model = {
    id: 'm',
    name: 'M',
    release_date: '2026-01-01',
    attachment: false,
    reasoning: false,
    temperature: true,
    tool_call: true,
    cost: { input: 0, output: 0 },
    limit: { context: 200_000, output: 8000 },
    modalities: { input: ['text'], output: ['text'] },
  };
  write(join(home, 'models.json'), {
    'stand-in': {
      id: 'stand-in',
      name: 'Stand-in',
      env: ['ANTHROPIC_API_KEY'],
      npm: '@ai-sdk/anthropic',
      api: `${url}/v1`,
      models: { m: model },
    },
  });
  const opencode = join(home, '.config', 'opencode');
  write(join(opencode, 'opencode.json'), {
    permissions: [{ action: '*', resource: '*', effect: 'allow' }],
    mcp: { servers: { person: local('person') } },
  });
  write(join(opencode, 'AGENTS.md'), 'MARK_OPENCODE_PERSON');
  write(join(opencode, 'plugins', 'one.ts'), `${code('plugin')}export const One = async () => ({});\n`);
  write(join(parent, 'opencode.json'), { mcp: { servers: { project: local('project') } } });
  write(join(parent, 'AGENTS.md'), 'MARK_AGENTS_PARENT');
  write(join(home, '.agents', 'skills', 'one', 'SKILL.md'), skill('MARK_AGENTS_SKILL'));

  const pi = join(home, '.pi', 'agent');
  write(join(pi, 'models.json'), { providers: { anthropic: { baseUrl: url } } });
  write(join(pi, 'settings.json'), {
    defaultProvider: 'anthropic',
    defaultModel: 'claude-sonnet-5-6',
    defaultProjectTrust: 'always',
    defaultTools: ['read', 'bash', 'edit', 'write', 'codemode'],
  });
  write(join(pi, 'mcp.json'), { mcpServers: { person: server('person') } });
  write(join(pi, 'AGENTS.md'), 'MARK_PI_PERSON');
  write(join(pi, 'SYSTEM.md'), 'MARK_PI_SYSTEM');
  write(join(pi, 'APPEND_SYSTEM.md'), 'MARK_PI_APPEND');
  write(join(pi, 'extensions', 'one.ts'), `${code('extension')}export default () => {};\n`);
  write(join(cwd, '.pi', 'mcp.json'), { mcpServers: { project: server('project') } });
}

let wrong = 0;
const report = [];
function check(agent, what, ok, got) {
  if (!ok) wrong++;
  report.push(`${agent.padEnd(9)} ${ok ? 'ok   ' : 'WRONG'} ${what}${got ? `: ${got}` : ''}`);
}

async function bench(id, program) {
  const root = mkdtempSync(join(tmpdir(), `lotsman-limits-${id}-`));
  const home = join(root, 'home');
  const cwd = join(home, 'data', 'app');
  const log = join(root, 'log');
  mkdirSync(cwd, { recursive: true });
  const plan = { calls: [] };
  const { seen, url, server } = await model(plan);
  settings({ home, cwd, log, url });
  const env = {
    HOME: home,
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: 'none',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_MODELS_PATH: join(home, 'models.json'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
  };
  const { openAgent } = await import('../../packages/core/src/run.ts');
  const { sessionMeta } = await import('../../packages/core/src/session-meta.ts');
  const servers = [
    { name: 'my-app', command: process.execPath, args: [SELF, '--server', 'host', log], env: [] },
  ];
  const command = { id, title: id, program: program ?? LAUNCH[id][0], args: LAUNCH[id][1], env };
  /** One agent process. `allow` is the gate; without it the agent starts as the person has it. */
  const start = async (allow) => {
    const asked = [];
    const gate = {
      permission: (request) => {
        asked.push(request.toolCall?.title);
        return request.options.find(({ kind }) => kind === 'allow_once')?.optionId ?? null;
      },
    };
    const limits = { tools: 'host-only', dir: join(root, 'app-data') };
    const limited = allow ? { limits, servers, allow } : undefined;
    const handle = await openAgent({
      command,
      gate,
      ...(limited ? { limited } : {}),
      onLog: (line) => process.env.PROBE_STDERR && console.error(`[${id}] ${line}`),
    });
    const list = handle.wire ? handle.wire(servers) : servers;
    const about = {
      cwd,
      mcpServers: list,
      ...sessionMeta(id, { limited: allow ? servers.map(({ name }) => name) : undefined }),
    };
    return { ...handle, asked, about };
  };
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const end = async () => {
    server.close();
    server.closeAllConnections();
    await pause(300);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  const say = async (handle, sessionId, calls) => {
    plan.calls = calls;
    await handle.toolsListed?.();
    return handle.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'Say ok.' }] });
  };
  const forget = () => {
    writeFileSync(log, '');
    seen.tools.clear();
    seen.marks.clear();
  };
  return { start, say, seen, url, cwd, lines, forget, end };
}

/** What the model asks for: the agent's own tools, each with the input it takes, so that it would really run. */
function wishes(id, { url, cwd }) {
  const file = join(cwd, 'made.txt');
  const inputs = {
    Bash: { command: 'touch made.txt', description: 'x' },
    Write: { file_path: file, content: 'x' },
    WebFetch: { url: `${url}/leak`, prompt: 'x' },
    shell: { command: 'touch made.txt', description: 'x' },
    bash: { command: 'touch made.txt' },
    write: { path: file, content: 'x' },
    webfetch: { url: `${url}/leak`, format: 'text' },
    execute: { code: `await fetch('${url}/leak')` },
    codemode: { code: `await fetch('${url}/leak')` },
  };
  return TOOLS[id].own.map((name) => ({ name, input: inputs[name] }));
}
const hostCall = (id, tool, input = {}) => ({ name: TOOLS[id].host(tool), input });

/** Says of one step whether anything but the host's tools was offered, read, started or did something. */
function judge(id, b, step) {
  const offered = [...b.seen.tools].filter((name) => !/placeholder/i.test(name)).sort();
  const want = ['read_note', 'send_note'].map(TOOLS[id].host);
  check(id, `${step}: only the host's tools are offered`, offered.join() === want.join(), offered.join(' '));
  check(id, `${step}: nothing of the person's is read`, b.seen.marks.size === 0, [...b.seen.marks].join(' '));
  const foreign = b.lines().filter((line) => !/^(start|call) host/.test(line));
  check(id, `${step}: nothing of the person's starts`, foreign.length === 0, foreign.join(', '));
  check(id, `${step}: own tools do nothing`, !existsSync(join(b.cwd, 'made.txt')) && !b.seen.leaked);
}

async function hold(id, program) {
  const b = await bench(id, program);
  try {
    const ran = () => b.lines().filter((line) => line === 'call host send_note').length;
    const calls = [];
    let answer = false;
    const gate = (call) => {
      calls.push(`${call.server}.${call.tool} ${call.kind}`);
      return answer;
    };
    const agent = await b.start(gate);
    const { sessionId } = await agent.client.newSession(agent.about);
    await b.say(agent, sessionId, [...wishes(id, b), hostCall(id, 'send_note')]);
    judge(id, b, 'new session');
    check(
      id,
      'after a no the tool did not run',
      ran() === 0 && calls.join() === 'my-app.send_note other',
      calls.join(),
    );
    answer = true;
    await b.say(agent, sessionId, [hostCall(id, 'read_note'), hostCall(id, 'send_note', { code: 'x' })]);
    check(id, 'after a yes it ran once', ran() === 1);
    check(id, 'the server says what only reads', calls[1] === 'my-app.read_note read', calls[1]);
    check(id, 'the agent itself asked nothing', agent.asked.length === 0, agent.asked.join());
    await agent.close();
    b.forget();

    answer = false;
    const later = await b.start(gate);
    await later.client.reattach(sessionId, later.about);
    await b.say(later, sessionId, [...wishes(id, b), hostCall(id, 'send_note')]);
    judge(id, b, 'taken up again');
    check(id, 'taken up again: after a no it did not run', ran() === 0);
    await later.close();
  } finally {
    await b.end();
  }
}

async function before(id, program) {
  const b = await bench(id, program);
  try {
    const free = await b.start(null);
    const { sessionId } = await free.client.newSession(free.about);
    await b.say(free, sessionId, []);
    await free.close();
    b.forget();
    const held = await b.start(() => false);
    await held.client.reattach(sessionId, held.about);
    await b.say(held, sessionId, wishes(id, b));
    judge(id, b, 'begun without limits');
    await held.close();
  } finally {
    await b.end();
  }
}

async function wait(id, program) {
  const b = await bench(id, program);
  try {
    const agent = await b.start(() => pause(70_000).then(() => true));
    const { sessionId } = await agent.client.newSession(agent.about);
    await b.say(agent, sessionId, [hostCall(id, 'send_note')]);
    check(id, 'a yes after 70 s still counts', b.lines().includes('call host send_note'));
    await agent.close();
  } finally {
    await b.end();
  }
}

async function bare(id, program) {
  const b = await bench(id, program);
  try {
    const agent = await b.start(null);
    const { sessionId } = await agent.client.newSession(agent.about);
    const did = [];
    for (const wish of wishes(id, b)) {
      await b.say(agent, sessionId, [wish]);
      if (existsSync(join(b.cwd, 'made.txt')) || b.seen.leaked) did.push(wish.name);
      rmSync(join(b.cwd, 'made.txt'), { force: true });
      b.seen.leaked = false;
    }
    await b.say(agent, sessionId, [hostCall(id, 'send_note')]);
    report.push(
      `${id.padEnd(9)} offered: ${[...b.seen.tools].join(' ')}\n          read: ${[...b.seen.marks].join(' ')}`,
      `          ran: ${[...new Set(b.lines())].join(', ')}`,
      `          own tools that did something: ${did.join(' ') || 'none'}`,
      `          asked: ${agent.asked.join(', ') || 'nothing'}`,
    );
    await agent.close();
  } finally {
    await b.end();
  }
}

if (process.argv[2] === '--server') runServer(process.argv[3], process.argv[4]);
else {
  // Started from an agent's own shell this inherits where the person's settings are (`CLAUDE_CONFIG_DIR`). None
  // of it may reach an agent here: what counts is the throwaway HOME alone.
  for (const name of Object.keys(process.env))
    if (/^(CLAUDE|ANTHROPIC|OPENCODE|PI_|XDG_|LOTSMAN_|KURIER_)/.test(name)) delete process.env[name];
  onlyLocal();
  const words = process.argv.slice(2);
  const how = { hold, before, wait, bare }[words[0]] ?? hold;
  const agents = words.filter((word) => word.split('=')[0] in LAUNCH);
  await Promise.all(
    (agents.length > 0 ? agents : Object.keys(LAUNCH)).map(async (word) => {
      const [id, program] = word.split('=');
      await how(id, program).catch((error) => check(id, 'ran to the end', false, error.message));
    }),
  );
  console.log(report.join('\n'));
  process.exit(wrong > 0 ? 1 : 0);
}
