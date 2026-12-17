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
  on?(event: 'before_agent_start', handler: (event: { systemPrompt: string }) => unknown): void;
}

/**
 * The same rule as `SUBAGENT_RULE` in `app/src/frontends/cli/tools.ts` (a test holds both to it). A
 * copy, because Pi loads this file on its own. Pi shows MCP tools behind a search, so the model never
 * read the start tool's description and reached for `claude -p` in the shell instead.
 */
const SUBAGENT_RULE =
  'Your subagents are Lotsman sessions. A subagent, helper agent, parallel agents, delegating or ' +
  'handing off work all mean the MCP tool lotsman_session_start (agent claude, opencode or pi, as ' +
  'lotsman_sessions_list shows; several calls run in parallel). Never start an agent CLI from the ' +
  'shell (claude -p, opencode run, pi -p, codex exec, with or without nohup, setsid or &): such an ' +
  'agent is invisible to the person, cannot be stopped, keeps no transcript, and a background job ' +
  'can end your own process.';

/** Whether lotsman's own server holds the session tools: a token, and not the ask-only scope. */
function holdsSessionTools(config: Record<string, unknown>): boolean {
  const env = (config['env'] ?? {}) as Record<string, unknown>;
  const token = env['LOTSMAN_SESSION_TOKEN'] ?? env['LOTSMAN_MAIN_TOKEN'];
  return typeof token === 'string' && token !== '' && env['LOTSMAN_TOOLS_SCOPE'] !== 'ask';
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
  let sessionTools = false;
  for (const server of servers) {
    if (typeof server?.name !== 'string' || typeof server.config !== 'object' || server.config === null)
      continue;
    try {
      // Lotsman's own server: a few known tools, declared directly so a host without codemode can call them.
      const config = server.name === 'lotsman' ? { exposure: 'direct', ...server.config } : server.config;
      if (server.name === 'lotsman' && holdsSessionTools(server.config)) sessionTools = true;
      pi.registerMcpServer(server.name, config);
    } catch (error) {
      console.error(`lotsman: MCP server ${server.name} not registered: ${String(error)}`);
    }
  }
  if (sessionTools)
    pi.on?.('before_agent_start', (event) => ({ systemPrompt: `${event.systemPrompt}\n\n${SUBAGENT_RULE}` }));
}
