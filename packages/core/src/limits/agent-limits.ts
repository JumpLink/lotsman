/**
 * How each agent is started with nothing but the host's tools (ADR 0062). Every line here was measured by what
 * the model is offered, what runs when it asks for a tool all the same, and what of the person's settings starts
 * or is read (`scripts/probes/acp-host-limits.mjs`). A switch that is only documented is not in this file.
 *
 * - **Claude Code** takes SDK options with each session call: no built-in tool, no settings file, no server but
 *   the list. The login stays, because it is not in a settings file.
 * - **opencode** gets a home and a config folder of its own, so no plugin, rule or server of the person is found,
 *   and one layer that denies everything but the host's tools. Its data folder stays the person's: the login is
 *   there. **Not through its code mode**: in 2.1.4 that has a `fetch` no rule reaches.
 * - **Pi** has no such option in `pi-acp`, so the adapter is told to start a two-line program that starts Pi
 *   with its own switches and one extension, which registers the host's servers.
 *
 * Nothing of the person's is written, and no credential is read.
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { CLAUDE_COMMAND } from '../agents/claude.ts';
import { OPENCODE_COMMAND } from '../agents/opencode.ts';
import { MCP_SERVERS_ENV, PI_COMMAND, piMcpServers } from '../agents/pi.ts';
import type { AgentCommand } from '../agents/stdio.ts';
import type { StdioMcpServer } from './host-limits.ts';
import { limitsDir, ownFile } from './relay-stub.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** A person may take a day to answer; the agent has to wait for the tool as long. */
const TOOL_WAIT_MS = 24 * 60 * 60 * 1000;

/** The agents that take their servers when they start and not with a session. */
export function serversAtStart(agentId: string): boolean {
  return agentId === OPENCODE_COMMAND.id || agentId === PI_COMMAND.id;
}

/** The SDK options of a held Claude Code session, for `sessionMeta`; none for another agent. */
export function limitOptions(agentId: string, servers: readonly string[]): Readonly<Record<string, unknown>> {
  if (agentId !== CLAUDE_COMMAND.id) return {};
  return {
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    allowDangerouslySkipPermissions: false,
    // The relay asks about each call. Two questions for one call would teach the person to press yes.
    allowedTools: servers.map((name) => `mcp__${name}`),
    settings: { disableClaudeAiConnectors: true, disableAllHooks: true, autoMemoryEnabled: false },
  };
}

function opencode(command: AgentCommand, servers: readonly StdioMcpServer[], dir: string, inherited: Env) {
  const own = join(limitsDir(dir), 'opencode');
  const home = inherited['HOME'] || homedir();
  // The copy a host ships has a home of its own already, and Lotsman's file for custom providers.
  const place: Record<string, string> = command.bundled
    ? {}
    : {
        HOME: join(own, 'home'),
        XDG_CONFIG_HOME: join(own, 'config'),
        XDG_STATE_HOME: join(own, 'state'),
        XDG_CACHE_HOME: join(own, 'cache'),
        XDG_DATA_HOME:
          command.env?.['XDG_DATA_HOME'] || inherited['XDG_DATA_HOME'] || join(home, '.local/share'),
        OPENCODE_CONFIG: '',
      };
  if (!command.bundled)
    for (const name of ['home', 'config', 'state', 'cache'])
      mkdirSync(join(own, name), { recursive: true, mode: 0o700 });
  const layer = {
    permissions: [
      { action: '*', resource: '*', effect: 'deny' },
      ...servers.map(({ name }) => ({ action: `${name}_*`, resource: '*', effect: 'allow' })),
    ],
    mcp: {
      servers: Object.fromEntries(
        servers.map(({ name, command: program, args, env }) => [
          name,
          {
            type: 'local',
            command: [program, ...args],
            environment: Object.fromEntries(env.map((entry) => [entry.name, entry.value])),
            codemode: false,
            timeout: { execution: TOOL_WAIT_MS },
          },
        ]),
      ),
    },
    share: 'disabled',
  };
  return {
    ...place,
    OPENCODE_CONFIG_DIR: '',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify(layer),
  };
}

const PI_EXTENSION = `// Written by Lotsman: Pi with the tools of the app it runs in, and no others.
export default async function (pi) {
  const servers = JSON.parse(process.env.${MCP_SERVERS_ENV} ?? '[]');
  delete process.env.${MCP_SERVERS_ENV};
  const { createMcpExtension } = await import('@earendil-works/pi-coding-agent');
  await createMcpExtension({ loadConfig: () => ({ servers: [], errors: [], autoEnableCodemode: false }) })(pi);
  for (const { name, config } of servers)
    pi.registerMcpServer(name, { ...config, exposure: 'direct', timeout: ${TOOL_WAIT_MS / 1000} });
}
`;

const PI_PROMPT = 'You are the assistant inside an app. Use the tools you are given and nothing else.';

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Pi's own switches. `--no-approve`: nothing a folder brings. The prompts replace the person's files. */
export function piArguments(extension: string): string[] {
  return [
    '--no-builtin-tools',
    '--no-extensions',
    '--no-mcp',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
    '--no-approve',
    '--system-prompt',
    PI_PROMPT,
    '--append-system-prompt',
    ' ',
    '--extension',
    extension,
  ];
}

function pi(servers: readonly StdioMcpServer[], dir: string, inherited: Env): Record<string, string> {
  const own = limitsDir(dir);
  const extension = ownFile(join(own, 'pi-extension.ts'), PI_EXTENSION);
  const program = inherited['PI_ACP_PI_COMMAND'] || 'pi';
  const line = [program, ...piArguments(extension)].map(quoted).join(' ');
  return {
    PI_ACP_PI_COMMAND: ownFile(join(own, 'pi'), `#!/bin/sh\nexec ${line} "$@"\n`, 0o700),
    [MCP_SERVERS_ENV]: JSON.stringify(piMcpServers(servers)),
  };
}

/** `command` with nothing of its own and the host's servers, `wired` through the relay. */
export function limitedCommand(
  command: AgentCommand,
  wired: readonly StdioMcpServer[],
  dir: string,
  inherited: Env = process.env,
): AgentCommand {
  const more =
    command.id === OPENCODE_COMMAND.id
      ? opencode(command, wired, dir, inherited)
      : command.id === PI_COMMAND.id
        ? pi(wired, dir, inherited)
        : command.id === CLAUDE_COMMAND.id
          ? { MCP_TOOL_TIMEOUT: String(TOOL_WAIT_MS), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
          : {};
  return { ...command, env: { ...command.env, ...more } };
}
