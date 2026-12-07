/** `@lotsman/widget`'s `session-info-line.ts` — a server's row, decided from what has answered so far. */
import { describe, expect, it } from '@gjsify/unit';

// Past the barrel, which exports the widget and therefore imports `Adw` — this module imports
// nothing at all, which is what keeps these assertions running on Node as well as on GJS.
import type { McpServerTools } from '@lotsman/core';
import { sessionInfoRow, toolDetail } from '@lotsman/widget/session-info-line';

export default async () => {
  await describe('sessionInfoRow', async () => {
    await it('shows a loading row while that server has no answer yet', async () => {
      const row = sessionInfoRow('curlew', null);
      expect(row).toStrictEqual({
        title: 'curlew',
        subtitle: 'Connecting…',
        tone: 'loading',
        tappable: false,
      });
    });

    await it('shows the error, untappable, when the server could not be reached', async () => {
      const result: McpServerTools = {
        server: 'curlew',
        state: 'error',
        tools: [],
        error: 'connection refused',
      };
      const row = sessionInfoRow('curlew', result);
      expect(row).toStrictEqual({
        title: 'curlew',
        subtitle: 'connection refused',
        tone: 'error',
        tappable: false,
      });
    });

    await it('falls back to an empty subtitle when the server failed without a message', async () => {
      const result: McpServerTools = { server: 'curlew', state: 'error', tools: [], error: null };
      expect(sessionInfoRow('curlew', result).subtitle).toBe('');
    });

    await it('says "No tools", untappable, when the server answered with none', async () => {
      const result: McpServerTools = { server: 'curlew', state: 'ok', tools: [], error: null };
      const row = sessionInfoRow('curlew', result);
      expect(row).toStrictEqual({ title: 'curlew', subtitle: 'No tools', tone: 'empty', tappable: false });
    });

    await it('counts the tools, singular and plural, and is tappable once there is at least one', async () => {
      const one: McpServerTools = {
        server: 'curlew',
        state: 'ok',
        tools: [{ name: 'send', inputs: [] }],
        error: null,
      };
      expect(sessionInfoRow('curlew', one)).toStrictEqual({
        title: 'curlew',
        subtitle: '1 tool',
        tone: 'ok',
        tappable: true,
      });
      const two: McpServerTools = {
        server: 'curlew',
        state: 'ok',
        tools: [
          { name: 'send', inputs: [] },
          { name: 'wait', inputs: ['timeout'] },
        ],
        error: null,
      };
      expect(sessionInfoRow('curlew', two).subtitle).toBe('2 tools');
    });
  });

  await describe('toolDetail', async () => {
    await it('names the tool and its inputs', async () => {
      expect(toolDetail({ name: 'send_message', inputs: ['account', 'to', 'text'] })).toBe(
        'send_message (account, to, text)',
      );
    });

    await it('shows empty parens for a tool with no inputs', async () => {
      expect(toolDetail({ name: 'ping', inputs: [] })).toBe('ping ()');
    });
  });
};
