/**
 * "What does this session actually have" — every configured MCP server, reached once to read its
 * tools.
 *
 * One promise per server, and none of them ever rejects: a server that cannot be reached is a row
 * with an error, not a crash for its neighbours, and the caller does not have to remember
 * `Promise.allSettled` to get that. Each promise also settles on its own schedule, so a host can
 * render a server's row the moment its answer is in rather than waiting for the slowest one.
 */

import type { McpServer } from '@lotsman/acp';

import { connectMcpServer } from './connect-server.ts';
import type { McpToolInfo, McpTools } from '../messenger/mcp-client.ts';

export interface McpServerTools {
  readonly server: string;
  readonly state: 'ok' | 'error';
  readonly tools: readonly McpToolInfo[];
  /** Why the server could not be reached; `null` for `state: 'ok'`. */
  readonly error: string | null;
}

/**
 * One server's tools, or why there are none. Connects, reads `tools/list`, and always closes the
 * connection again — a view that only opens this once (on demand, not at session start) must not
 * leave a server process or a remote session running after it has its answer.
 */
async function describeOneServer(
  server: McpServer,
  connect: (server: McpServer) => Promise<McpTools>,
): Promise<McpServerTools> {
  try {
    const client = await connect(server);
    try {
      const tools = await client.describeTools();
      return { server: server.name, state: 'ok', tools, error: null };
    } finally {
      await client.close();
    }
  } catch (error) {
    return {
      server: server.name,
      state: 'error',
      tools: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * One promise per server in `servers`, same order, each resolving to that server's tools or its
 * error — never a rejection. `connect` is a seam for a test; a real caller never passes it.
 */
export function describeSessionServers(
  servers: readonly McpServer[],
  connect: (server: McpServer) => Promise<McpTools> = connectMcpServer,
): readonly Promise<McpServerTools>[] {
  return servers.map((server) => describeOneServer(server, connect));
}
