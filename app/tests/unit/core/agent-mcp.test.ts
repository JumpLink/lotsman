/** What an agent's own config shows: names and places, never a header or an argument. */

import { describe, expect, it } from '@gjsify/unit';

import { claudeMcp, opencodeMcp, parseJsonc } from '../../../src/core/agent-mcp.ts';

export default async () => {
  await describe('agent-owned MCP servers', async () => {
    await it('reads JSONC with comments and trailing commas, keeping // inside strings', async () => {
      const value = parseJsonc('{\n // c\n "a": "http://x", /* b */ "b": [1,],\n}');
      expect(value).toStrictEqual({ a: 'http://x', b: [1] });
    });

    await it('lists opencode servers by host or program, without headers', async () => {
      const entries = opencodeMcp({
        mcp: {
          docs: { type: 'remote', url: 'https://mcp.example.test/v1', headers: { Authorization: 'SECRET' } },
          tool: { type: 'local', command: ['/usr/bin/tool', '--token', 'SECRET'], enabled: false },
        },
      });
      expect(entries).toStrictEqual([
        { agent: 'opencode', name: 'docs', where: 'mcp.example.test', enabled: true },
        { agent: 'opencode', name: 'tool', where: 'tool', enabled: false },
      ]);
      expect(JSON.stringify(entries).includes('SECRET')).toBe(false);
    });

    await it('lists Claude Code user servers', async () => {
      expect(
        claudeMcp({ mcpServers: { a: { command: 'npx', args: ['x'] }, b: { url: 'https://h.test/m' } } }),
      ).toStrictEqual([
        { agent: 'claude', name: 'a', where: 'npx', enabled: true },
        { agent: 'claude', name: 'b', where: 'h.test', enabled: true },
      ]);
    });
  });
};
