/**
 * What the MCP probes share: a harmless server that notes its own start, and a local stand-in for the model
 * API, so a real agent runs without a login, a cost or a look at the person's files.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';

export function runMcpServer() {
  const name = process.env.PROBE_NAME;
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  appendFileSync(process.env.PROBE_LOG, `${name} started ${process.pid} ${process.env.TMPDIR ?? 'unset'}\n`);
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

/**
 * The model API: one short answer per request, the offered `probe_*` tools noted. `onRequest` sees what the
 * agent sent, as text.
 */
export function fakeApi(offers, onRequest = () => {}) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url.includes('/messages') || req.url.includes('count_tokens')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ input_tokens: 1, data: [] }));
      }
      const request = JSON.parse(body);
      onRequest(body);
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
      // "DELEGATE" in the newest message starts the subagent `helper`, once; "SHELL:" runs the rest of its line.
      const last = JSON.stringify(request.messages?.at(-1) ?? '');
      const agentTool = (request.tools ?? []).find(({ name }) => name === 'Agent' || name === 'Task')?.name;
      const delegate = agentTool !== undefined && last.includes('DELEGATE') && !last.includes('tool_result');
      const shellTool = (request.tools ?? []).find(({ name }) => /^(bash|shell)$/i.test(name))?.name;
      // Anywhere in the talk: an agent may put a message of its own after the person's.
      const talk = JSON.stringify(request.messages ?? []);
      const command = talk.includes('tool_result') ? undefined : /SHELL:(.*?)END/.exec(talk)?.[1]?.trim();
      const shell = shellTool !== undefined && command !== undefined;
      const input = shell
        ? { command, description: 'look' }
        : { description: 'help', prompt: 'Say ok.', subagent_type: 'helper' };
      const calls = shell || delegate;
      const block = calls
        ? { type: 'tool_use', id: `toolu_${offers.length}`, name: shell ? shellTool : agentTool, input: {} }
        : { type: 'text', text: '' };
      const delta = calls
        ? { type: 'input_json_delta', partial_json: JSON.stringify(input) }
        : { type: 'text_delta', text: 'ok' };
      const stop_reason = calls ? 'tool_use' : 'end_turn';
      if (!request.stream) {
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({ ...message, stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }),
        );
      }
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

/**
 * Run this script again where only this computer can be reached. An agent that does not take the stand-in may
 * ask a model on the internet without a word: opencode did, with its free one.
 */
export function onlyLocal() {
  if (process.env.PROBE_ONLY_LOCAL) return;
  const { status } = spawnSync(
    'unshare',
    ['-rn', 'sh', '-c', 'ip link set lo up && exec "$@"', 'sh', process.execPath, ...process.argv.slice(1)],
    { stdio: 'inherit', env: { ...process.env, PROBE_ONLY_LOCAL: '1' } },
  );
  process.exit(status ?? 1);
}

/** opencode's config for the stand-in: a provider of its own, described in full, and no other. */
export const openCodeConfig = (url) => ({
  model: 'stand-in/m',
  enabled_providers: ['stand-in'],
  provider: {
    'stand-in': {
      npm: '@ai-sdk/anthropic',
      options: { baseURL: `${url}/v1`, apiKey: 'none' },
      models: { m: { name: 'M', limit: { context: 200_000, output: 8000 }, tool_call: true } },
    },
  },
});

export const AGENTS = {
  claude: { program: 'claude-agent-acp', args: [] },
  opencode: { program: 'opencode', args: ['acp'] },
  pi: { program: 'pi-acp', args: [] },
};
