/**
 * The desk's port out of the window (`desk-host.ts`): a chat of the window wins, a session only the host
 * holds is still seen and cancelled, and nothing else changes. Synthetic sessions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { deskHost, type DeskWindow } from '../../../src/core/desk-host.ts';

function window(chats: Record<string, { running: boolean }>, cancelled: string[]): DeskWindow {
  return {
    records: () => [],
    chat: (id) => (chats[id] ? { status: chats[id].running ? 'running' : 'idle' } : null),
    cancelChat: (id) => {
      if (!chats[id]) return null;
      if (!chats[id].running) return false;
      cancelled.push(`chat:${id}`);
      return true;
    },
    agents: () => [],
    defaultCwd: () => '/tmp',
    mcpServers: () => ['synthetic'],
    start: async () => null,
    send: () => 'sent',
    end: async () => undefined,
    mainModel: () => null,
    modelOf: () => null,
    offered: () => null,
    rename: () => undefined,
    reset: () => undefined,
  };
}

export default async () => {
  await describe('desk host', async () => {
    await it('a window chat wins; a session only the host holds is seen and cancelled there', async () => {
      const cancelled: string[] = [];
      const host = deskHost(window({ ses_chat: { running: true } }, cancelled), {
        status: (id) => (id === 'ses_host' || id === 'ses_chat' ? 'waiting' : null),
        cancel: (id) => (cancelled.push(`host:${id}`), true),
      });
      expect(host.live('ses_chat')).toStrictEqual({ status: 'running' });
      expect(host.live('ses_host')).toStrictEqual({ status: 'waiting' });
      expect(host.live('ses_none')).toBe(null);
      expect(host.cancel('ses_chat')).toBe(true);
      expect(host.cancel('ses_host')).toBe(true);
      expect(cancelled).toStrictEqual(['chat:ses_chat', 'host:ses_host']);
    });

    await it('without a host side, a session with no chat is not live', async () => {
      const host = deskHost(window({}, []));
      expect(host.live('ses_any')).toBe(null);
      expect(host.cancel('ses_any')).toBe(false);
      const context = host.specContext();
      expect(context.defaultMode).toBe('manual');
      expect(context.exists('/tmp')).toBe(true);
      expect(context.exists('/tmp/lotsman-no-such-dir-synthetic')).toBe(false);
      expect(host.dataTier('ses_any')).toBe('private');
    });
  });
};
