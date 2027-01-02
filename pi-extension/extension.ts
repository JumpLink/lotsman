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
 *
 * `LOTSMAN_MCP_OWN` says which servers of Pi's own `mcp.json` may start in this chat (ADR 0052): none, or all
 * but the names Lotsman decides about. Pi gives a server of its file precedence over a registered one, so
 * the built-in MCP support is replaced by the same one, over a list without them. That is Pi's documented way
 * (`createMcpExtension`); the files are read, never written.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

/** The same words as `WORKTREE_RULE` in `app/src/frontends/cli/tools.ts`, held to them by a test. */
const WORKTREE_RULE =
  'A subagent that changes files in a repository somebody else works in at the same time should get a ' +
  'worktree of its own: set settings.worktree in lotsman_session_start instead of running git worktree ' +
  'add, so that Lotsman knows whose it is. The rules of the repository itself come first.';

/** The same words as `LIST_RULE` in `app/src/frontends/cli/tools.ts`, held to them by a test. */
const LIST_RULE =
  'lotsman_sessions_list is short on purpose: the favourites of the person, the sessions that work, wait or ' +
  'failed, your own and the latest, and of an agent with many models its default and those in use. The rest is there: word searches ' +
  'the titles, status filters, limit and skip go on, and agent="…" lists every model of one agent (with ' +
  'word: those with it in their name). A model you know by name needs no look: just start with it.';

/** The same words as `SHOW_RULE` in `app/src/frontends/cli/tools.ts`, held to them by a test. */
const SHOW_RULE =
  'When numbers, a comparison or a state read better drawn than written, show them to the person with the ' +
  'MCP tool lotsman_show ({"help": true} gives the format): figures, tables, charts, progress bars, answer buttons, forms and sliders in the chat. ' +
  'A plain answer stays text.';

/** The same words as `SESSION_TMP_RULE` in `packages/core/src/agents/session-tmp.ts`, held to them by a test. */
const SESSION_TMP_RULE =
  "$TMPDIR is this session's own folder: use it instead of /tmp. It is removed a day after the session has " +
  'ended, so keep what matters somewhere else.';

/** What lotsman's own server holds: with a token the tools of a chat, and the session tools unless it may only ask. */
function heldBy(config: Record<string, unknown>): { readonly chat: boolean; readonly sessions: boolean } {
  const env = (config['env'] ?? {}) as Record<string, unknown>;
  const token = env['LOTSMAN_SESSION_TOKEN'] ?? env['LOTSMAN_MAIN_TOKEN'];
  const scope = env['LOTSMAN_TOOLS_SCOPE'];
  const chat = typeof token === 'string' && token !== '' && scope !== 'read';
  return { chat, sessions: chat && scope !== 'ask' };
}

const VARIABLE = 'LOTSMAN_MCP_SERVERS';
const OWN_VARIABLE = 'LOTSMAN_MCP_OWN';

interface OwnRule {
  /** Whether Pi's own servers start at all. */
  readonly start: boolean;
  /** Names Lotsman decides about: an entry of Pi's files with one of them never starts. */
  readonly without: readonly string[];
}

/** Pi treats `-` and `_` in a server name as the same. */
const piName = (name: string): string => name.replaceAll('-', '_');

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The rule in the environment; none in a terminal. One that cannot be read lets nothing start. */
function ownRule(): OwnRule | null {
  const raw = process.env[OWN_VARIABLE];
  if (raw === undefined) return null;
  delete process.env[OWN_VARIABLE];
  try {
    const rule: unknown = JSON.parse(raw);
    if (record(rule) && rule['start'] === true && Array.isArray(rule['without']))
      return { start: true, without: rule['without'].map(String).map(piName) };
  } catch {
    // Falls through to "nothing".
  }
  return { start: false, without: [] };
}

interface PiMcpEntry {
  readonly name: string;
  readonly config: Record<string, unknown>;
  readonly source: string;
  readonly scope: 'global' | 'project';
}

/**
 * What Pi's own loader reads, without the entries of `without`. Pi does not export its loader, so this
 * follows the rules of its `mcp.json` documentation: a project file counts only in a trusted project, may
 * change `enabled` and the exposure of a global server, and may not name a credential (`auth`).
 */
export function ownServers(
  files: readonly { readonly path: string; readonly scope: 'global' | 'project' }[],
  without: readonly string[],
): { servers: PiMcpEntry[]; errors: string[]; autoEnableCodemode?: boolean; skipped: string[] } {
  const servers = new Map<string, PiMcpEntry>();
  const errors: string[] = [];
  const skipped: string[] = [];
  let autoEnableCodemode: boolean | undefined;
  for (const { path, scope } of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') errors.push(`${path}: ${String(error)}`);
      continue;
    }
    if (!record(parsed)) continue;
    if (typeof parsed['autoEnableCodemode'] === 'boolean') autoEnableCodemode = parsed['autoEnableCodemode'];
    for (const [name, value] of Object.entries(record(parsed['mcpServers']) ? parsed['mcpServers'] : {})) {
      if (without.includes(piName(name))) {
        skipped.push(name);
        continue;
      }
      if (!record(value)) continue;
      const base = servers.get(name);
      const whole = typeof value['command'] === 'string' || typeof value['url'] === 'string';
      if (whole && !(scope === 'project' && value['auth'] !== undefined))
        servers.set(name, { name, config: value, source: path, scope });
      else if (!whole && scope === 'project' && base) {
        const { enabled, exposure, toolExposure } = value;
        const change = Object.fromEntries(
          Object.entries({ enabled, exposure, toolExposure }).filter(([, field]) => field !== undefined),
        );
        servers.set(name, { ...base, config: { ...base.config, ...change } });
      } else errors.push(`${path}: server "${name}" is not usable`);
    }
  }
  return {
    servers: [...servers.values()],
    errors,
    skipped,
    ...(autoEnableCodemode === undefined ? {} : { autoEnableCodemode }),
  };
}

/** What this extension uses of `@earendil-works/pi-coding-agent`, which Pi resolves for its extensions. */
interface PiModule {
  readonly CONFIG_DIR_NAME: string;
  getAgentDir(): string;
  createMcpExtension(options: {
    loadConfig(ctx: { cwd: string; isProjectTrusted(): boolean }): unknown;
  }): (pi: PiMcpApi) => void | Promise<void>;
}

/**
 * Puts Pi's MCP support over a list without the servers Lotsman switched off. Left alone when nothing of
 * Pi's own is affected, so a chat without a clash runs the built-in support unchanged.
 */
async function holdOwnServers(pi: PiMcpApi, rule: OwnRule): Promise<void> {
  const module = '@earendil-works/pi-coding-agent';
  const { CONFIG_DIR_NAME, createMcpExtension, getAgentDir } = (await import(module)) as PiModule;
  const files = (cwd: string, trusted: boolean) => [
    { path: join(getAgentDir(), 'mcp.json'), scope: 'global' as const },
    ...(trusted ? [{ path: join(cwd, CONFIG_DIR_NAME, 'mcp.json'), scope: 'project' as const }] : []),
  ];
  if (rule.start && ownServers(files(process.cwd(), true), rule.without).skipped.length === 0) return;
  await createMcpExtension({
    loadConfig: (ctx) => {
      if (!rule.start) return { servers: [], errors: [] };
      const { skipped: _skipped, ...loaded } = ownServers(
        files(ctx.cwd, ctx.isProjectTrusted()),
        rule.without,
      );
      return loaded;
    },
  })(pi);
}

export default async function lotsman(pi: PiMcpApi): Promise<void> {
  // Both are gone before anything can wait or fail: the list carries a token.
  const rule = ownRule();
  const list = process.env[VARIABLE];
  delete process.env[VARIABLE];
  // A failure is not caught: Pi ends when an extension does not load, and so starts none of the servers.
  if (rule !== null) await holdOwnServers(pi, rule);
  if (list !== undefined) registerServers(pi, list);
}

function registerServers(pi: PiMcpApi, raw: string): void {
  let servers: unknown;
  try {
    servers = JSON.parse(raw);
  } catch {
    console.error(`lotsman: ${VARIABLE} is not JSON; no lotsman MCP servers registered`);
    return;
  }
  if (!Array.isArray(servers)) return;
  let held = { chat: false, sessions: false };
  for (const server of servers) {
    if (typeof server?.name !== 'string' || typeof server.config !== 'object' || server.config === null)
      continue;
    try {
      // Lotsman's own server: a few known tools, declared directly so a host without codemode can call them.
      const config = server.name === 'lotsman' ? { exposure: 'direct', ...server.config } : server.config;
      if (server.name === 'lotsman') held = heldBy(server.config);
      pi.registerMcpServer(server.name, config);
    } catch (error) {
      console.error(`lotsman: MCP server ${server.name} not registered: ${String(error)}`);
    }
  }
  const { TMPDIR, LOTSMAN_TMPDIR } = process.env;
  const rules = [
    ...(held.sessions ? [SUBAGENT_RULE, WORKTREE_RULE, LIST_RULE] : []),
    ...(held.chat ? [SHOW_RULE] : []),
    ...(TMPDIR && TMPDIR === LOTSMAN_TMPDIR ? [SESSION_TMP_RULE] : []),
  ];
  if (rules.length > 0)
    pi.on?.('before_agent_start', (event) => ({
      systemPrompt: [event.systemPrompt, ...rules].join('\n\n'),
    }));
}
