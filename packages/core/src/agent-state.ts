/**
 * An agent's own session file, as it may travel to another device (ADR 0040 point 3). Pure: text in,
 * text out. The host finds and writes the files; this decides what of one may cross and where the
 * other device files it.
 *
 * **What may not cross** (ADR 0031: logins never travel). Claude Code writes the account and the
 * organisation of the signed-in user and the credential it used into its session file, and every API
 * request with its system prompt. Only the lines of the conversation itself are kept (an allowlist by
 * `type`, so a line type a newer Claude Code adds is dropped, not copied). Pi's file holds the
 * conversation and nothing of the login, and is kept whole.
 *
 * The person's transcript is in the file either way, and goes only to a device they paired, over the
 * end-to-end encrypted channel, under the `move` right.
 */

export type StateAgent = 'pi' | 'claude';

/** The agent whose state can move, by launcher id; `null` for an agent whose files this does not know. */
export function stateAgentOf(launcherId: string): StateAgent | null {
  return launcherId === 'pi' || launcherId === 'claude' ? launcherId : null;
}

/** Largest session file that is moved. A larger one is refused with a sentence, not cut. */
export const AGENT_STATE_MAX = 64 * 1024 * 1024;

/** The line types of a Claude Code file that are the conversation. Anything else is not copied. */
const CLAUDE_KEEP: ReadonlySet<string> = new Set([
  'user',
  'assistant',
  'system',
  'attachment',
  'ai-title',
  'last-prompt',
]);

export type StateResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: string };

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const safeId = (id: string): boolean => SAFE_ID.test(id) && !id.includes('..');

function rowsOf(text: string): Record<string, unknown>[] | null {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const row: unknown = JSON.parse(line);
      if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
      rows.push(row as Record<string, unknown>);
    } catch {
      return null;
    }
  }
  return rows;
}

const textOf = (rows: readonly Record<string, unknown>[]): string =>
  `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;

/** What leaves this device: the file's text, filtered, or why it cannot go. */
export function exportAgentState(agent: StateAgent, text: string): StateResult<{ text: string }> {
  if (text.length > AGENT_STATE_MAX) return fail('the agent’s session file is too large to move');
  const rows = rowsOf(text);
  if (rows === null) return fail('the agent’s session file has a line that is not JSON');
  if (agent === 'pi') {
    if (rows[0]?.['type'] !== 'session') return fail('the Pi session file does not start with its header');
    return { ok: true, text };
  }
  const kept = rows.filter((row) => typeof row['type'] === 'string' && CLAUDE_KEEP.has(row['type']));
  if (kept.length === 0) return fail('the Claude Code session file holds no conversation');
  return { ok: true, text: textOf(kept) };
}

/** The folder an agent keeps the sessions run in `cwd` under. */
export function agentStateDir(agent: StateAgent, cwd: string): string {
  return agent === 'pi'
    ? `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
    : cwd.replace(/[^A-Za-z0-9]/g, '-');
}

/** The file's name. Pi puts its start time in front, with `:` and `.` as `-`. */
export function agentStateName(agent: StateAgent, sessionId: string, startedAt?: string): string {
  if (agent === 'claude') return `${sessionId}.jsonl`;
  return `${(startedAt ?? '').replace(/[:.]/g, '-')}_${sessionId}.jsonl`;
}

/**
 * Where the target files `text` and what it holds there: the working folder rewritten to `cwd`, which
 * the agent looks the session up by. `sessionId` is read from the Pi header, and given for Claude Code.
 */
export function importAgentState(
  agent: StateAgent,
  text: string,
  cwd: string,
  sessionId?: string,
): StateResult<{ dir: string; name: string; text: string }> {
  if (!cwd.startsWith('/')) return fail('the working folder on this device is not an absolute path');
  const rows = rowsOf(text);
  if (rows === null || rows.length === 0) return fail('the agent’s session file could not be read');
  if (agent === 'pi') {
    const header = rows[0]!;
    const id = header['id'];
    const at = header['timestamp'];
    if (header['type'] !== 'session' || typeof id !== 'string' || typeof at !== 'string')
      return fail('the Pi session file does not start with its header');
    if (!safeId(id)) return fail('the Pi session id is not a plain id');
    rows[0] = { ...header, cwd };
    return {
      ok: true,
      dir: agentStateDir('pi', cwd),
      name: agentStateName('pi', id, at),
      text: textOf(rows),
    };
  }
  if (sessionId === undefined || !safeId(sessionId)) return fail('the session id is not a plain id');
  const moved = rows.map((row) => (typeof row['cwd'] === 'string' ? { ...row, cwd } : row));
  return {
    ok: true,
    dir: agentStateDir('claude', cwd),
    name: agentStateName('claude', sessionId),
    text: textOf(moved),
  };
}
