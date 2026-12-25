/**
 * What an embedding host may hold every agent to: "only my MCP tools" (ADR 0062).
 *
 * The person's own Claude Code, opencode or Pi brings their settings along: allowed shell commands, hooks,
 * plugins, MCP servers, memory files. A host whose documents may hold text that steers an agent must be able
 * to keep all of that out. Two halves do it, and neither trusts the agent's own permission rules:
 *
 * - **The agent is started without anything of its own** (`agent-limits.ts`), by switches measured on the real
 *   programs (`scripts/probes/acp-host-limits.mjs`).
 * - **The host's servers are reached through Lotsman** (`relay.ts`). Every `tools/call` waits for the chat's
 *   gate, by the server's and the tool's real name, whatever the agent asks or does not ask.
 *
 * **An agent that cannot be held is not offered** (`limitProblem`), and the sentence says why.
 */

import type { McpServer, McpServerStdio } from '@lotsman/acp';

import { STAND_IN_AGENT_ID } from '../agents/dev-agent.ts';
import { agentLabel } from '../agents/new-chat.ts';
import { _, fmt } from '../i18n.ts';
import type { HostToolMatch } from '../host-tools.ts';

export interface HostLimits {
  /** The only level there is: no shell, no files, no web, no server but the host's, nothing of the person's settings. */
  readonly tools: 'host-only';
  /** A folder of the host's, normally `paths.dataDir`. Lotsman keeps `agent-limits/` in it. */
  readonly dir: string;
  /**
   * The host's own tools that run without a question, e.g. `[{ kind: 'read' }]`. `hostConfirmed` and a
   * declining `gate` still come first. Absent: the person is asked about every call.
   */
  readonly unasked?: readonly HostToolMatch[];
}

/**
 * The oldest versions the limits were measured on. Something older may ignore a switch without a word, so it
 * counts as "cannot be held".
 */
export const LIMITS_MEASURED: Readonly<Record<string, string>> = {
  claude: '0.119.2',
  opencode: '2.1.4',
  pi: '1.11.0',
};

/** What is known about an installed agent when it is judged. */
export interface LimitFacts {
  readonly id: string;
  /** Claude Code: the adapter's version. Pi: Pi's own. `null`: could not be read. */
  readonly version: string | null;
  /** It would run on the other side of a Flatpak sandbox, where the relay cannot be started. */
  readonly acrossSandbox?: boolean;
}

function numbers(version: string): number[] | null {
  const match = /(\d+)\.(\d+)\.(\d+)(-)?/.exec(version);
  if (!match) return null;
  // A pre-release comes before its release.
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? -1 : 0];
}

/** Whether `version` is at least `floor`; `false` when either cannot be read. */
export function atLeast(version: string, floor: string): boolean {
  const have = numbers(version);
  const want = numbers(floor);
  if (!have || !want) return false;
  for (const [index, part] of want.entries()) {
    const own = have[index] ?? 0;
    if (own !== part) return own > part;
  }
  return true;
}

/** Why this agent cannot be held to the host's limits, as a sentence for the person; `null` when it can. */
export function limitProblem(facts: LimitFacts): string | null {
  if (facts.id === STAND_IN_AGENT_ID) return null;
  const agent = agentLabel(facts.id);
  const floor = LIMITS_MEASURED[facts.id];
  if (floor === undefined) return fmt(_('{agent} cannot be kept to this app’s own tools.'), { agent });
  if (facts.acrossSandbox)
    return fmt(_('{agent} runs outside this app’s sandbox, so it cannot be kept to this app’s own tools.'), {
      agent,
    });
  if (facts.version === null)
    return fmt(
      _(
        'The version of {agent} could not be read, so it is not known whether it keeps to this app’s own tools.',
      ),
      { agent },
    );
  if (!atLeast(facts.version, floor))
    return fmt(
      _('{agent} {version} is too old to be kept to this app’s own tools. Version {floor} or newer can.'),
      { agent, version: facts.version, floor },
    );
  return null;
}

/** A start that would break the host's limits. Nothing was started. */
export class LimitsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitsError';
  }
}

/** Why a chat of before the limits is not continued under them. */
export function notHostOnlyText(): string {
  return _(
    'This chat was begun before this app kept agents to its own tools, and it may still hold what the agent read then. Start a new chat to go on.',
  );
}

/** Said once in a chat when the agent did not get the tools of the host's servers. */
export function missingToolsText(servers: readonly string[]): string {
  return fmt(
    _(
      'The tools of this app are not there ({servers}), so the agent answers without them. A new chat may help.',
    ),
    { servers: servers.join(', ') },
  );
}

/** A stdio server, the only kind Lotsman can stand in front of. */
export type StdioMcpServer = McpServerStdio;

/**
 * The host's servers as the relay takes them. Throws on anything it cannot hold: a remote server would be
 * reached by the agent directly, and a name an agent rewrites would not match the rules made for it.
 */
export function heldServers(servers: readonly McpServer[]): StdioMcpServer[] {
  const seen = new Set<string>();
  return servers.map((server) => {
    if (server.type === 'http' || server.type === 'sse')
      throw new LimitsError(`${server.name}: under limits a host's MCP server has to be a stdio one`);
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(server.name))
      throw new LimitsError(`"${server.name}": under limits a server's name is letters, digits and "-"`);
    if (seen.has(server.name)) throw new LimitsError(`two MCP servers are called "${server.name}"`);
    seen.add(server.name);
    return server;
  });
}
