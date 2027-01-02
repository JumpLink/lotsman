/**
 * An agent's session file on this device (ADR 0040): find and read the one to move, file one that
 * arrived. What may cross and where it belongs is `@lotsman/core`'s `agent-state`; this is the disk.
 *
 * Written `0600` in a `0700` folder, and never over a file that is there: a session id that already
 * exists on the target is a different session, or the same one moved before, and either way not ours
 * to replace.
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

import {
  AGENT_STATE_MAX,
  agentStateDir,
  exportAgentState,
  importAgentState,
  stateTooLarge,
  type StateAgent,
  type StateResult,
} from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { claudeText, noFile, readClaudeFile, whenStill } from './claude-copy.ts';
import { Slices } from './file-lines.ts';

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

/** Whether `id` can be the name of a file. */
export const isPlainId = (id: string): boolean => PLAIN_ID.test(id) && !id.includes('..');

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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

/**
 * The filtered text of the session file of `sessionId`, run in `cwd`, or why there is none. `maxBytes` counts what
 * leaves: Claude Code's file is many times larger than the conversation in it.
 */
export async function readAgentState(
  agent: StateAgent,
  cwd: string,
  sessionId: string,
  roots: AgentStateRoots = defaultStateRoots(),
  maxBytes: number = AGENT_STATE_MAX,
): Promise<StateResult<{ text: string }>> {
  if (!isPlainId(sessionId)) return { ok: false, reason: 'the session id is not a plain id' };
  try {
    if (agent === 'claude') {
      const slices = new Slices();
      const dir = claudeDirOf(roots.claude, cwd, sessionId);
      return await whenStill(join(dir, `${sessionId}.jsonl`), undefined, async () => {
        const read = await readClaudeFile(dir, sessionId, null, slices);
        if (read.choice.bytes > maxBytes) return { ok: false, reason: stateTooLarge(maxBytes) };
        return { ok: true, text: await claudeText(read, slices) };
      });
    }
    const dir = join(roots.pi, agentStateDir('pi', cwd));
    const name = existsSync(dir)
      ? readdirSync(dir).find((entry) => entry.slice(entry.indexOf('_') + 1) === `${sessionId}.jsonl`)
      : undefined;
    if (name === undefined) return { ok: false, reason: noFile() };
    const file = join(dir, name);
    // Pi's file goes whole, so its size is what is sent, and a longer one is never read.
    if (statSync(file).size > maxBytes) return { ok: false, reason: stateTooLarge(maxBytes) };
    return exportAgentState(agent, await readFile(file, 'utf8'), null, maxBytes);
  } catch (error) {
    return { ok: false, reason: reasonOf(error) };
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
        return {
          ok: false,
          reason: _('The agent here already has a file of this chat, and Lotsman does not replace it.'),
        };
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
    return {
      ok: false,
      reason: fmt(_('The copy could not be written: {reason}'), { reason: reasonOf(error) }),
    };
  }
}

/** Take back a filed session file: remove it, and put the older one back when one was kept. */
export function unfileAgentState(path: string, backup?: string): void {
  rmSync(path, { force: true });
  if (backup !== undefined && existsSync(backup)) renameSync(backup, path);
}
