/**
 * The MCP servers of a session `lotsman listen` goes on with alone (ADR 0045): what a window would hand its
 * agent, minus what needs the keyring or a sign-in. Without them a parent could not reach its sub-sessions.
 *
 * No `gi://`.
 */

import { readFileSync } from 'node:fs';

import type { McpServer } from '@lotsman/acp/types';

import { mergeGlobalMcp, readSystemMcp, resolveGlobalMcp } from './global-mcp.ts';
import { mintMainToken, withSessionToken } from './main-session.ts';
import { mcpServersFor } from './own-mcp.ts';
import { readSettings } from './settings.ts';

export async function serversWithoutWindow(settingsFile: string): Promise<McpServer[]> {
  const system = readSystemMcp((path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  });
  const merged = mergeGlobalMcp(system.servers, readSettings(settingsFile).settings.mcpServers ?? []);
  const { servers } = await resolveGlobalMcp(
    merged.map(({ server }) => server),
    async () => null,
  );
  return mcpServersFor(settingsFile, servers);
}

/**
 * `servers` for one session, with a token of its own. Nobody here holds it: a window asks the host which
 * session filed a request (`vouchFor`), as for any agent that outlived its window.
 */
export function withOwnToken(servers: readonly McpServer[], settingsFile: string): McpServer[] {
  const askOnly = (readSettings(settingsFile).settings.sessionTools ?? 'all') !== 'all';
  return withSessionToken(servers, mintMainToken(), askOnly);
}
