/**
 * Lotsman's bridge for Pi (ADR 0026).
 *
 * `pi-acp` accepts the `mcpServers` of `session/new` and drops them, so a Pi chat in lotsman would have
 * none of the servers lotsman gives it — its own `lotsman mcp` included. Lotsman therefore puts the
 * same list, already in Pi's shape, into `LOTSMAN_MCP_SERVERS` of the `pi-acp` process; Pi inherits
 * it, and this extension registers each entry for the session. Without the variable (Pi in a
 * terminal) it does nothing.
 *
 * The variable is removed from the environment once read: it carries the chat's session token, and
 * the commands Pi runs for the model have no business inheriting it.
 */

interface PiMcpApi {
  registerMcpServer(name: string, config: Record<string, unknown>): void;
}

const VARIABLE = 'LOTSMAN_MCP_SERVERS';

export default function lotsman(pi: PiMcpApi): void {
  const raw = process.env[VARIABLE];
  if (raw === undefined) return;
  delete process.env[VARIABLE];
  let servers: unknown;
  try {
    servers = JSON.parse(raw);
  } catch {
    console.error(`lotsman: ${VARIABLE} is not JSON; no lotsman MCP servers registered`);
    return;
  }
  if (!Array.isArray(servers)) return;
  for (const server of servers) {
    if (typeof server?.name !== 'string' || typeof server.config !== 'object' || server.config === null)
      continue;
    try {
      // Lotsman's own server: a few known tools, declared directly so a host without codemode can call them.
      const config = server.name === 'lotsman' ? { exposure: 'direct', ...server.config } : server.config;
      pi.registerMcpServer(server.name, config);
    } catch (error) {
      console.error(`lotsman: MCP server ${server.name} not registered: ${String(error)}`);
    }
  }
}
