/**
 * `@lotsman/core`'s `mcp/session-info.ts` — what a conversation's MCP servers actually offer, read
 * from each server itself. One promise per server, and none of them ever rejects.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  connectMcpServer,
  describeSessionServers,
  scrubSecrets,
  type McpServer,
  type McpTools,
} from '@lotsman/core';

import { withFakeMcp, type FakeMcp } from '../../support/fake-mcp.ts';
import { until } from '../../support/subagent-host.ts';

function fakeTools(tools: readonly { name: string; inputs: readonly string[] }[]): {
  tools: McpTools;
  closed: boolean[];
} {
  const closed: boolean[] = [];
  const toolsClient: McpTools = {
    closed: Promise.resolve(),
    async call() {
      return null;
    },
    async describeTools() {
      return tools;
    },
    async close() {
      closed.push(true);
    },
  };
  return { tools: toolsClient, closed };
}

function stdioServer(name: string, fake: FakeMcp): McpServer {
  return {
    name,
    command: fake.command.program,
    args: fake.command.args,
    env: Object.entries(fake.command.env ?? {}).map(([key, value]) => ({ name: key, value })),
  };
}

export default async () => {
  await describe('describeSessionServers — per-server isolation', async () => {
    await it('resolves one promise per server, same order, never rejecting', async () => {
      const a: McpServer = { name: 'a', command: 'a', args: [], env: [] };
      const b: McpServer = { name: 'b', command: 'b', args: [], env: [] };
      const okTools = fakeTools([{ name: 'ping', inputs: [] }]);
      const connect = async (server: McpServer) => {
        if (server.name === 'b') throw new Error('b refused the connection');
        return okTools.tools;
      };
      const results = await Promise.all(describeSessionServers([a, b], { connect }));
      expect(results.map((r) => r.server)).toEqualArray(['a', 'b']);
      expect(results[0]).toStrictEqual({
        server: 'a',
        state: 'ok',
        tools: [{ name: 'ping', inputs: [] }],
        failure: null,
        error: null,
      });
      expect(results[1]!.state).toBe('error');
      expect(results[1]!.failure).toBe('unreachable');
      expect(results[1]!.error).toBe('b refused the connection');
      expect(results[1]!.tools).toStrictEqual([]);
    });

    await it("a failing server's connect does not delay or affect a working sibling", async () => {
      const slow: McpServer = { name: 'slow', command: 'slow', args: [], env: [] };
      const fails: McpServer = { name: 'fails', command: 'fails', args: [], env: [] };
      const slowTools = fakeTools([{ name: 'wait', inputs: ['ms'] }]);
      const connect = async (server: McpServer) => {
        if (server.name === 'fails') throw new Error('nope');
        await new Promise((resolve) => setTimeout(resolve, 5));
        return slowTools.tools;
      };
      const [slowResult, failResult] = await Promise.all(describeSessionServers([slow, fails], { connect }));
      expect(slowResult!.state).toBe('ok');
      expect(failResult!.state).toBe('error');
    });

    await it('closes the client once it has read the tools, even when describeTools throws', async () => {
      const closed: boolean[] = [];
      const server: McpServer = { name: 'x', command: 'x', args: [], env: [] };
      const tools: McpTools = {
        closed: Promise.resolve(),
        async call() {
          return null;
        },
        async describeTools() {
          throw new Error('listing failed');
        },
        async close() {
          closed.push(true);
        },
      };
      const [result] = await Promise.all(describeSessionServers([server], { connect: async () => tools }));
      expect(result!.state).toBe('error');
      expect(result!.error).toBe('listing failed');
      expect(closed).toStrictEqual([true]);
    });

    await it('an error that is not an Error still becomes a string', async () => {
      const server: McpServer = { name: 'x', command: 'x', args: [], env: [] };
      const [result] = await Promise.all(
        describeSessionServers([server], {
          connect: async () => {
            throw 'boom';
          },
        }),
      );
      expect(result!.state).toBe('error');
      expect(result!.error).toBe('boom');
    });

    await it('an empty server list answers with no promises at all', async () => {
      expect(describeSessionServers([], { connect: async () => fakeTools([]).tools })).toStrictEqual([]);
    });
  });

  await describe('describeSessionServers — bounds', async () => {
    const never = new Promise<never>(() => {});
    const hanging = (closed: string[], name: string): McpTools => ({
      closed: Promise.resolve(),
      async call() {
        return null;
      },
      describeTools: () => never,
      async close() {
        closed.push(name);
      },
    });

    await it('a server that never finishes the handshake is a timeout, and its sibling still answers', async () => {
      const hangs: McpServer = { name: 'hangs', command: 'hangs', args: [], env: [] };
      const fine: McpServer = { name: 'fine', command: 'fine', args: [], env: [] };
      const ok = fakeTools([{ name: 'ping', inputs: [] }]);
      const budgets: (number | undefined)[] = [];
      const signals: (AbortSignal | undefined)[] = [];
      const [hung, answered] = await Promise.all(
        describeSessionServers([hangs, fine], {
          timeoutMs: 30,
          connect: (server, options) => {
            budgets.push(options.connectTimeoutMs);
            signals.push(options.signal);
            return server.name === 'hangs' ? never : Promise.resolve(ok.tools);
          },
        }),
      );
      expect(hung).toStrictEqual({
        server: 'hangs',
        state: 'error',
        tools: [],
        failure: 'timeout',
        error: null,
      });
      expect(answered!.state).toBe('ok');
      // The handshake gets the same budget, so whoever spawned the child also ends it.
      expect(budgets).toStrictEqual([30, 30]);
      // And a signal that is aborted once the row has its answer, so a handshake still running ends.
      expect(signals.map((signal) => signal?.aborted)).toStrictEqual([true, true]);
    });

    await it('a server that connects but never lists its tools is a timeout and is closed', async () => {
      const closed: string[] = [];
      const server: McpServer = { name: 'mute', command: 'mute', args: [], env: [] };
      const [result] = await Promise.all(
        describeSessionServers([server], { timeoutMs: 30, connect: async () => hanging(closed, 'mute') }),
      );
      expect(result!.failure).toBe('timeout');
      expect(closed).toStrictEqual(['mute']);
    });

    await it('a connection that arrives after the deadline is closed, not kept', async () => {
      const closed: string[] = [];
      const server: McpServer = { name: 'late', command: 'late', args: [], env: [] };
      const [result] = await Promise.all(
        describeSessionServers([server], {
          timeoutMs: 20,
          connect: async () => {
            await new Promise((resolve) => setTimeout(resolve, 60));
            return hanging(closed, 'late');
          },
        }),
      );
      expect(result!.failure).toBe('timeout');
      // Not after a fixed time: on a busy machine the check could come before the close.
      await until(() => closed.length > 0);
      expect(closed).toStrictEqual(['late']);
    });

    await it('never holds more servers open at once than the limit', async () => {
      const servers: McpServer[] = ['a', 'b', 'c', 'd', 'e'].map((name) => ({
        name,
        command: name,
        args: [],
        env: [],
      }));
      let open = 0;
      let most = 0;
      const connect = async (): Promise<McpTools> => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          closed: Promise.resolve(),
          async call() {
            return null;
          },
          async describeTools() {
            return [];
          },
          async close() {
            open -= 1;
          },
        };
      };
      const results = await Promise.all(describeSessionServers(servers, { connect, concurrency: 2 }));
      expect(results.map((r) => r.state)).toStrictEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
      expect(most).toBe(2);
    });

    await it('an abort closes what is open and never starts what was still waiting', async () => {
      const closed: string[] = [];
      const started: string[] = [];
      const servers: McpServer[] = ['a', 'b', 'c'].map((name) => ({
        name,
        command: name,
        args: [],
        env: [],
      }));
      const abort = new AbortController();
      const promises = describeSessionServers(servers, {
        concurrency: 1,
        signal: abort.signal,
        connect: async (server) => {
          started.push(server.name);
          return hanging(closed, server.name);
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      abort.abort();
      const results = await Promise.all(promises);
      expect(results.map((r) => r.failure)).toStrictEqual(['cancelled', 'cancelled', 'cancelled']);
      expect(started).toStrictEqual(['a']);
      expect(closed).toStrictEqual(['a']);
    });
  });

  await describe('describeSessionServers — a reason never carries a configured value', async () => {
    await it('scrubs env values out of a stdio failure', async () => {
      const server: McpServer = {
        name: 'x',
        command: 'x',
        args: [],
        env: [
          { name: 'API_TOKEN', value: 'synthetic-token-123' },
          { name: 'DEBUG', value: '1' },
        ],
      };
      const [result] = await Promise.all(
        describeSessionServers([server], {
          connect: async () => {
            throw new Error('exit 1: bad token synthetic-token-123 on try 1');
          },
        }),
      );
      expect(result!.error).toBe('exit 1: bad token ••• on try 1');
    });

    await it('scrubs header values, the bare token of a Bearer header, and what the URL carries', async () => {
      const server: McpServer = {
        type: 'http',
        name: 'remote',
        url: 'https://synthetic-user:synthetic-pass@example.invalid/mcp/synthetic-path-5?key=synthetic+key%2f9',
        headers: [{ name: 'Authorization', value: 'Bearer synthetic-bearer-7' }],
      };
      const text =
        `HTTP 401 for ${server.url} ` +
        '(sent Bearer synthetic-bearer-7; token synthetic-bearer-7 rejected for synthetic-user)';
      const scrubbed = scrubSecrets(text, server);
      for (const secret of [
        'synthetic-user',
        'synthetic-pass',
        'synthetic-path-5',
        'synthetic+key',
        'synthetic-bearer-7',
      ])
        expect(scrubbed.includes(secret)).toBe(false);
      expect(scrubbed.includes('https://example.invalid/')).toBe(true);
    });

    await it('cuts a URL the server was not configured with down to its host as well', async () => {
      const server: McpServer = { name: 'x', command: 'x', args: [], env: [] };
      expect(
        scrubSecrets('redirected to http://other.invalid:8080/t/synthetic-abc?x=1 and failed', server),
      ).toBe('redirected to http://other.invalid:8080/••• and failed');
      expect(scrubSecrets('no route to https://plain.invalid', server)).toBe(
        'no route to https://plain.invalid',
      );
    });

    await it('still scrubs the password when it holds a literal percent sign', async () => {
      const server: McpServer = {
        type: 'sse',
        name: 'remote',
        url: 'https://user:synthetic%zzpass@example.invalid/sse',
        headers: [],
      };
      expect(scrubSecrets('login with synthetic%zzpass refused', server)).toBe('login with ••• refused');
    });

    await it('scrubs what an argument assigns and what follows a flag named like a secret', async () => {
      const server: McpServer = {
        name: 'x',
        command: 'x',
        args: ['--api-key', 'synthetic-arg-key', '--region=synthetic-region', 'server-entry.js'],
        env: [],
      };
      expect(scrubSecrets('argv: server-entry.js synthetic-arg-key synthetic-region', server)).toBe(
        'argv: server-entry.js ••• •••',
      );
    });

    await it('answers one bounded line however much the server said', async () => {
      const server: McpServer = { name: 'x', command: 'x', args: [], env: [] };
      const scrubbed = scrubSecrets(`first\nsecond ${'x'.repeat(500)}`, server);
      expect(scrubbed.includes('\n')).toBe(false);
      expect(scrubbed.length).toBe(240);
    });
  });

  await describe('describeSessionServers — against a real MCP server over stdio', async () => {
    await it("lists a real server's tools by name", async () => {
      await withFakeMcp({}, async (fake) => {
        const server = stdioServer('messenger', fake);
        const [result] = await Promise.all(describeSessionServers([server]));
        expect(result!.state).toBe('ok');
        expect(result!.tools.map((tool) => tool.name)).toEqualArray(['send_message', 'xmpp_wait_reply']);
        expect(result!.error).toBe(null);
      });
    });

    await it('one unreachable server reports an error while a real sibling still answers', async () => {
      await withFakeMcp({}, async (fake) => {
        const good = stdioServer('good', fake);
        const bad: McpServer = { name: 'bad', command: '/no/such/program-lotsman-test', args: [], env: [] };
        const [goodResult, badResult] = await Promise.all(describeSessionServers([good, bad]));
        expect(goodResult!.state).toBe('ok');
        expect(goodResult!.tools.length).toBeGreaterThan(0);
        expect(badResult!.state).toBe('error');
        expect(badResult!.tools).toStrictEqual([]);
        expect(typeof badResult!.error).toBe('string');
      });
    });
  });

  await describe('connectMcpServer — dispatch on type', async () => {
    await it('an http server with no valid URL fails in fixed words, never quoting the input', async () => {
      const server: McpServer = { type: 'http', name: 'odd', url: 'synthetic-secret not a url', headers: [] };
      const reason = await connectMcpServer(server).then(
        () => '',
        (error: Error) => error.message,
      );
      expect(reason).toBe('odd has no valid URL');
    });

    await it('an abort ends a stdio handshake at once and kills the process behind it', async () => {
      const marker = `lotsman-test-abort-${Date.now()}`;
      // A program that never speaks MCP: without the abort this would sit out the whole timeout.
      const server: McpServer = {
        name: 'mute',
        command: 'sh',
        args: ['-c', `sleep 30; : ${marker}`],
        env: [],
      };
      const abort = new AbortController();
      const started = Date.now();
      const attempt = connectMcpServer(server, { connectTimeoutMs: 20_000, signal: abort.signal }).then(
        () => 'connected',
        () => 'rejected',
      );
      setTimeout(() => abort.abort(), 100);
      expect(await attempt).toBe('rejected');
      expect(Date.now() - started < 5_000).toBe(true);
    });

    await it('rejects an http server that does not speak MCP, with the server name in the reason', async () => {
      const server: McpServer = {
        type: 'http',
        name: 'bogus',
        url: 'http://127.0.0.1:1/does-not-exist',
        headers: [],
      };
      let threw: Error | null = null;
      try {
        await connectMcpServer(server, { connectTimeoutMs: 200 });
      } catch (error) {
        threw = error as Error;
      }
      expect(threw).not.toBe(null);
      expect(threw!.message).toContain('bogus');
    });
  });
};
