import { describe, expect, it } from '@gjsify/unit';

import { MCP_SERVERS_ENV, PI_COMMAND, piMcpServers, withMcpEnv, type McpServer } from '@lotsman/core';

const SERVERS: McpServer[] = [
  {
    name: 'lotsman',
    command: '/usr/bin/lotsman',
    args: ['mcp'],
    env: [{ name: 'TOKEN_VAR', value: 'synthetic' }],
  },
  {
    type: 'http',
    name: 'remote',
    url: 'https://example.invalid/mcp',
    headers: [{ name: 'X-A', value: 'b' }],
  },
  { type: 'sse', name: 'old', url: 'https://example.invalid/sse', headers: [] },
];

export default async () => {
  await describe('Pi MCP bridge (ADR 0026)', async () => {
    await it('puts stdio and http servers in Pi’s shape and leaves SSE out', async () => {
      expect(piMcpServers(SERVERS)).toStrictEqual([
        {
          name: 'lotsman',
          config: { command: '/usr/bin/lotsman', args: ['mcp'], env: { TOKEN_VAR: 'synthetic' } },
        },
        { name: 'remote', config: { url: 'https://example.invalid/mcp', headers: { 'X-A': 'b' } } },
      ]);
    });

    await it('adds the variable only for a launcher that needs it, and only with servers', async () => {
      const pi = withMcpEnv(PI_COMMAND, SERVERS);
      expect(JSON.parse(pi.env?.[MCP_SERVERS_ENV] ?? '[]').length).toBe(2);
      expect(withMcpEnv(PI_COMMAND, [])).toBe(PI_COMMAND);
      const other = { id: 'opencode', title: 'OpenCode', program: 'opencode', args: ['acp'] };
      expect(withMcpEnv(other, SERVERS)).toBe(other);
    });
  });
};
