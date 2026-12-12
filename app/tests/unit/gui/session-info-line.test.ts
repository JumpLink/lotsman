/** `@lotsman/widget`'s `session-info-line.ts` — a server's row, decided from what has answered so far. */
import { describe, expect, it } from '@gjsify/unit';

// Past the barrel, which exports the widget and therefore imports `Adw` — this module imports
// nothing at all, which is what keeps these assertions running on Node as well as on GJS.
import type { McpServerTools } from '@lotsman/core';
import { sessionInfoRow, toolRow } from '@lotsman/widget/session-info-line';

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

    await it('words a failure by its kind and opens the reason on a tap', async () => {
      const result: McpServerTools = {
        server: 'curlew',
        state: 'error',
        tools: [],
        failure: 'unreachable',
        error: 'connection refused',
      };
      expect(sessionInfoRow('curlew', result)).toStrictEqual({
        title: 'curlew',
        subtitle: 'Could not connect',
        tone: 'error',
        tappable: true,
      });
    });

    await it('says a slow server did not answer in time, with nothing behind the row', async () => {
      const result: McpServerTools = {
        server: 'curlew',
        state: 'error',
        tools: [],
        failure: 'timeout',
        error: null,
      };
      expect(sessionInfoRow('curlew', result)).toStrictEqual({
        title: 'curlew',
        subtitle: 'Did not answer in time',
        tone: 'error',
        tappable: false,
      });
    });

    await it('says "No tools", untappable, when the server answered with none', async () => {
      const result: McpServerTools = { server: 'curlew', state: 'ok', tools: [], failure: null, error: null };
      const row = sessionInfoRow('curlew', result);
      expect(row).toStrictEqual({ title: 'curlew', subtitle: 'No tools', tone: 'empty', tappable: false });
    });

    await it('counts the tools, singular and plural, and is tappable once there is at least one', async () => {
      const one: McpServerTools = {
        server: 'curlew',
        state: 'ok',
        tools: [{ name: 'send', inputs: [] }],
        failure: null,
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
        failure: null,
        error: null,
      };
      expect(sessionInfoRow('curlew', two).subtitle).toBe('2 tools');
    });
  });

  await describe('toolRow', async () => {
    await it('names the tool and lists its inputs under it', async () => {
      expect(toolRow({ name: 'send_message', inputs: ['account', 'to', 'text'] })).toStrictEqual({
        title: 'send_message',
        subtitle: 'account, to, text',
      });
    });

    await it('has no second line for a tool without inputs', async () => {
      expect(toolRow({ name: 'ping', inputs: [] }).subtitle).toBe('');
    });
  });
};
