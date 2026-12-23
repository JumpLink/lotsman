/**
 * The window's half of `lotsman_mcp_add` (ADR 0027 point 5): what is asked about a proposed MCP server
 * and what is written after a yes. Writing goes through the same `load`/`save` as Preferences, so a
 * proposal and a hand-made entry end up identical, and a name already taken is refused.
 */

import type { ConfirmationAction } from '@lotsman/core';

import { isHttp, isOverride, type GlobalMcpEntry, type GlobalMcpServer } from '../../core/global-mcp.ts';
import { mcpInbox, type McpRequest } from '../../core/mcp-inbox.ts';
import { _, fmt } from '../../i18n.ts';
import type { ListenPaths } from '../../core/paths.ts';
import type { RequestHost } from './run-requests.ts';

export interface McpRequestStore {
  load(): readonly GlobalMcpEntry[];
  loadSystem(): readonly GlobalMcpServer[];
  save(servers: readonly GlobalMcpEntry[]): void;
}

export function mcpRequestHost(listen: ListenPaths, store: McpRequestStore): RequestHost<McpRequest> {
  const inbox = mcpInbox(listen.stateDir);
  const taken = (name: string) =>
    store.loadSystem().some((server) => server.name === name) ||
    store.load().some((entry) => entry.name === name && !isOverride(entry));
  return {
    take: () => inbox.take(),
    action: ({ server }) => {
      if (taken(server.name))
        throw new Error(
          fmt(_('An agent proposed the MCP server "{name}", but that name is taken.'), { name: server.name }),
        );
      const keys = isHttp(server) ? (server.secretHeaders ?? []) : [];
      const action: ConfirmationAction = {
        kind: 'add-mcp-server',
        summary: fmt(_('Add the MCP server "{name}", for chats you switch it on in'), { name: server.name }),
        details: [
          { label: _('Name'), value: server.name },
          isHttp(server)
            ? { label: _('Address'), value: server.url }
            : { label: _('Command'), value: [server.command, ...server.args].join(' ') },
          ...(isHttp(server) && server.auth === 'oauth'
            ? [{ label: _('Sign-in'), value: _('in the browser — you sign in under Preferences') }]
            : []),
          ...(keys.length > 0
            ? [
                {
                  label: _('Key header'),
                  value: `${keys.join(', ')} — ${_('you enter the key in Preferences')}`,
                },
              ]
            : []),
        ],
      };
      return action;
    },
    run: async ({ server }) => {
      if (taken(server.name)) throw new Error(fmt(_('The name "{name}" is taken.'), { name: server.name }));
      // Offered, and off until somebody switches it on: an agent's proposal starts nowhere by itself (ADR 0052).
      store.save([...store.load(), { ...server, defaultOn: false }]);
      if (isHttp(server) && server.auth === 'oauth')
        return fmt(_('Added "{name}". Sign in under Preferences → MCP servers; until then it is left out.'), {
          name: server.name,
        });
      return isHttp(server) && (server.secretHeaders?.length ?? 0) > 0
        ? fmt(
            _('Added "{name}". Enter its key under Preferences → MCP servers; until then it is left out.'),
            { name: server.name },
          )
        : fmt(_('Added "{name}".'), { name: server.name });
    },
  };
}
