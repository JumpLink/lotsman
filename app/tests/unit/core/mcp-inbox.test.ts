/** `lotsman_mcp_add`'s inbox: a proposal is filed as a server `settings.json` accepts, taken once, never with a key. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { mcpInbox } from '../../../src/core/mcp-inbox.ts';

export default async () => {
  await describe('MCP request inbox', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lotsman-mcp-inbox-'));
    try {
      await it('files a remote server, hands it out once, oldest first', async () => {
        const inbox = mcpInbox(dir);
        inbox.submit({ name: 'a', url: 'https://a.example.test/mcp', secretHeaders: ['xi-api-key'] });
        inbox.submit({ name: 'b', command: 'b-mcp', args: [] });
        expect(inbox.take().map((request) => request.server.name)).toStrictEqual(['a', 'b']);
        expect(inbox.take()).toStrictEqual([]);
      });

      await it('refuses a key in the proposal and keeps its value out of the message', async () => {
        const inbox = mcpInbox(dir);
        let message = '';
        try {
          inbox.submit({ name: 'x', url: 'https://x.example.test', apiKey: 'SECRET-VALUE-123' });
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message === '').toBe(false);
        expect(message.includes('SECRET-VALUE-123')).toBe(false);
        expect(inbox.take()).toStrictEqual([]);
      });

      await it('refuses the reserved name and a bare name', async () => {
        const inbox = mcpInbox(dir);
        expect(() => inbox.submit({ name: 'lotsman', command: 'x', args: [] })).toThrow();
        expect(() => inbox.submit({ name: 'nothing' })).toThrow();
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
};
