import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { proofOf } from '../../../src/core/control-inbox.ts';
import { serversWithoutWindow, withOwnToken } from '../../../src/core/listen-mcp.ts';
import { vouchFor } from '../../../src/core/main-session.ts';
import { OWN_MCP_NAME } from '../../../src/core/own-mcp.ts';

async function withSettings(settings: object, run: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'listen-mcp-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify({ version: 1, ...settings }));
  try {
    await run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const own = { name: OWN_MCP_NAME, command: 'lotsman', args: ['mcp'], env: [] };
const tokenIn = (servers: ReturnType<typeof withOwnToken>): string => {
  const server = servers.find(({ name }) => name === OWN_MCP_NAME);
  const env = (server as unknown as typeof own | undefined)?.env ?? [];
  return (
    (env as { name: string; value: string }[]).find(({ name }) => name === 'LOTSMAN_SESSION_TOKEN')?.value ??
    ''
  );
};

export default async () => {
  await describe('listen-mcp: the servers of a session listen goes on with alone', async () => {
    await it('has the person’s own servers, without one that needs the keyring', async () => {
      const mcpServers = [
        { name: 'notes', command: 'notes-mcp', args: [] },
        { name: 'open', url: 'https://open.example.org' },
        { name: 'signed-in', url: 'https://mcp.example.org', auth: 'oauth' },
        { name: 'with-key', url: 'https://key.example.org', secretHeaders: ['Authorization'] },
        { name: 'unused', command: 'unused-mcp', args: [], enabled: false },
      ];
      await withSettings({ mcpServers }, async (file) => {
        const names = serversWithoutWindow(file).map(({ name }) => name);
        const mine = mcpServers.map(({ name }) => name).filter((name) => names.includes(name));
        expect(mine).toStrictEqual(['notes', 'open']);
      });
    });

    await it('each gets a token of its own, which its host vouches for as far as the setting goes', async () => {
      await withSettings({}, async (file) => {
        const first = withOwnToken([own], file);
        const token = tokenIn(first);
        expect(token === tokenIn(withOwnToken([own], file))).toBe(false);
        expect(vouchFor(first, { id: 'r1', proof: proofOf(token, 'r1') })).toBe('session');
      });
      await withSettings({ sessionTools: 'off' }, async (file) => {
        const servers = withOwnToken([own], file);
        expect(vouchFor(servers, { id: 'r1', proof: proofOf(tokenIn(servers), 'r1') })).toBe('ask');
      });
    });
  });
};
