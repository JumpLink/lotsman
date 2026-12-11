/**
 * The MCP servers an agent brings by its own configuration (ADR 0027) — shown, never edited.
 *
 * Pure: the caller reads the files. Names and where a server lives are all that is read; a header, an
 * environment value or a command's arguments are never taken out of the file, so a credential in an
 * agent's config does not travel into a list on screen.
 */

export interface AgentMcpEntry {
  /** The launcher id the server belongs to (`opencode`, `claude`). */
  readonly agent: string;
  readonly name: string;
  /** Host of a remote server, or the program of a local one. */
  readonly where: string;
  readonly enabled: boolean;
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

/** `mcp` of an opencode config: `{type: 'remote', url}` or `{type: 'local', command: [...]}`. */
export function opencodeMcp(config: unknown): AgentMcpEntry[] {
  const mcp = record(config) ? config['mcp'] : undefined;
  if (!record(mcp)) return [];
  return Object.entries(mcp).flatMap(([name, entry]) =>
    record(entry)
      ? [
          {
            agent: 'opencode',
            name,
            where: entry['type'] === 'remote' ? hostOf(entry['url']) : program(entry['command']),
            enabled: entry['enabled'] !== false,
          },
        ]
      : [],
  );
}

/** `mcpServers` at the top of Claude Code's `~/.claude.json` (user scope): `{command}` or `{url}`. */
export function claudeMcp(config: unknown): AgentMcpEntry[] {
  const servers = record(config) ? config['mcpServers'] : undefined;
  if (!record(servers)) return [];
  return Object.entries(servers).flatMap(([name, entry]) =>
    record(entry)
      ? [
          {
            agent: 'claude',
            name,
            where: entry['url'] !== undefined ? hostOf(entry['url']) : program(entry['command']),
            enabled: true,
          },
        ]
      : [],
  );
}
