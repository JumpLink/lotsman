#!/usr/bin/env node
/**
 * Does one call of the show tool give one fragment (ADR 0065)? Measured on the real agents with the code
 * Lotsman runs (`FragmentCalls`): to be run when an agent was updated. No login, no cost, nothing of the
 * person's: a throwaway HOME, a server with a tool like ours, and a local stand-in for the model that calls it
 * once, with a mistake, with 16 KB, and twice from a script where the agent has one. Then another process loads
 * the session, and nothing may be added. The same with a page (ADR 0066): one of 64 KB in the call, and one in a file.
 * And where the agent runs the server, which looks for that file in the session's folders. Pi takes a call of a tool it has not loaded only from a script.
 *
 * For Claude Code also whether it asks: never for the tool the session was opened with (`sessionMeta`), and as
 * before for another tool of the same server, and for this one in a session without that.
 *
 * Exits with 1 when a count is wrong. `RAW=1` prints what the agent said about each call.
 *
 * Usage: node scripts/probes/acp-show.mjs [claude|opencode|pi …]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { AGENTS, onlyLocal, openCodeConfig } from './mcp-bench.mjs';

const SELF = fileURLToPath(import.meta.url);
const SERVER = 'my-app';
const TOOL = 'show_it';
const OTHER = 'other';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const fragment = (title, text = 'x') => ({ title, summary: 'A test.', blocks: [{ kind: 'text', text }] });
const LARGE = {
  ...fragment('large'),
  blocks: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ kind: 'text', text: String(n).repeat(1950) })),
};

const page = (title, source) => ({ ...fragment(title), blocks: [{ kind: 'page', ...source }] });
const HTML = `<p>${'x'.repeat(64 * 1024 - 3)}`;

/** The names of the tool for the model, and how a script reaches it. */
const NAMES = {
  claude: { tool: `mcp__${SERVER}__${TOOL}` },
  opencode: { tool: `${SERVER}_${TOOL}`, script: 'execute', path: `tools["${SERVER}"].${TOOL}` },
  pi: { script: 'codemode', path: `tools.mcp__my_app__${TOOL}` },
};

function runServer() {
  // Beside what `pageFolders` asks: whether the agent runs it in the session's folder and hands on its variables.
  writeFileSync(process.env.WHERE, `${process.cwd()} ${process.env.LOTSMAN_TMPDIR}`);
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const m = JSON.parse(line);
      if (m.id === undefined) return;
      const wrong = m.params?.arguments?.title === 'wrong';
      const answers = {
        initialize: {
          protocolVersion: m.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER, version: '0' },
        },
        'tools/list': {
          tools: [TOOL, OTHER].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
        },
        'tools/call': { content: [{ type: 'text', text: 'x' }], ...(wrong ? { isError: true } : {}) },
      };
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answers[m.method] ?? {} })}\n`,
      );
    })
    .on('close', () => process.exit(0));
}

/** The stand-in model: it asks for the next of `plan` whenever tools are offered. */
function model(plan) {
  let count = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.setHeader('content-type', 'application/json');
        return res.end('{"input_tokens":1,"data":[]}');
      }
      const request = JSON.parse(body);
      const call = (request.tools ?? []).length > 0 ? plan.shift() : undefined;
      const usage = { input_tokens: 1, output_tokens: 1 };
      const message = { id: 'msg_1', type: 'message', role: 'assistant', model: request.model, usage };
      if (!request.stream) {
        res.setHeader('content-type', 'application/json');
        const content = [{ type: 'text', text: 'ok' }];
        return res.end(JSON.stringify({ ...message, stop_reason: 'end_turn', content }));
      }
      const block = call
        ? { type: 'tool_use', id: `toolu_${process.pid}_${++count}`, name: call.name, input: {} }
        : { type: 'text', text: '' };
      const delta = call
        ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
        : { type: 'text_delta', text: 'ok' };
      const stop_reason = call ? 'tool_use' : 'end_turn';
      res.setHeader('content-type', 'text/event-stream');
      for (const event of [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

async function probe(id) {
  const { openAgent } = await import('../../packages/core/src/run.ts');
  const { withMcpEnv } = await import('../../packages/core/src/agents/pi.ts');
  const { FragmentCalls } = await import('../../packages/core/src/fragment/calls.ts');
  const { sessionMeta } = await import('../../packages/core/src/session-meta.ts');
  const { toTranscript } = await import('../../packages/core/src/transcript.ts');

  const root = mkdtempSync(join(tmpdir(), 'lotsman-show-'));
  const dir = (...parts) => {
    const path = join(root, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const plan = [];
  const api = await model(plan);
  const url = `http://127.0.0.1:${api.address().port}`;
  const cwd = dir('work');
  // Its default is Auto, whose own check needs a real model.
  writeFileSync(
    join(dir('home', '.claude'), 'settings.json'),
    JSON.stringify({ permissions: { defaultMode: 'default' } }),
  );
  writeFileSync(
    join(dir('config', 'opencode'), 'opencode.json'),
    JSON.stringify({
      ...openCodeConfig(url),
      permissions: [{ action: '*', resource: '*', effect: 'allow' }],
    }),
  );
  const pi = dir('pi');
  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { anthropic: { baseUrl: url } } }));
  writeFileSync(
    join(pi, 'settings.json'),
    JSON.stringify({
      defaultProvider: 'anthropic',
      defaultModel: 'claude-sonnet-5-6',
      defaultTools: ['read', 'codemode'],
      packages: [resolve(SELF, '..', '..', '..', 'pi-extension')],
    }),
  );
  const env = {
    HOME: dir('home'),
    XDG_CONFIG_HOME: dir('config'),
    XDG_DATA_HOME: dir('data'),
    XDG_CACHE_HOME: dir('cache'),
    XDG_STATE_HOME: dir('state'),
    // Named, or a value the shell has leads to the person's own.
    CLAUDE_CONFIG_DIR: dir('home', '.claude'),
    PI_CODING_AGENT_DIR: pi,
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: 'none',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    TMPDIR: dir('tmp'),
    LOTSMAN_TMPDIR: dir('tmp'),
  };
  const where = join(root, 'where');
  const tmp = dir('tmp');
  const servers = [
    {
      name: SERVER,
      command: process.execPath,
      args: [SELF, '--server'],
      env: [{ name: 'WHERE', value: where }],
    },
  ];
  const plain = { id, title: id, ...AGENTS[id], env };
  const command = id === 'pi' ? withMcpEnv(plain, servers) : plain;

  const record = [];
  const kept = new Map();
  let asked = 0;
  const start = async () => {
    const calls = new FragmentCalls({
      tool: { server: SERVER, tool: TOOL, ours: () => true },
      servers: () => servers,
      record: () => record,
      pages: { folders: () => [cwd, tmp], keep: (_id, name, html) => kept.set(name, html) },
    });
    const gate = {
      permission: ({ options }) => {
        asked++;
        return options.find(({ kind }) => kind === 'allow_once')?.optionId ?? null;
      },
    };
    const handle = await openAgent({ command, gate });
    handle.client.onSessionUpdate((notification) => {
      const { sessionId, update } = notification;
      if (process.env.RAW && update.sessionUpdate.startsWith('tool_call'))
        console.log('   ', JSON.stringify(update).slice(0, 400));
      const at = new Date().toISOString();
      record.push(...calls.take(sessionId, update, at, toTranscript(notification, at)));
    });
    return handle;
  };
  const shown = () => record.filter((entry) => entry.fragment).map((entry) => entry.fragment.data.title);

  const { tool, script, path } = NAMES[id];
  const inCode = (...inputs) => ({
    name: script,
    input: { code: inputs.map((input) => `await ${path}(${JSON.stringify(input)});`).join(' ') },
  });
  const once = (input) => (tool ? { name: tool, input } : inCode(input));
  const steps = [
    { what: 'one call', call: once(fragment('one')), want: 'one' },
    { what: 'with a mistake', call: once(fragment('wrong')), want: '' },
    { what: '16 KB', call: once(LARGE), want: 'large' },
    { what: 'a page of 64 KB', call: once(page('page', { html: HTML })), want: 'page' },
    { what: 'a page in a file', call: once(page('file', { file: join(tmp, 'a.html') })), want: 'file' },
    ...(script ? [{ what: 'two in a script', call: inCode(fragment('a'), fragment('b')), want: 'a b' }] : []),
  ];
  writeFileSync(join(tmp, 'a.html'), 'x'.repeat(2 * 1024 * 1024));
  let wrong = 0;
  const check = (what, got, want) => {
    if (got !== want) wrong++;
    console.log(`${id.padEnd(9)} ${got === want ? 'ok   ' : 'WRONG'} ${what}: ${got || 'nothing'}`);
  };
  let handle = await start();
  try {
    const plainly = { cwd, mcpServers: servers };
    const about = { ...plainly, ...sessionMeta(id, { show: { server: SERVER, tool: TOOL } }) };
    const turn = async (sessionId, call) => {
      asked = 0;
      plan.push(call);
      await handle.toolsListed?.();
      await handle.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'Say ok.' }] });
      await pause(200);
    };
    const { sessionId } = await handle.client.newSession(about);
    for (const { what, call, want } of steps) {
      const before = shown().length;
      await turn(sessionId, call);
      check(what, shown().slice(before).join(' '), want);
      if (id === 'claude') check(`${what}, questions`, String(asked), '0');
    }
    if (id === 'claude') {
      await turn(sessionId, { name: `mcp__${SERVER}__${OTHER}`, input: {} });
      check('another tool of the server, questions', String(asked), '1');
      const without = await handle.client.newSession(plainly);
      await turn(without.sessionId, once(fragment('one')));
      check('a session that does not name it, questions', String(asked), '1');
    }
    check('both pages are whole', [...kept.values()].map((html) => html.length).join(' '), '65536 2097152');
    check('the server runs in', readFileSync(where, 'utf8'), `${cwd} ${tmp}`);
    const before = shown().length;
    await handle.close();
    handle = await start();
    const lines = record.length;
    await handle.client.reattach(sessionId, about);
    await pause(500);
    check(`loaded again (${record.length - lines} lines)`, shown().slice(before).join(' '), '');
  } finally {
    await handle.close();
    api.close();
    api.closeAllConnections();
    await pause(300);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return wrong;
}

if (process.argv[2] === '--server') runServer();
else {
  onlyLocal();
  const ids = process.argv.slice(2);
  const wrong = await Promise.all((ids.length > 0 ? ids : Object.keys(AGENTS)).map(probe));
  process.exit(wrong.some(Boolean) ? 1 : 0);
}
