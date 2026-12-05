/**
 * `@lotsman/core`'s `mcp/session-info.ts` — what a conversation's MCP servers actually offer, read
 * from each server itself. One promise per server, and none of them ever rejects.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  connectMcpServer,
  describeSessionServers,
  type McpServer,
  type McpTools,
} from '@lotsman/core';

import { withFakeMcp, type FakeMcp } from '../../support/fake-mcp.ts';

function fakeTools(tools: readonly { name: string; inputs: readonly string[] }[]): { tools: McpTools; closed: boolean[] } {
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
      const results = await Promise.all(describeSessionServers([a, b], connect));
      expect(results.map((r) => r.server)).toEqualArray(['a', 'b']);
      expect(results[0]).toStrictEqual({
        server: 'a',
        state: 'ok',
        tools: [{ name: 'ping', inputs: [] }],
        error: null,
      });
      expect(results[1]!.state).toBe('error');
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
      const [slowResult, failResult] = await Promise.all(describeSessionServers([slow, fails], connect));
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
      const [result] = await Promise.all(describeSessionServers([server], async () => tools));
      expect(result!.state).toBe('error');
      expect(result!.error).toBe('listing failed');
      expect(closed).toStrictEqual([true]);
    });

    await it('an error that is not an Error still becomes a string', async () => {
      const server: McpServer = { name: 'x', command: 'x', args: [], env: [] };
      const [result] = await Promise.all(
        describeSessionServers([server], async () => {
          throw 'boom';
        }),
      );
      expect(result!.state).toBe('error');
      expect(result!.error).toBe('boom');
    });

    await it('an empty server list answers with no promises at all', async () => {
      expect(describeSessionServers([], async () => fakeTools([]).tools)).toStrictEqual([]);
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
