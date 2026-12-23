import { describe, expect, it } from '@gjsify/unit';

import {
  mcpTitle,
  NO_MCP_TOGGLES,
  activeMcpServers,
  mcpTogglesView,
  resumePending,
  toggleMcpServer,
  type McpServer,
} from '@lotsman/core';

const SERVERS: McpServer[] = [
  { name: 'steuer', command: '/app/bin/steuer', args: ['mcp'], env: [] },
  { type: 'http', name: 'remote', url: 'https://example.invalid/mcp', headers: [] },
];

const names = (on: ReadonlySet<string> | null) => (on === null ? null : [...on]);

export default async () => {
  await describe('mcp-toggles — which servers a conversation runs with', async () => {
    await it('has the ones switched on; without a word all of them; an unknown name does nothing', async () => {
      expect(activeMcpServers(SERVERS, null)).toStrictEqual(SERVERS);
      expect(activeMcpServers(SERVERS, new Set()).length).toBe(0);
      expect(activeMcpServers(SERVERS, new Set(['steuer', 'gone'])).map((s) => s.name)).toEqualArray([
        'steuer',
      ]);
    });

    await it('toggles by name, keeps a name without a server, and ignores a click on one that is none', async () => {
      expect(names(toggleMcpServer(SERVERS, null, 'steuer', false))).toStrictEqual(['remote']);
      expect(names(toggleMcpServer(SERVERS, new Set(['gone']), 'steuer', true))).toStrictEqual([
        'gone',
        'steuer',
      ]);
      expect(names(toggleMcpServer(SERVERS, new Set(['remote']), 'ghost', true))).toStrictEqual(['remote']);
      expect(toggleMcpServer(SERVERS, null, 'ghost', false)).toBe(null);
    });

    await it('does not mutate the set it was given', async () => {
      const on = new Set(['steuer']);
      toggleMcpServer(SERVERS, on, 'steuer', false);
      expect(on.size).toBe(1);
    });
  });

  await describe('mcp-toggles — when a resume is pending', async () => {
    await it('is never pending while the agent holds no list', async () => {
      expect(resumePending(null, [])).toBe(false);
    });

    await it('is pending exactly when the held names differ from the active ones', async () => {
      expect(resumePending(['steuer', 'remote'], ['steuer', 'remote'])).toBe(false);
      expect(resumePending(['remote', 'steuer'], ['steuer', 'remote'])).toBe(false);
      expect(resumePending(['steuer', 'remote'], ['steuer'])).toBe(true);
      expect(resumePending(['steuer'], ['steuer', 'remote'])).toBe(true);
      expect(resumePending(['steuer', 'other'], ['steuer', 'remote'])).toBe(true);
    });
  });

  await describe('mcp-toggles — the view', async () => {
    await it('has one more switch over the agent’s own servers, under a name a person can read', async () => {
      const own = { mark: '@claude', agent: 'Claude Code', names: ['files', 'mail'] };
      const base = { servers: SERVERS, agentHolds: false, resume: null };
      const view = mcpTogglesView({ ...base, own, on: new Set(['steuer']) });
      const last = view.toggles[view.toggles.length - 1]!;
      expect(last.name).toBe('@claude');
      expect(last.title).toBe('Own servers of Claude Code');
      expect(last.detail).toBe('files, mail');
      expect(last.on).toBe(false);
      expect(mcpTogglesView({ ...base, servers: [], own, on: null }).toggles.map((t) => t.on)).toStrictEqual([
        true,
      ]);
      expect(names(toggleMcpServer(SERVERS, new Set(['steuer']), '@claude', true, '@claude'))).toStrictEqual([
        'steuer',
        '@claude',
      ]);
      expect(names(toggleMcpServer(SERVERS, null, 'steuer', false, '@claude'))).toStrictEqual([
        'remote',
        '@claude',
      ]);
      expect(mcpTitle('mail')).toBe('mail');
    });

    await it('is hidden with no servers', async () => {
      const view = mcpTogglesView({ servers: [], on: null, agentHolds: false, resume: null });
      expect(view).toStrictEqual(NO_MCP_TOGGLES);
    });

    await it('lists one toggle per server name, all on by default, named for a screen reader', async () => {
      const view = mcpTogglesView({ servers: SERVERS, on: null, agentHolds: false, resume: null });
      expect(view.visible).toBe(true);
      expect(view.selectable).toBe(true);
      expect(view.toggles.map((t) => t.name)).toEqualArray(['steuer', 'remote']);
      expect(view.toggles.every((t) => t.on)).toBe(true);
      expect(view.toggles[0]?.label).toBe('MCP server steuer');
    });

    await it('shows what is off, and stays usable in a running chat (ADR 0052)', async () => {
      const view = mcpTogglesView({
        servers: SERVERS,
        on: new Set(['steuer']),
        agentHolds: true,
        resume: true,
      });
      expect(view.selectable).toBe(true);
      expect(view.toggles.map((t) => t.on)).toStrictEqual([true, false]);
      expect(view.toggles[1]?.tooltip).toBe('MCP server remote. A change applies from the next message.');
    });

    await it('is usable where a new process can load the session, and says when a change waits', async () => {
      const input = { servers: SERVERS, on: null, agentHolds: true, resume: false, respawn: true };
      expect(mcpTogglesView(input).selectable).toBe(true);
      expect(mcpTogglesView({ ...input, waiting: true }).toggles[0]?.tooltip).toBe(
        'Work runs in the background. The change applies once it has ended.',
      );
    });

    await it('collapses duplicate names into one toggle', async () => {
      const view = mcpTogglesView({
        servers: [...SERVERS, SERVERS[0]!],
        on: null,
        agentHolds: false,
        resume: null,
      });
      expect(view.toggles.length).toBe(2);
    });

    await it('disables the toggles only when the agent holds the session and offers no resume', async () => {
      const input = { servers: SERVERS, on: new Set(['steuer']) };
      expect(mcpTogglesView({ ...input, agentHolds: true, resume: false }).selectable).toBe(false);
      expect(mcpTogglesView({ ...input, agentHolds: true, resume: true }).selectable).toBe(true);
      expect(mcpTogglesView({ ...input, agentHolds: false, resume: false }).selectable).toBe(true);
      const blocked = mcpTogglesView({ ...input, agentHolds: true, resume: false });
      expect(blocked.toggles[1]?.on).toBe(false);
      expect(blocked.toggles[0]?.tooltip).toBe(
        'This agent cannot change MCP servers in a running conversation.',
      );
    });
  });
};
