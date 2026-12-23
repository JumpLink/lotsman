/**
 * The MCP servers an agent brings by its own files (ADR 0027, ADR 0052): read, never edited.
 *
 * Names and where a server lives are all that is taken; a header, an environment value or a command's
 * arguments never leave the file, so a credential in an agent's config does not travel into a list on screen.
 *
 * Which files each agent loads was measured with `scripts/probes/acp-mcp-own-files.mjs`. A server an agent
 * gets another way (a plugin, a claude.ai connector, an account's managed config) is in no file here.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface AgentMcpEntry {
  /** The launcher id the server belongs to (`opencode`, `claude`). */
  readonly agent: string;
  readonly name: string;
  /** Host of a remote server, or the program of a local one. */
  readonly where: string;
  readonly enabled: boolean;
  /** The folder whose file names it; absent: every session of the agent has it. */
  readonly folder?: string;
  /** The file, and the part of it where one file has several lists. Two entries with a name are one server only here. */
  readonly source?: string;
}

/** JSON with comments and trailing commas, as opencode writes it (`opencode.jsonc`). */
export function parseJsonc(text: string): unknown {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hostOf(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function program(command: unknown): string {
  const first = Array.isArray(command) ? command[0] : command;
  return typeof first === 'string' ? (first.split('/').pop() ?? '') : '';
}

/**
 * `mcp` of an opencode config: servers by name (`enabled: false` switches one off), or since 2.x under
 * `servers` (`disabled: true`).
 */
export function opencodeMcp(config: unknown, folder: string | null = null): AgentMcpEntry[] {
  const mcp = record(config) ? config['mcp'] : undefined;
  if (!record(mcp)) return [];
  const { servers, ...flat } = mcp;
  // A server may be called "servers"; then it has a type.
  const nested = record(servers) && typeof servers['type'] !== 'string';
  return Object.entries(nested ? { ...flat, ...servers } : mcp).flatMap(([name, entry]) =>
    record(entry)
      ? [
          {
            agent: 'opencode',
            name,
            where: entry['type'] === 'remote' ? hostOf(entry['url']) : program(entry['command']),
            enabled: entry['enabled'] !== false && entry['disabled'] !== true,
            ...(folder === null ? {} : { folder }),
          },
        ]
      : [],
  );
}

/**
 * Claude Code's `~/.claude.json`: `mcpServers` at the top (user scope), and those it keeps for `folder`
 * under `projects` (local scope). Only that one folder is looked up; the others are not named.
 */
export function claudeMcp(config: unknown, folder: string | null = null): AgentMcpEntry[] {
  const projects = record(config) ? config['projects'] : undefined;
  const project = folder !== null && record(projects) ? projects[folder] : undefined;
  return [
    ...serverEntries('claude', config),
    ...(folder === null ? [] : inFolder(serverEntries('claude', project), folder)),
  ];
}

/** A folder's `.mcp.json` (project scope), which Claude Code reads for a session in it. */
export function claudeFolderMcp(config: unknown, folder: string): AgentMcpEntry[] {
  return inFolder(serverEntries('claude', config), folder);
}

function inFolder(entries: readonly AgentMcpEntry[], folder: string): AgentMcpEntry[] {
  return entries.map((entry) => ({ ...entry, folder }));
}

/** A `mcpServers` object as Claude Code and Pi write it: `{command}` or `{url}` by name. */
export function serverEntries(agent: string, config: unknown): AgentMcpEntry[] {
  const servers = record(config) ? config['mcpServers'] : undefined;
  if (!record(servers)) return [];
  return Object.entries(servers).flatMap(([name, entry]) =>
    record(entry)
      ? [
          {
            agent,
            name,
            where: entry['url'] !== undefined ? hostOf(entry['url']) : program(entry['command']),
            enabled: true,
          },
        ]
      : [],
  );
}

/** `folder` and every folder above it, the nearest first. */
function upwards(folder: string): string[] {
  const out = [folder];
  for (let at = folder; dirname(at) !== at; at = dirname(at)) out.push(dirname(at));
  return out;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Pi reads a project's file only where the person trusted the project: the nearest answer counts. */
function piTrusts(trust: unknown, cwd: string): boolean {
  const known = record(trust) ? trust : {};
  return (
    upwards(cwd)
      .map((folder) => known[folder])
      .find((answer) => typeof answer === 'boolean') === true
  );
}

/**
 * The servers `agent` starts from its own files in a session in `cwd` (`null`: only what every session has),
 * each name once: the entry the agent takes when several files have it. A missing or broken file has none.
 */
export function ownMcpServers(
  agent: { readonly id: string; readonly env?: Env },
  cwd: string | null,
  inherited: Env = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): AgentMcpEntry[] {
  const env = { ...inherited, ...agent.env };
  const home = env['HOME'] || homedir();
  const json = (...parts: string[]): unknown => {
    try {
      return parseJsonc(readFile(join(...parts)));
    } catch {
      return null;
    }
  };
  const from = (source: string, entries: readonly AgentMcpEntry[]): AgentMcpEntry[] =>
    entries.map((entry) => ({ ...entry, source }));
  const folders = cwd === null ? [] : upwards(cwd);
  let found: AgentMcpEntry[] = [];
  if (agent.id === 'claude') {
    const file = join(env['CLAUDE_CONFIG_DIR'] || home, '.claude.json');
    const person = json(file);
    const [everywhere, here] = [claudeMcp(person), claudeMcp(person, cwd)];
    found = [
      ...from(`${file}#${cwd}`, here.slice(everywhere.length)),
      ...folders.flatMap((folder) =>
        from(join(folder, '.mcp.json'), claudeFolderMcp(json(folder, '.mcp.json'), folder)),
      ),
      ...from(file, everywhere),
    ];
  } else if (agent.id === 'opencode') {
    const both = (dir: string, folder: string | null): AgentMcpEntry[] =>
      ['opencode.jsonc', 'opencode.json'].flatMap((name) =>
        from(join(dir, name), opencodeMcp(json(dir, name), folder)),
      );
    const config = join(env['XDG_CONFIG_HOME'] || join(home, '.config'), 'opencode');
    const named = env['OPENCODE_CONFIG'];
    found = [
      ...folders.flatMap((folder) => both(join(folder, '.opencode'), folder)),
      ...folders.flatMap((folder) => both(folder, folder)),
      ...(named ? from(named, opencodeMcp(json(named))) : []),
      ...both(config, null),
    ];
  } else if (agent.id === 'pi') {
    const dir = env['PI_CODING_AGENT_DIR'] || join(home, '.pi', 'agent');
    const project = cwd !== null && piTrusts(json(dir, 'trust.json'), cwd) ? cwd : null;
    found = [
      ...(project === null
        ? []
        : from(
            join(project, '.pi', 'mcp.json'),
            inFolder(serverEntries('pi', json(project, '.pi', 'mcp.json')), project),
          )),
      ...from(join(dir, 'mcp.json'), serverEntries('pi', json(dir, 'mcp.json'))),
    ];
  }
  const names = new Set<string>();
  return found.filter(({ name }) => !names.has(name) && names.add(name));
}

/** Whether the person's Pi loads Lotsman's extension; without it Pi takes no servers from Lotsman at all. */
export function piHasExtension(
  env: Env = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): boolean {
  try {
    const dir = env['PI_CODING_AGENT_DIR'] || join(env['HOME'] || homedir(), '.pi', 'agent');
    const settings = parseJsonc(readFile(join(dir, 'settings.json')));
    const packages = record(settings) && Array.isArray(settings['packages']) ? settings['packages'] : [];
    return packages.some((entry) => {
      const source: unknown = record(entry) ? entry['source'] : entry;
      return typeof source === 'string' && /(^|[/:])(pi-extension|lotsman-pi)\/?(@[^/]*)?$/.test(source);
    });
  } catch {
    return false;
  }
}
