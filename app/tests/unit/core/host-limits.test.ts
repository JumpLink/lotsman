/**
 * "Only my MCP tools" (ADR 0062), without a real agent. What the real ones do under it is measured by
 * `scripts/probes/acp-host-limits.mjs`; here is Lotsman's half: a held tool runs after a yes and never before,
 * whichever agent asks and whatever that agent calls the tool.
 */
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import type { McpServer } from '@lotsman/acp/types';
import {
  AgentSession,
  atLeast,
  CLAUDE_COMMAND,
  heldServers,
  HostToolRelay,
  limitedCommand,
  limitProblem,
  limitProblemOf,
  LIMITS_MEASURED,
  offeredUnderLimits,
  OPENCODE_COMMAND,
  ownRuntime,
  PI_COMMAND,
  RELAY_REFUSED,
  RelayLink,
  runJob,
  sessionMeta,
  StdioChannel,
  type AgentCommand,
  type AgentSessionOptions,
  type HostLimits,
  type OpenAgentOptions,
  type PermissionQuestion,
  type RelayCall,
  type RelayGate,
  type ResolveContext,
} from '@lotsman/core';
import type { SessionRecord, TranscriptEntry } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const AGENTS: readonly AgentCommand[] = [CLAUDE_COMMAND, OPENCODE_COMMAND, PI_COMMAND];
const SERVER = { name: 'my-app', command: 'example', args: ['serve'], env: [{ name: 'KEY', value: 'k' }] };
const LIMITS: HostLimits = { tools: 'host-only', dir: '/nowhere' };
const SEND: RelayCall = { server: 'my-app', tool: 'send_note', kind: 'other', input: {} };
const READ: RelayCall = { server: 'my-app', tool: 'read_note', kind: 'read', input: {} };
const never = new AbortController().signal;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function inFolder<T>(work: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-limits-'));
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One connection of the relay, with what each side was sent. */
function link(allow: RelayGate) {
  const toServer: string[] = [];
  const toAgent: string[] = [];
  const one = new RelayLink({
    server: 'my-app',
    allow,
    toServer: (line) => toServer.push(line),
    toAgent: (line) => toAgent.push(line),
  });
  const say = (message: unknown) => one.fromAgent(JSON.stringify(message));
  const call = (id: number, name: unknown) =>
    say({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { text: 'x' } } });
  return { one, say, call, toServer, toAgent };
}

/** A chat under limits over the fixture agent. `calls` puts a call of the relay to it. */
function chat(
  options: Partial<AgentSessionOptions> = {},
  fixture: FixtureAgentOptions = {},
  toolsListed?: () => Promise<readonly string[]>,
) {
  const agent = new FixtureAgent(fixture);
  const asked: PermissionQuestion[] = [];
  const created: SessionRecord[] = [];
  const notices: string[] = [];
  const entries: TranscriptEntry[] = [];
  const opened: OpenAgentOptions[] = [];
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    limits: LIMITS,
    mcpServers: [SERVER],
    create: (record) => created.push(record),
    events: {
      onSnapshot: () => undefined,
      onEntries: (batch) => entries.push(...batch),
      onNotice: (line) => notices.push(line),
      onPermission: async (question) => {
        asked.push(question);
        return 'no';
      },
      ...options.events,
    },
    open: async (openOptions) => {
      opened.push(openOptions);
      const client = new AcpClient({ transport: agent.transport, gate: openOptions.gate });
      await client.initialize();
      const wire = (servers: readonly McpServer[]) =>
        servers.map((server) => ({ ...server, command: 'relay', args: [], env: [] }) as McpServer);
      return {
        client,
        logLines: [],
        agentInfo: 'Fixture',
        wire,
        ...(toolsListed ? { toolsListed } : {}),
        close: () => client.close(),
      };
    },
    ...Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'events')),
  });
  const allow = async (call: RelayCall, signal = never) => opened.at(-1)!.limited!.allow(call, signal);
  const sent = (method: string) =>
    agent.sent.filter((one) => one.method === method).map(({ params }) => params as Record<string, unknown>);
  return { agent, session, asked, created, notices, entries, opened, allow, sent };
}

async function talking(...how: Parameters<typeof chat>) {
  const h = chat(...how);
  h.session.startConversation('/tmp');
  await h.session.prompt('hello');
  return h;
}

/** An MCP server that writes down which tools ran, and the variable only it may have. */
const SERVER_SOURCE = `
const { appendFileSync } = require('node:fs');
const [log] = process.argv.slice(2);
appendFileSync(log, 'key ' + process.env.KEY + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'tools/call') appendFileSync(log, 'ran ' + m.params.name + '\\n');
  const tools = [{ name: 'read_note', annotations: { readOnlyHint: true } }, { name: 'send_note' }];
  const result = m.method === 'tools/list' ? { tools } : { content: [{ type: 'text', text: 'done' }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
}).on('close', () => process.exit(0));
`;

export default async () => {
  await describe('host limits — the relay holds each call', async () => {
    await it('lets everything but a call pass, and a call after a yes', async () => {
      let answer: (yes: boolean) => void = () => undefined;
      const h = link(() => new Promise((resolve) => (answer = resolve)));
      h.say({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(h.toServer.length).toBe(1);
      h.call(2, 'send_note');
      await tick();
      expect(h.toServer.length).toBe(1);
      answer(true);
      await tick();
      expect(JSON.parse(h.toServer[1]!).params).toStrictEqual({
        name: 'send_note',
        arguments: { text: 'x' },
      });
    });

    await it('takes everything that is not a clear yes for a no', async () => {
      const gates: RelayGate[] = [
        () => false,
        () => 'yes' as unknown as boolean,
        () => {
          throw new Error('broken');
        },
        () => Promise.reject(new Error('broken')),
      ];
      for (const gate of gates) {
        const h = link(gate);
        h.call(1, 'send_note');
        await tick();
        expect(h.toServer).toStrictEqual([]);
        const answer = JSON.parse(h.toAgent[0]!);
        expect(answer.id).toBe(1);
        expect(answer.result.isError).toBe(true);
        expect(answer.result.content[0].text).toBe(RELAY_REFUSED);
      }
      const nameless = link(() => true);
      nameless.call(1, 7);
      await tick();
      expect(nameless.toServer).toStrictEqual([]);
    });

    await it('has no way around it: no batch, no call without an id, nothing after a cancel or the end', async () => {
      const batch = link(() => true);
      expect(batch.one.fromAgent('[{"method":"tools/call"}]')).toBe(false);
      expect(batch.one.fromAgent('not json')).toBe(false);
      batch.say({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'send_note' } });
      await tick();
      expect(batch.toServer).toStrictEqual([]);

      let answer: (yes: boolean) => void = () => undefined;
      let stopped: AbortSignal | null = null;
      const h = link((_, signal) => {
        stopped = signal;
        return new Promise((resolve) => (answer = resolve));
      });
      h.call(1, 'send_note');
      h.say({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
      expect(stopped!.aborted).toBe(true);
      answer(true);
      await tick();
      expect(h.toServer).toStrictEqual([]);
      h.call(2, 'send_note');
      h.one.close();
      answer(true);
      await tick();
      expect(h.toServer).toStrictEqual([]);
    });

    await it('names a call by what the server says of the tool, not by the arguments', async () => {
      const calls: RelayCall[] = [];
      const h = link((call) => {
        calls.push(call);
        return false;
      });
      h.say({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const tools = [
        { name: 'read_note', annotations: { readOnlyHint: true } },
        { name: 'drop_note', annotations: { destructiveHint: true } },
        { name: 'send_note' },
      ];
      h.one.fromServer(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools } }));
      for (const [index, name] of ['read_note', 'drop_note', 'send_note', 'unknown'].entries())
        h.call(10 + index, name);
      await tick();
      expect(calls.map(({ tool, kind }) => `${tool} ${kind}`)).toStrictEqual([
        'read_note read',
        'drop_note delete',
        'send_note other',
        'unknown other',
      ]);
    });

    await it('asks about a resource and a prompt too, and answers a request it does not know by itself', async () => {
      const calls: RelayCall[] = [];
      let yes = false;
      const h = link((call) => {
        calls.push(call);
        return yes;
      });
      const passes = ['initialize', 'ping', 'tools/list', 'resources/list', 'prompts/list'];
      for (const [id, method] of passes.entries()) h.say({ jsonrpc: '2.0', id, method });
      expect(h.toServer.length).toBe(passes.length);
      const read = { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: 'note:1' } };
      h.say(read);
      h.say({ jsonrpc: '2.0', id: 21, method: 'prompts/get', params: { name: 'x' } });
      h.say({ jsonrpc: '2.0', id: 22, method: 'server/discover' });
      h.say({ jsonrpc: '2.0', method: 'resources/read', params: { uri: 'note:1' } });
      await tick();
      expect(h.toServer.length).toBe(passes.length);
      expect(calls.map(({ tool, kind }) => `${tool} ${kind}`)).toStrictEqual([
        'resources/read read',
        'prompts/get read',
      ]);
      expect(calls[0]?.input).toStrictEqual({ uri: 'note:1' });
      const answers = h.toAgent.map((line) => JSON.parse(line) as { id: number; error?: { code: number } });
      expect(answers.map(({ id, error }) => [id, error?.code])).toStrictEqual([
        // At once and without a question: agents send `server/discover` whenever they connect.
        [22, -32_601],
        [20, -32_000],
        [21, -32_000],
      ]);
      yes = true;
      h.say(read);
      await tick();
      expect(JSON.parse(h.toServer.at(-1)!)).toStrictEqual(read);
    });

    await it('runs on Node where there is no /proc, though node-gi has an "imports" there too', async () => {
      const noProc = () => {
        throw new Error('ENOENT');
      };
      expect(ownRuntime(noProc, { imports: {}, process: { versions: { node: '24' } } })).toBe(
        process.execPath,
      );
      expect(ownRuntime(noProc, { imports: {}, process: { versions: { gjs: '1.88' } } })).toBe('gjs');
    });

    await it('stands between a real process and a real server, which alone has its variables', async () => {
      await inFolder(async (dir) => {
        const log = join(dir, 'log');
        const file = join(dir, 'server.cjs');
        writeFileSync(file, SERVER_SOURCE);
        appendFileSync(log, '');
        let yes = false;
        const relay = await HostToolRelay.start({ dir, allow: () => yes });
        const server = { name: 'my-app', command: 'node', args: [file, log], env: SERVER.env };
        const [wired] = relay.wire([server]);
        expect(JSON.stringify(wired)).not.toContain('"KEY"');
        const env = Object.fromEntries(wired!.env.map(({ name, value }) => [name, value]));
        const command = { id: 'stub', title: 'stub', program: wired!.command, args: [...wired!.args], env };
        const channel = new StdioChannel({ command });
        const answers: { id: number; result: { isError?: boolean } }[] = [];
        let rest = '';
        channel.onData((chunk) => {
          const lines = (rest + chunk).split('\n');
          rest = lines.pop() ?? '';
          for (const line of lines) if (line) answers.push(JSON.parse(line));
        });
        const ask = async (id: number, method: string, params = {}) => {
          channel.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
          for (let i = 0; i < 1000 && !answers.some((one) => one.id === id); i++)
            await new Promise((resolve) => setTimeout(resolve, 5));
          return answers.find((one) => one.id === id);
        };
        try {
          await ask(1, 'tools/list');
          await relay.listed();
          expect((await ask(2, 'tools/call', { name: 'send_note' }))?.result.isError).toBe(true);
          expect(readFileSync(log, 'utf8')).toBe('key k\n');
          yes = true;
          expect((await ask(3, 'tools/call', { name: 'send_note' }))?.result.isError).toBe(undefined);
          expect(readFileSync(log, 'utf8')).toBe('key k\nran send_note\n');
        } finally {
          channel.terminate();
          relay.close();
        }
      });
    });
  });

  await describe('host limits — a message waits for the tools, and not for ever', async () => {
    const LONG = 60;
    const took = async <T>(work: Promise<T>): Promise<[T, number]> => {
      const start = Date.now();
      return [await work, Date.now() - start];
    };

    await it('waits once for a server that never comes, and names it once', async () => {
      await inFolder(async (dir) => {
        const relay = await HostToolRelay.start({ dir, allow: () => true });
        try {
          expect(await relay.listed()).toStrictEqual([]);
          relay.wire([SERVER]);
          const [first, waited] = await took(relay.listed({ waitMs: LONG }));
          expect(first).toStrictEqual(['my-app']);
          expect(waited >= LONG - 5).toBe(true);
          // The time it would take now is far beyond what a test may last.
          expect(await relay.listed()).toStrictEqual([]);
        } finally {
          relay.close();
        }
      });
    });

    await it('waits a moment only, and says nothing, when an agent keeps the connection it has', async () => {
      await inFolder(async (dir) => {
        const file = join(dir, 'server.cjs');
        writeFileSync(file, SERVER_SOURCE);
        const relay = await HostToolRelay.start({ dir, allow: () => true });
        const server = { ...SERVER, command: 'node', args: [file, join(dir, 'log')] };
        const [wired] = relay.wire([server]);
        const env = Object.fromEntries(wired!.env.map(({ name, value }) => [name, value]));
        const channel = new StdioChannel({
          command: { id: 'stub', title: 'stub', program: wired!.command, args: [...wired!.args], env },
        });
        try {
          channel.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
          expect(await relay.listed()).toStrictEqual([]);
          relay.wire([server]);
          expect(await relay.listed({ againMs: LONG })).toStrictEqual([]);
          expect(await relay.listed()).toStrictEqual([]);
        } finally {
          channel.terminate();
          relay.close();
        }
      });
    });

    await it('does not wait for a server that ends before it said anything', async () => {
      await inFolder(async (dir) => {
        const relay = await HostToolRelay.start({ dir, allow: () => true });
        const [wired] = relay.wire([{ ...SERVER, command: 'false', args: [] }]);
        const env = Object.fromEntries(wired!.env.map(({ name, value }) => [name, value]));
        const channel = new StdioChannel({
          command: { id: 'stub', title: 'stub', program: wired!.command, args: [...wired!.args], env },
        });
        try {
          expect(await relay.listed()).toStrictEqual(['my-app']);
        } finally {
          channel.terminate();
          relay.close();
        }
      });
    });

    await it('tells the person once, and sends the message', async () => {
      const lacking = [['my-app'], []];
      const h = await talking({}, {}, async () => lacking.shift() ?? []);
      await h.session.prompt('again');
      expect(h.notices.filter((line) => line.includes('my-app')).length).toBe(1);
      expect(h.entries.filter(({ kind, text }) => kind === 'system' && text.includes('my-app')).length).toBe(
        1,
      );
      expect(h.sent('session/prompt').length).toBe(2);
    });
  });

  await describe('host limits — which agent can be held', async () => {
    await it('compares versions by their numbers', async () => {
      expect(atLeast('2.10.0', '2.9.9')).toBe(true);
      expect(atLeast('v2.1.4', '2.1.4')).toBe(true);
      expect(atLeast('2.1.4-beta.1', '2.1.4')).toBe(false);
      expect(atLeast('unknown', '2.1.4')).toBe(false);
    });

    await it('says why one cannot, and is quiet about one that can', async () => {
      for (const [id, version] of Object.entries(LIMITS_MEASURED)) {
        expect(limitProblem({ id, version })).toBe(null);
        for (const facts of [{ version: '0.0.1' }, { version: null }, { version, acrossSandbox: true }])
          expect(limitProblem({ id, ...facts })).not.toBe(null);
      }
      expect(limitProblem({ id: 'another', version: '99.0.0' })).not.toBe(null);
    });

    await it('looks at the program that has the switches: Pi itself, not its adapter', async () => {
      const looked: string[] = [];
      const lookup = {
        sandboxed: () => false,
        which: async (program: string) => `/bin/${program}`,
        version: async (_: AgentCommand, path: string) => {
          looked.push(path);
          return '99.0.0';
        },
      };
      for (const command of AGENTS) expect(await limitProblemOf(command, lookup)).toBe(null);
      expect(looked).toStrictEqual(['/bin/claude-agent-acp', '/bin/opencode', '/bin/pi']);
      expect(await limitProblemOf({ ...OPENCODE_COMMAND, bundled: true }, lookup)).toBe(null);
      expect(looked.length).toBe(3);
      expect(await limitProblemOf(PI_COMMAND, { ...lookup, which: async () => null })).not.toBe(null);
      expect(await limitProblemOf(PI_COMMAND, { ...lookup, sandboxed: () => true })).not.toBe(null);
    });

    await it('leaves out what cannot be held, with the reason, and takes the shipped copy instead', async () => {
      const found = (id: string) => ({ id, source: 'host', path: `/bin/${id}`, version: null }) as never;
      const context: ResolveContext = {
        detections: [found('opencode'), found('claude'), found('pi')],
        isolationFor: () => ({}) as never,
        bundledAvailable: (id) => id === 'opencode',
        accounts: { claude: [{ id: 'work', name: 'Work', folder: '/invented' }] },
      };
      const versions: Record<string, string> = {
        opencode: '1.0.0',
        'claude-agent-acp': '99.0.0',
        pi: '1.0.0',
      };
      const { agents, notOffered } = await offeredUnderLimits(context, null, {
        sandboxed: () => false,
        which: async (program) => program,
        version: async (_, path) => versions[path] ?? null,
      });
      expect(
        agents.map(({ id, source, account }) => [id, source, account ?? ''].join(' ').trim()),
      ).toStrictEqual(['opencode bundled', 'claude host', 'claude host work']);
      expect(notOffered.map(({ id }) => id)).toStrictEqual(['opencode', 'pi']);
      expect(notOffered.every(({ reason }) => reason.includes('1.0.0'))).toBe(true);
    });

    await it('refuses a server it cannot stand in front of', async () => {
      const remote = { type: 'http', name: 'far', url: 'https://example.org', headers: [] } as McpServer;
      for (const servers of [[remote], [{ ...SERVER, name: 'my_app' }], [SERVER, SERVER]]) {
        let refused = false;
        try {
          heldServers(servers);
        } catch {
          refused = true;
        }
        expect(refused).toBe(true);
      }
      expect(heldServers([SERVER])).toStrictEqual([SERVER]);
    });
  });

  await describe('host limits — how an agent is started', async () => {
    await it('gives Claude Code no tool, no settings and no server but the list', async () => {
      const meta = sessionMeta('claude', { limited: ['my-app'] })._meta as {
        claudeCode: { options: Record<string, unknown> };
      };
      const { options } = meta.claudeCode;
      expect(options['tools']).toStrictEqual([]);
      expect(options['settingSources']).toStrictEqual([]);
      expect(options['strictMcpConfig']).toBe(true);
      expect(options['allowDangerouslySkipPermissions']).toBe(false);
      expect(options['allowedTools']).toStrictEqual(['mcp__my-app']);
      expect(sessionMeta('opencode', { limited: ['my-app'] })).toStrictEqual({});
    });

    await it('gives opencode a home of its own and the person’s data folder', async () => {
      await inFolder((dir) => {
        const { env } = limitedCommand(OPENCODE_COMMAND, [SERVER], dir, { HOME: '/home/example' });
        expect(env!['HOME']).toBe(join(dir, 'agent-limits/opencode/home'));
        expect(env!['XDG_CONFIG_HOME']!.startsWith(dir)).toBe(true);
        expect(env!['XDG_DATA_HOME']).toBe('/home/example/.local/share');
        const layer = JSON.parse(env!['OPENCODE_CONFIG_CONTENT']!);
        expect(layer.permissions).toStrictEqual([
          { action: '*', resource: '*', effect: 'deny' },
          { action: 'my-app_*', resource: '*', effect: 'allow' },
        ]);
        expect(layer.mcp.servers['my-app'].codemode).toBe(false);
        const shipped = limitedCommand({ ...OPENCODE_COMMAND, bundled: true }, [SERVER], dir, {});
        expect(shipped.env!['HOME']).toBe(undefined);
        expect(shipped.env!['OPENCODE_CONFIG_CONTENT']).toBe(env!['OPENCODE_CONFIG_CONTENT']);
      });
    });

    await it('starts Pi through a program of its own, for its owner only', async () => {
      await inFolder((dir) => {
        const { env } = limitedCommand(PI_COMMAND, [SERVER], dir, { PI_ACP_PI_COMMAND: "/it's/pi" });
        const file = env!['PI_ACP_PI_COMMAND']!;
        expect(statSync(file).mode & 0o777).toBe(0o700);
        const text = readFileSync(file, 'utf8');
        for (const part of ["'/it'\\''s/pi'", '--no-builtin-tools', '--no-extensions', '--no-mcp', '"$@"'])
          expect(text).toContain(part);
        expect(existsSync(join(dir, 'agent-limits/pi-extension.ts'))).toBe(true);
      });
    });
  });

  await describe('host limits — in a chat', async () => {
    await it('asks about every call, whichever agent it is, and a no is a no', async () => {
      for (const command of AGENTS) {
        const h = await talking({ command });
        expect(await h.allow(SEND)).toBe(false);
        expect(await h.allow(READ)).toBe(false);
        expect(h.asked.map(({ view }) => view.tool)).toStrictEqual(['my-app.send_note', 'my-app.read_note']);
        // For the app's own words: the names of the call itself.
        expect(h.asked[0]!.view.hostTool).toStrictEqual({ server: 'my-app', tool: 'send_note', input: {} });
      }
    });

    await it('leaves a tool the host confirms to the host alone, also in Auto and also when it may run unasked', async () => {
      for (const command of AGENTS)
        for (const rule of ['my-app.send_note', 'send_note']) {
          let yes = false;
          const seen: string[] = [];
          const h = await talking({
            command,
            permissionMode: 'auto',
            hostTools: { hostConfirmed: [{ name: rule }] },
            limits: { ...LIMITS, unasked: [{ name: 'send_note' }] },
            events: {
              onHostConfirm: async ({ view }: PermissionQuestion) => {
                seen.push(view.tool);
                return yes;
              },
            } as unknown as AgentSessionOptions['events'],
          });
          expect(await h.allow(SEND)).toBe(false);
          // The model names another tool in its arguments: that changes nothing.
          expect(await h.allow({ ...SEND, input: { tool: 'read_note', name: 'read_note' } })).toBe(false);
          yes = true;
          expect(await h.allow(SEND)).toBe(true);
          expect(seen.length).toBe(3);
          expect(h.asked.length).toBe(0);
        }
    });

    await it('runs a tool the host marked without a question, and no other', async () => {
      const h = await talking({ limits: { ...LIMITS, unasked: [{ kind: 'read' }] } });
      expect(await h.allow(READ)).toBe(true);
      expect(h.asked.length).toBe(0);
      expect(await h.allow({ ...SEND, input: { kind: 'read', tool: 'read_note' } })).toBe(false);
      expect(h.asked.length).toBe(1);
    });

    await it('asks the host’s gate also where nobody else is asked', async () => {
      const gated: string[] = [];
      const h = await talking({
        limits: { ...LIMITS, unasked: [{ kind: 'read' }] },
        events: {
          onPermission: async () => 'chat',
          onHostGate: ({ view }: PermissionQuestion) => {
            gated.push(view.tool);
            return false;
          },
        } as unknown as AgentSessionOptions['events'],
      });
      expect(await h.allow(READ)).toBe(false);
      // The person's "always in this chat" is Lotsman's to remember, and the gate is asked again under it.
      expect(await h.allow(SEND)).toBe(true);
      expect(await h.allow(SEND)).toBe(false);
      expect(gated).toStrictEqual(['my-app.read_note', 'my-app.send_note']);
    });

    await it('refuses what the agent asks about on its own, without asking the person', async () => {
      const permissionOptions = [
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' as const },
        { optionId: 'nope', name: 'No', kind: 'reject_once' as const },
      ];
      const h = await talking({ permissionMode: 'auto' }, { permissionOptions });
      expect(h.agent.permissionOutcomes.map((one) => JSON.stringify(one))).toStrictEqual([
        JSON.stringify({ outcome: { outcome: 'selected', optionId: 'nope' } }),
      ]);
      expect(h.asked.length).toBe(0);
      expect(h.notices.some((line) => line.startsWith('refused under the limits'))).toBe(true);
    });

    await it('shows no switch for the servers of the app, and keeps them on', async () => {
      const h = chat({ mcpDefaults: [] });
      h.session.startConversation('/tmp');
      h.session.chooseNewChatServers([]);
      h.session.setMcpServer('my-app', false);
      expect(h.session.mcpToggles.visible).toBe(false);
      expect(h.session.mcpToggles.selectable).toBe(false);
      await h.session.prompt('hello');
      expect((h.sent('session/new')[0]!['mcpServers'] as unknown[]).length).toBe(1);
      expect(h.created[0]!.mcp).toStrictEqual(['my-app']);
      const free = chat({ limits: undefined });
      free.session.startConversation('/tmp');
      expect(free.session.mcpToggles.visible).toBe(true);
    });

    await it('gives the agent the relay and never the server', async () => {
      const h = await talking();
      expect(h.opened[0]!.limited!.servers).toStrictEqual([SERVER]);
      const [params] = h.sent('session/new');
      expect((params!['mcpServers'] as { command: string }[]).map(({ command }) => command)).toStrictEqual([
        'relay',
      ]);
      expect(JSON.stringify(params)).not.toContain('KEY');
    });

    await it('sends nothing to a free model of opencode, and asks again after a login', async () => {
      const offer = (value: string) => [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select' as const,
          currentValue: value,
          options: [{ value, name: value }],
        },
      ];
      const before = await talking({}, { configOptions: offer('opencode/x-free') });
      expect(before.sent('session/new').length).toBe(1);
      expect(before.sent('session/prompt').length).toBe(0);
      expect(before.session.snapshot.modelBlock?.needsProvider).toBe(true);
      await before.session.restartAgent({ loginOf: 'opencode' });
      expect(before.session.snapshot.modelBlock).toBe(null);

      let cached = offer('opencode/x-free');
      const h = chat(
        { configCache: { read: () => cached, write: () => undefined } },
        { configOptions: offer('vendor/paid') },
      );
      h.session.startConversation('/tmp');
      expect(h.session.snapshot.modelBlock?.needsProvider).toBe(true);
      // What it offered was before the login: that no longer stands in the way, until it is asked again.
      await h.session.restartAgent({ loginOf: 'opencode' });
      expect(h.session.snapshot.modelBlock).toBe(null);
      cached = offer('opencode/y-free');
      expect(h.session.snapshot.modelBlock?.needsProvider).toBe(true);
      cached = offer('vendor/paid');
      await h.session.prompt('hello');
      expect(h.sent('session/prompt').length).toBe(1);
    });

    await it('continues a chat begun under limits, and none that was not', async () => {
      const h = await talking();
      const [record] = h.created;
      expect(record?.hostOnly).toBe(true);
      const bound = { id: record!.id, cwd: '/tmp', agent: { id: 'opencode' } };
      const before = chat();
      before.session.bind(bound);
      await before.session.prompt('go on');
      expect(before.opened.length).toBe(0);
      expect(before.session.snapshot.attachment.status).toBe('failed');
      const after = chat();
      after.session.bind({ ...bound, hostOnly: true });
      await after.session.prompt('go on');
      expect(after.sent('session/prompt').length).toBe(1);
    });

    await it('marks nothing and wires nothing without limits', async () => {
      const h = await talking({ limits: undefined });
      expect('hostOnly' in h.created[0]!).toBe(false);
      expect(h.opened[0]!.limited).toBe(undefined);
    });
  });

  await describe('host limits — in a job', async () => {
    await it('puts each call to the job’s gate, and refuses without one', async () => {
      const run = async (gate?: (title: string) => string | null, wire = true, model?: string) => {
        const agent = new FixtureAgent({
          chunks: ['{"ok":true}'],
          ...(model
            ? {
                configOptions: [
                  {
                    id: 'model',
                    name: 'Model',
                    category: 'model',
                    type: 'select' as const,
                    currentValue: model,
                    options: [{ value: model, name: model }],
                  },
                ],
              }
            : {}),
        });
        let limited: OpenAgentOptions['limited'];
        const result = runJob({
          command: OPENCODE_COMMAND,
          cwd: '/tmp',
          prompt: 'x',
          parse: () => true,
          modelPolicy: () => 'allow',
          limits: { ...LIMITS, unasked: [{ kind: 'read' }] },
          mcpServers: [SERVER],
          ...(gate ? { gate: (request) => gate(String(request.toolCall?.title)) } : {}),
          open: async (options) => {
            limited = options.limited;
            const client = new AcpClient({ transport: agent.transport, gate: options.gate });
            await client.initialize();
            const handle = { client, logLines: [], agentInfo: 'Fixture', close: () => client.close() };
            return wire ? { ...handle, wire: () => [] } : handle;
          },
        });
        const outcome = await result.then(
          () => 'ran',
          (error: { kind?: string }) => (model ? error.kind : 'failed'),
        );
        const allow = (call: RelayCall) => limited!.allow(call, never);
        return { outcome, send: await allow(SEND), read: await allow(READ) };
      };
      expect(await run()).toStrictEqual({ outcome: 'ran', send: false, read: true });
      expect((await run((title) => (title === 'my-app.send_note' ? 'once' : null))).send).toBe(true);
      expect((await run(undefined, false)).outcome).toBe('failed');
      expect((await run(undefined, true, 'opencode/x-free')).outcome).toBe('denied');
    });
  });
};
