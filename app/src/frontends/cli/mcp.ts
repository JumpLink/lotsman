/**
 * `lotsman mcp` — Lotsman's tools as a stdio MCP server (ADR 0011). The agent starts it as a child
 * process from the `mcpServers` of a session; nobody types this by hand.
 *
 * **stdout is the protocol and nothing else**: one JSON message per line. Notes go to stderr. The server
 * ends when the agent closes stdin.
 */

import { createInterface } from 'node:readline';

import { _ } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import { createToolServer, inSessionTmp, type LotsmanPaths, type ToolDefinition } from '@lotsman/core';

import type { ListenPaths } from '../../core/paths.ts';
import { controlInbox } from '../../core/control-inbox.ts';
import { freshQuota } from '../../core/quota.ts';
import { probeOpenCodeLimits } from '../../core/quota-probe.ts';
import { runInbox } from '../../core/run-inbox.ts';
import { migrateConfig } from './listen-deps.ts';
import {
  lotsmanInstructions,
  lotsmanTools,
  MAIN_TOKEN_ENV,
  readOnlyTools,
  SESSION_TOKEN_ENV,
  TOOLS_SCOPE_ENV,
} from './tools.ts';

export const MCP_SERVER_NAME = 'lotsman';
/** The version of the tool surface, not of the app: bump it when a tool's name or arguments change. */
const MCP_SERVER_VERSION = '4';

const command = (paths: LotsmanPaths, listen: ListenPaths): CommandModule => ({
  command: 'mcp',
  describe: _("serve Lotsman's tools to an agent over MCP (stdio)"),
  builder: (yargs) => yargs.strict(),
  handler: async () => {
    migrateConfig(listen);
    const token = process.env[SESSION_TOKEN_ENV]?.trim() || process.env[MAIN_TOKEN_ENV]?.trim() || null;
    const scope = process.env[TOOLS_SCOPE_ENV]?.trim();
    const askOnly = scope === 'ask';
    const instructions =
      scope === 'read' ? null : lotsmanInstructions(token, askOnly, inSessionTmp(process.env));
    const allowed = (tools: readonly ToolDefinition[]) => (scope === 'read' ? readOnlyTools(tools) : tools);
    const server = createToolServer({
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      ...(instructions ? { instructions } : {}),
      // A session's server is started with its own token (ADR 0023; ADR 0021 point 5 had only the main
      // session's). One started without a token lists no session tools.
      tools: allowed(
        lotsmanTools(
          listen,
          runInbox(listen.stateDir),
          controlInbox(listen.stateDir),
          {},
          token,
          undefined,
          askOnly,
          () => freshQuota(listen.stateDir, () => probeOpenCodeLimits(paths)),
        ),
      ),
    });
    const lines = createInterface({ input: process.stdin });
    const pending = new Set<Promise<void>>();
    lines.on('line', (line) => {
      const task = server
        .handleLine(line, (note) => process.stdout.write(`${note}\n`))
        .then((reply) => {
          if (reply !== null) process.stdout.write(`${reply}\n`);
        });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    });
    await new Promise<void>((resolve) => lines.on('close', resolve));
    await Promise.all(pending);
  },
});

export const mcpCommand = command;
