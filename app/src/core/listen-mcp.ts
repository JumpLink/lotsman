/**
 * The MCP servers of a session no window opened: one `lotsman listen` goes on with alone (ADR 0045), and one a
 * paired device opens or starts here. What a window would hand its agent, minus what needs the keyring or a
 * sign-in. Without them a parent could not reach its sub-sessions.
 *
 * No `gi://`.
 */

import { readFileSync } from 'node:fs';

import type { McpServer } from '@lotsman/acp/types';

import { mergeGlobalMcp, plainMcp, readSystemMcp } from './global-mcp.ts';
import { mintMainToken, withSessionToken } from './main-session.ts';
import { mcpServersFor } from './own-mcp.ts';
import { readSettings } from './settings.ts';

export function serversWithoutWindow(settingsFile: string): McpServer[] {
  const system = readSystemMcp((path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  });
  const merged = mergeGlobalMcp(system.servers, readSettings(settingsFile).settings.mcpServers ?? []);
  return mcpServersFor(settingsFile, plainMcp(merged.map(({ server }) => server)));
}

/**
 * `servers` for one session, with a token of its own. Nobody here holds it: a window asks the host which
 * session filed a request (`vouchFor`), as for any agent that outlived its window.
 */
export function withOwnToken(servers: readonly McpServer[], settingsFile: string): McpServer[] {
  const askOnly = (readSettings(settingsFile).settings.sessionTools ?? 'all') !== 'all';
  return withSessionToken(servers, mintMainToken(), askOnly);
}
