/** What an agent's own config shows: names and places, never a header or an argument. */

import { describe, expect, it } from '@gjsify/unit';

import {
  claudeFolderMcp,
  claudeMcp,
  opencodeMcp,
  parseJsonc,
  serverEntries,
} from '../../../src/core/agent-mcp.ts';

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

    await it('names what belongs to one folder, and no other folder', async () => {
      const config = {
        mcpServers: { a: { command: 'npx' } },
        projects: {
          '/synthetic/one': { mcpServers: { b: { command: '/bin/tool', env: { TOKEN: 'SECRET' } } } },
          '/synthetic/two': { mcpServers: { c: { command: 'x' } } },
        },
      };
      expect(claudeMcp(config, '/synthetic/one')).toStrictEqual([
        { agent: 'claude', name: 'a', where: 'npx', enabled: true },
        { agent: 'claude', name: 'b', where: 'tool', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(claudeMcp(config, '/synthetic/three').length).toBe(1);
      const file = { mcpServers: { d: { url: 'https://h.test/m', headers: { Authorization: 'SECRET' } } } };
      expect(claudeFolderMcp(file, '/synthetic/one')).toStrictEqual([
        { agent: 'claude', name: 'd', where: 'h.test', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(opencodeMcp({ mcp: { e: { type: 'local', command: ['e'] } } }, '/synthetic/one')).toStrictEqual([
        { agent: 'opencode', name: 'e', where: 'e', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(serverEntries('pi', file)).toStrictEqual([
        { agent: 'pi', name: 'd', where: 'h.test', enabled: true },
      ]);
    });
  });
};
