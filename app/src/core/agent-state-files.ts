/**
 * An agent's session file on this device (ADR 0040): find and read the one to move, file one that
 * arrived. What may cross and where it belongs is `@lotsman/core`'s `agent-state`; this is the disk.
 *
 * Written `0600` in a `0700` folder, and never over a file that is there: a session id that already
 * exists on the target is a different session, or the same one moved before, and either way not ours
 * to replace.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

import {
  AGENT_STATE_MAX,
  agentStateDir,
  exportAgentState,
  importAgentState,
  parseRewindMark,
  type StateAgent,
  type StateResult,
} from '@lotsman/core';

/** Where each agent keeps its sessions. */
export interface AgentStateRoots {
  readonly pi: string;
  readonly claude: string;
}

/** The roots of this device; the agents' own environment variables move them. */
export function defaultStateRoots(env: NodeJS.ProcessEnv = process.env): AgentStateRoots {
  const home = homedir();
  return {
    pi: join(env['PI_CODING_AGENT_DIR'] ?? join(home, '.pi', 'agent'), 'sessions'),
    claude: join(env['CLAUDE_CONFIG_DIR'] ?? join(home, '.claude'), 'projects'),
  };
}

const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const TOO_LARGE = { ok: false, reason: 'the agent’s session file is too large to move' } as const;

/** The size first: a file over the cap is never read into memory. */
const textUnder = (file: string, maxBytes: number): string | null =>
  statSync(file).size > maxBytes ? null : readFileSync(file, 'utf8');

/** Every folder of `root` with a session file of `sessionId`. The adapter looks for one by its id alone. */
export function claudeDirsWith(root: string, sessionId: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((name) => join(root, name))
    .filter((dir) => existsSync(join(dir, `${sessionId}.jsonl`)));
}

/**
 * The folder Claude Code has the file of `sessionId` in: the one of `cwd`, else where it is. A chat that went
 * on in another folder keeps its file under the first one (ADR 0045).
 */
export function claudeDirOf(root: string, cwd: string, sessionId: string): string {
  const own = join(root, agentStateDir('claude', cwd));
  if (existsSync(join(own, `${sessionId}.jsonl`))) return own;
  return claudeDirsWith(root, sessionId)[0] ?? own;
}

/** The filtered text of the file Claude Code has of `sessionId` in `dir`, without what a rewind dropped. */
export function readClaudeFile(
  dir: string,
  sessionId: string,
  maxBytes: number,
): StateResult<{ text: string }> {
  const file = join(dir, `${sessionId}.jsonl`);
  if (!existsSync(file)) return { ok: false, reason: 'the agent has no session file for this session here' };
  const text = textUnder(file, maxBytes);
  if (text === null) return TOO_LARGE;
  const rewind = join(dir, sessionId, 'rewind.json');
  if (!existsSync(rewind)) return exportAgentState('claude', text, null, maxBytes);
  const mark = parseRewindMark(readFileSync(rewind, 'utf8'));
  // Without it the messages the person took back would be back on the other device.
  if (!mark) return { ok: false, reason: 'the chat was reset, and what was dropped then could not be read' };
  return exportAgentState('claude', text, mark, maxBytes);
}

/** The filtered text of the session file of `sessionId`, run in `cwd`, or why there is none. */
export function readAgentState(
  agent: StateAgent,
  cwd: string,
  sessionId: string,
  roots: AgentStateRoots = defaultStateRoots(),
  maxBytes: number = AGENT_STATE_MAX,
): StateResult<{ text: string }> {
  if (!PLAIN_ID.test(sessionId) || sessionId.includes('..'))
    return { ok: false, reason: 'the session id is not a plain id' };
  try {
    if (agent === 'claude')
      return readClaudeFile(claudeDirOf(roots.claude, cwd, sessionId), sessionId, maxBytes);
    const dir = join(roots.pi, agentStateDir('pi', cwd));
    const name = readdirSync(dir).find(
      (entry) => entry.slice(entry.indexOf('_') + 1) === `${sessionId}.jsonl`,
    );
    if (name === undefined)
      return { ok: false, reason: 'the agent has no session file for this session here' };
    const text = textUnder(join(dir, name), maxBytes);
    return text === null ? TOO_LARGE : exportAgentState(agent, text, null, maxBytes);
  } catch (error) {
    return { ok: false, reason: `the agent’s session file could not be read: ${reasonOf(error)}` };
  }
}

/** Where an older file of the same session is kept while a moved-back one takes its place. */
const BACKUP_SUFFIX = '.before-move';

/**
 * File an arrived session file under `cwd` on this device; the path it went to.
 *
 * Never over a file that is there, unless `replace`: a session that was taken over and now comes back
 * finds its own old file, which is kept beside the new one (`backup`) until the move is certain.
 */
export function fileAgentState(
  agent: StateAgent,
  text: string,
  cwd: string,
  sessionId: string | undefined,
  roots: AgentStateRoots = defaultStateRoots(),
  options: { readonly replace?: boolean; readonly maxBytes?: number } = {},
): StateResult<{ path: string; backup?: string }> {
  const placed = importAgentState(agent, text, cwd, sessionId, options.maxBytes);
  if (!placed.ok) return placed;
  const dir = join(roots[agent], placed.dir);
  const path = join(dir, placed.name);
  // The name was checked, but the last word is the path: it must still be under the agent's folder.
  if (!resolve(path).startsWith(`${resolve(roots[agent])}${sep}`))
    return { ok: false, reason: 'the session file would land outside the agent’s folder' };
  try {
    let backup: string | undefined;
    if (existsSync(path)) {
      if (options.replace !== true)
        return { ok: false, reason: 'this device already has a session file with that id' };
      backup = `${path}${BACKUP_SUFFIX}`;
      if (existsSync(backup)) rmSync(backup);
      renameSync(path, backup);
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, placed.text, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (backup !== undefined) renameSync(backup, path);
      throw error;
    }
    return backup === undefined ? { ok: true, path } : { ok: true, path, backup };
  } catch (error) {
    return { ok: false, reason: `the session file could not be written: ${reasonOf(error)}` };
  }
}

/** Take back a filed session file: remove it, and put the older one back when one was kept. */
export function unfileAgentState(path: string, backup?: string): void {
  rmSync(path, { force: true });
  if (backup !== undefined && existsSync(backup)) renameSync(backup, path);
}
