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
  const dir = join(roots[agent], agentStateDir(agent, cwd));
  try {
    const name =
      agent === 'claude'
        ? `${sessionId}.jsonl`
        : readdirSync(dir).find((entry) => entry.slice(entry.indexOf('_') + 1) === `${sessionId}.jsonl`);
    if (name === undefined)
      return { ok: false, reason: 'the agent has no session file for this session here' };
    const file = join(dir, name);
    // The size first: a file over the cap is never read into memory.
    if (statSync(file).size > maxBytes)
      return { ok: false, reason: 'the agent’s session file is too large to move' };
    const rewind = join(dir, sessionId, 'rewind.json');
    if (agent !== 'claude' || !existsSync(rewind)) return exportAgentState(agent, readFileSync(file, 'utf8'));
    const mark = parseRewindMark(readFileSync(rewind, 'utf8'));
    // Without it the messages the person took back would be back on the other device.
    if (!mark)
      return { ok: false, reason: 'the chat was reset, and what was dropped then could not be read' };
    return exportAgentState(agent, readFileSync(file, 'utf8'), mark);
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
  options: { readonly replace?: boolean } = {},
): StateResult<{ path: string; backup?: string }> {
  const placed = importAgentState(agent, text, cwd, sessionId);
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
