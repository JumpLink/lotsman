/**
 * The Pi launcher.
 *
 * Lotsman starts the person's own `pi-acp` (npm `pi-acp`, MIT), an adapter that spawns the person's own
 * `pi --mode rpc` (npm `@earendil-works/pi-coding-agent`) from PATH, one `pi` process per ACP session.
 * Both are installed by the person and never bundled ([docs/pi.md](../../../../docs/pi.md)).
 *
 * There is no login command here on purpose. Signing in to a model provider is Pi's own flow, in `pi`,
 * in a terminal; lotsman never opens, proxies or stores it. `piSignInHint` is the sentence that replaces
 * a login. `pi-acp` advertises a terminal login method, but its `authenticate` answers at once without
 * checking anything, so lotsman must not treat that call as a login that took.
 */

import { _ } from '../i18n.ts';
import type { McpServer } from '@lotsman/acp';
import { serversFor } from './flatpak-self.ts';
import type { AgentCommand } from './stdio.ts';

export const PI_COMMAND: AgentCommand = {
  id: 'pi',
  title: 'Pi (pi-acp)',
  program: 'pi-acp',
  args: [],
};

/** The variable the Pi extension in `packages/pi-extension` reads (ADR 0026). */
export const MCP_SERVERS_ENV = 'LOTSMAN_MCP_SERVERS';

/** One server as Pi's `registerMcpServer` takes it: the shape of an `mcpServers` entry in Pi's `mcp.json`. */
export interface PiMcpServer {
  readonly name: string;
  readonly config: Readonly<Record<string, unknown>>;
}

/**
 * ACP's server list in Pi's shape. Pi has no SSE transport, so an SSE server is left out rather than
 * sent as something else. Pi expands `${NAME}` and a leading `!` in env and header values; lotsman's
 * own values are tokens and paths, so nothing here is a template.
 */
export function piMcpServers(servers: readonly McpServer[]): PiMcpServer[] {
  const pairs = (list: readonly { name: string; value: string }[]): Record<string, string> =>
    Object.fromEntries(list.map((entry) => [entry.name, entry.value]));
  const out: PiMcpServer[] = [];
  for (const server of servers) {
    if (server.type === 'sse') continue;
    if (server.type === 'http') {
      out.push({ name: server.name, config: { url: server.url, headers: pairs(server.headers) } });
      continue;
    }
    out.push({
      name: server.name,
      config: { command: server.command, args: [...server.args], env: pairs(server.env) },
    });
  }
  return out;
}

/**
 * Whether the launcher gets its servers in its environment, so that a changed list needs a new process. By
 * id, not a launcher flag: the launcher table stays programs, not capabilities. pi-acp drops `mcpServers`
 * (its README says so), the other launchers take them.
 */
export function takesMcpFromEnv(command: AgentCommand): boolean {
  return command.id === PI_COMMAND.id;
}

/** `command` with the servers in its environment, when it is a launcher that needs them that way. */
export function withMcpEnv(command: AgentCommand, servers: readonly McpServer[]): AgentCommand {
  if (!takesMcpFromEnv(command) || servers.length === 0) return command;
  return {
    ...command,
    env: { ...command.env, [MCP_SERVERS_ENV]: JSON.stringify(piMcpServers(serversFor(command, servers))) },
  };
}

/** Where to get Pi and its adapter. Shown when `pi-acp` is not on PATH; `pi-acp` needs `pi` on PATH too. */
export const PI_INSTALL_COMMAND = 'npm install --global @earendil-works/pi-coding-agent pi-acp';

/** What `lotsman auth` and the login dialog say instead of running a Pi login. Built per call, so it translates. */
export function piSignInHint(): string {
  return _(
    'Pi signs in through its own login: run `pi auth login <id>` in a terminal, with the id of your provider, or set ' +
      'the API key of your provider in its environment. Only Pi sees and stores it.',
  );
}
