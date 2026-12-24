/**
 * The desk's port out of the window (`desk-host.ts`): a chat of the window wins, a session only the host
 * holds is still seen and cancelled, and nothing else changes. Synthetic sessions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { newSession } from '@lotsman/session';

import { deskHost, type DeskWindow } from '../../../src/core/desk-host.ts';
import { sourceOf } from '../../support/session-source.ts';

function window(chats: Record<string, { running: boolean }>, cancelled: string[]): DeskWindow {
  return {
    ...sourceOf(() => []),
    record: () => undefined,
    chat: (id) => (chats[id] ? { status: chats[id].running ? 'running' : 'idle' } : null),
    cancelChat: (id) => {
      if (!chats[id]) return null;
      if (!chats[id].running) return false;
      cancelled.push(`chat:${id}`);
      return true;
    },
    agents: () => [],
    defaultCwd: () => '/tmp',
    mcpServers: () => [
      { name: 'notes', on: true },
      { name: 'mail', on: false },
    ],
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

    await it('takes the agent’s own mode from the account that starts, not from another one (ADR 0056)', async () => {
      const mode = {
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'loose',
        options: [{ value: 'loose', name: 'Loose' }],
      } as unknown as SessionConfigOption;
      const host = deskHost({
        ...window({}, []),
        offered: (_id, account) => (account === undefined ? [mode] : null),
      });
      const spec = { agent: { id: 'claude' }, mode: 'manual', cwd: '/synthetic' } as const;
      expect(host.agentMode(spec)).toBe('loose');
      expect(host.agentMode({ ...spec, agent: { id: 'claude', account: 'work' } })).toBe(null);
    });

    await it('knows a session’s servers from its chat, else its record; an old record had all (ADR 0052)', async () => {
      const at = '2026-12-01T10:00:00.000Z';
      const record = (id: string, mcp?: string[]) =>
        newSession({ id, agent: 'alpha', cwd: '/synthetic', at, ...(mcp ? { mcp } : {}) });
      const host = deskHost({
        ...window({}, []),
        ...sourceOf(() => [record('ses_new', ['notes']), record('ses_none', []), record('ses_old')]),
        mcpOfChat: (id) => (id === 'ses_shown' ? ['mail'] : null),
      });
      expect(host.mcpOf?.('ses_shown')).toStrictEqual(['mail']);
      expect(host.mcpOf?.('ses_new')).toStrictEqual(['notes']);
      expect(host.mcpOf?.('ses_none')).toStrictEqual([]);
      expect(host.mcpOf?.('ses_old')).toStrictEqual(['notes', 'mail']);
      expect(host.mcpOf?.('ses_unknown')).toBe(null);
      expect(host.mcpOf?.(null)).toBe(null);
    });
  });
};
