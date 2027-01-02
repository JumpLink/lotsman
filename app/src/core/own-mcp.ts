/**
 * Lotsman's own tool server (`lotsman mcp`) as an entry for a session's `mcpServers` (ADR 0011).
 *
 * Every session Lotsman opens gets it, merged with the servers the person configured. It is a stdio
 * server the agent starts as a child process, so the entry names **the running binary itself**: the
 * CLI bundle (`dist/lotsman.gjs.mjs`, `/app/bin/lotsman` in the Flatpak), reached from the GUI bundle
 * by its sibling name. Nothing else about the machine is guessed; where no entry point can be found the
 * answer is "no server", never a path that fails when the agent tries it. An agent outside Lotsman's Flatpak cannot start
 * `/app/bin/lotsman`; core turns the entry into one it can, for every agent and every way a session is opened
 * (`serversFor` in `packages/core/src/agents/flatpak-self.ts`).
 *
 * Off with `ownMcp: false` in settings.json or `LOTSMAN_MCP=0`/`false` (a hook set to `0` or `false` is
 * off). Two tools read; `lotsman_run` and `lotsman_mcp_add` only file a request that the window asks the person about (`cli/tools.ts`).
 */

import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import type { McpServer } from '@lotsman/acp';
import { APP_ID_NOW, runProfile } from './build-profile.ts';
import { TOOLS_SCOPE_ENV } from './control-inbox.ts';
import { listenPaths } from './paths.ts';
import { envKnob, insideForm, type ShowTool } from '@lotsman/core';

import { readSettings, type Settings } from './settings.ts';

/** The server's name in `mcpServers`; also what the widget's per-conversation toggle shows. */
export const OWN_MCP_NAME = 'lotsman';

export interface OwnMcpFacts {
  /** `process.argv`: the entry script is the second element. */
  readonly argv: readonly string[];
  /** The interpreter that runs a `.mjs` entry (`process.execPath`). */
  readonly execPath: string;
  readonly exists?: (path: string) => boolean;
  /** Variables the server child gets, as `[name, value]`. */
  readonly env?: readonly (readonly [string, string])[];
}

/** Whether the person left the server on: the environment beats the settings file. */
export function ownMcpEnabled(
  settings: Pick<Settings, 'ownMcp'>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const knob = envKnob(env, 'MCP');
  if (knob !== undefined) return knob !== '0' && knob.toLowerCase() !== 'false';
  return settings.ownMcp !== false;
}

/**
 * The CLI's entry next to the one running: the GUI bundle `lotsman-app…` (or the development build's
 * `lotsman-app-dev…`) has the CLI `lotsman…` beside it.
 */
function cliEntry(entry: string, exists: (path: string) => boolean): string | null {
  const name = basename(entry);
  const sibling = join(dirname(entry), name.replace(/^lotsman-app(?:-dev)?(?=[.]|$)/, 'lotsman'));
  for (const candidate of [entry, sibling]) {
    if (isLotsman(candidate) && exists(candidate)) return candidate;
  }
  return null;
}

const isLotsman = (path: string): boolean => /^lotsman([.]|$)/.test(basename(path));

/**
 * How to start the CLI with this binary, before any subcommand: the command and its leading arguments,
 * or `null` when the CLI cannot be found. `ownMcpServer` adds `mcp`; the window adds `run`.
 */
export function lotsmanCli(facts: OwnMcpFacts): { command: string; args: string[] } | null {
  const entry = facts.argv[1];
  if (!entry) return null;
  const found = cliEntry(entry, facts.exists ?? existsSync);
  if (!found) return null;
  // A launcher script (the Flatpak's `/app/bin/lotsman`) runs itself.
  if (!/[.]m?js$/.test(found)) return { command: found, args: [] };
  // The deb layout: bundle in `<prefix>/lib/lotsman-app/`, launcher in `<prefix>/bin/lotsman`. The
  // launcher sets GI_TYPELIB_PATH and LD_LIBRARY_PATH, which a bare interpreter start does not.
  const launcher = join(dirname(found), '..', '..', 'bin', 'lotsman');
  if ((facts.exists ?? existsSync)(launcher)) return { command: launcher, args: [] };
  // gjs reads a file as a script unless told it is a module; the bundle uses `import.meta`.
  const interpreter = basename(facts.execPath);
  const isGjs = interpreter === 'gjs' || interpreter === 'gjs-console';
  return { command: facts.execPath, args: isGjs ? ['-m', found] : [found] };
}

/** The `mcpServers` entry that starts `lotsman mcp` with this binary, or `null` when it cannot be found. */
export function ownMcpServer(facts: OwnMcpFacts): McpServer | null {
  const cli = lotsmanCli(facts);
  if (!cli) return null;
  return {
    name: OWN_MCP_NAME,
    command: cli.command,
    args: [...cli.args, 'mcp'],
    env: (facts.env ?? []).map(([name, value]) => ({ name, value })),
  };
}

/**
 * `servers` plus Lotsman's own, unless it is off or the person already configured a server called
 * `lotsman` (theirs wins: it is a decision, ours a default).
 */
export function withOwnMcp(servers: readonly McpServer[], own: McpServer | null): McpServer[] {
  if (!own || servers.some((server) => server.name === own.name)) return [...servers];
  return [...servers, own];
}

/**
 * Whether `server` starts Lotsman's own tools. By what it starts and not by its name alone, because a person's
 * server called `lotsman` wins over ours; one that starts `lotsman mcp` is ours whoever wrote it down. Not by
 * the exact path: a host that runs on through an update was started from another one than the window.
 *
 * Lotsman's own lists always have the short form; the long one, `flatpak run` of this app, is made where a list goes to
 * an agent on the host (`serversFor`). It counts here for a person who wrote it down, and only for the app's own program.
 */
export function isOwnMcp(server: McpServer): boolean {
  if (server.name !== OWN_MCP_NAME || server.type === 'http' || server.type === 'sse') return false;
  const written = [server.command, ...server.args];
  const words = insideForm(written, APP_ID_NOW) ?? written;
  return words.at(-1) === 'mcp' && isLotsman(words.at(-2) ?? '');
}

/** The tool an agent shows a fragment with (ADR 0065). */
export const SHOW_TOOL = {
  server: OWN_MCP_NAME,
  tool: 'lotsman_show',
  ours: isOwnMcp,
  pages: true,
} satisfies ShowTool;

/** What `start`, `resume`, the window and chat requests add to their `mcpServers`: one entry or none. */
export function liveOwnMcp(settingsFile: string): McpServer | null {
  const { settings } = readSettings(settingsFile);
  if (!ownMcpEnabled(settings)) return null;
  // The CLI bundle the agent starts is a default-profile build, so a development window hands it its own
  // state directory: the control and run inboxes must be the ones this window reads (ADR 0014).
  const env: [string, string][] =
    runProfile() === 'development' ? [['LOTSMAN_STATE_DIR', listenPaths().stateDir]] : [];
  return ownMcpServer({ argv: process.argv, execPath: process.execPath, env });
}

/** The only server of a supervised session (ADR 0053): Lotsman's own with the tools that read, or none. */
export function readOnlyMcpServers(settingsFile: string): McpServer[] {
  const own = liveOwnMcp(settingsFile);
  if (!own || own.type === 'http' || own.type === 'sse') return [];
  return [{ ...own, env: [...own.env, { name: TOOLS_SCOPE_ENV, value: 'read' }] }];
}

/** `servers` with Lotsman's own added when it is on — the one call a session opener makes. */
export function mcpServersFor(settingsFile: string, servers: readonly McpServer[] = []): McpServer[] {
  return withOwnMcp(servers, liveOwnMcp(settingsFile));
}
