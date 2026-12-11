/**
 * Where `lotsman_mcp_add` leaves a proposed MCP server for the window to ask about (ADR 0027 point 5).
 *
 * Same reasoning as the run inbox (`run-inbox.ts`): the tool runs in `lotsman mcp`, a child the *agent*
 * starts, and cannot ask anyone. It files a request and answers "pending"; the window asks the person
 * and writes `settings.json` only after a yes. A request holds a server in the shape `settings.json`
 * accepts (`parseGlobalMcp`), so it can name a key **header**, never a key; the person types the key in
 * Preferences, and until then the server is left out of every chat.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { parseGlobalMcp, type GlobalMcpServer } from './global-mcp.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

export interface McpRequest {
  readonly id: string;
  readonly server: GlobalMcpServer;
}

export interface McpInbox {
  /** File a proposal; throws the parser's reason for a server `settings.json` would refuse. */
  submit(server: unknown): { id: string; server: GlobalMcpServer };
  /** Every proposal filed, oldest first, each removed as it is returned. A malformed file is dropped. */
  take(): McpRequest[];
}

function one(value: unknown): GlobalMcpServer | string {
  const list = parseGlobalMcp([value]);
  return typeof list === 'string' || list === null ? (list ?? 'not a server') : list[0]!;
}

function parse(text: string): McpRequest | null {
  try {
    const value = JSON.parse(text) as { id?: unknown; server?: unknown };
    if (typeof value.id !== 'string') return null;
    const server = one(value.server);
    return typeof server === 'string' ? null : { id: value.id, server };
  } catch {
    return null;
  }
}

/** Two proposals in one millisecond must still come out in the order they were filed. */
let sequence = 0;

export function mcpInbox(stateDir: string): McpInbox {
  const dir = join(stateDir, 'mcp-requests');
  return {
    submit: (value) => {
      const server = one(value);
      if (typeof server === 'string') throw new Error(server);
      const id = randomUUID();
      ensureDir(dir);
      writePrivateFile(
        join(dir, `${Date.now()}-${String(sequence++).padStart(6, '0')}-${id}.json`),
        `${JSON.stringify({ id, server })}\n`,
        'mcp',
      );
      return { id, server };
    },
    take: () => {
      if (!existsSync(dir)) return [];
      const taken: McpRequest[] = [];
      for (const name of readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .sort()) {
        const file = join(dir, name);
        const claimed = `${file}.taken`;
        try {
          renameSync(file, claimed);
        } catch {
          continue;
        }
        let request: McpRequest | null = null;
        try {
          request = parse(readFileSync(claimed, 'utf8'));
        } finally {
          rmSync(claimed, { force: true });
        }
        if (request) taken.push(request);
      }
      return taken;
    },
  };
}
