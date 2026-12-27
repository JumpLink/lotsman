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

import { ClaudeFile, lineOf, type ClaudeProblem, type RewindMark } from './claude-file.ts';
import { diskText } from './disk/space.ts';
import { _, fmt } from './i18n.ts';

export type StateAgent = 'pi' | 'claude';

/** The agent whose state can move, by launcher id; `null` for an agent whose files this does not know. */
export function stateAgentOf(launcherId: string): StateAgent | null {
  return launcherId === 'pi' || launcherId === 'claude' ? launcherId : null;
}

/**
 * The most of a session that goes to another device. A longer one is refused with a sentence and not cut: the
 * other device has no whole file beside it, as another account of this one does (ADR 0056 point 13).
 */
export const AGENT_STATE_MAX = 64 * 1024 * 1024;

export type StateResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: string };

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

const PI_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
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

/** Whether `text` is over the cap in bytes (a UTF-16 length undercounts), without encoding what is surely under. */
function overCap(text: string, max: number): boolean {
  if (text.length > max) return true;
  if (text.length * 3 <= max) return false;
  return new TextEncoder().encode(text).length > max;
}

/** An absolute folder with no `.`/`..` segment, doubled or trailing slash, or control character. */
function plainFolder(cwd: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (!cwd.startsWith('/') || /[\u0000-\u001f\u007f]/.test(cwd)) return false;
  if (cwd === '/') return true;
  return cwd
    .slice(1)
    .split('/')
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * What leaves this device: the file's text, filtered, or why it cannot go. `rewound` is the session's last
 * rewind, whose dropped turns stay behind.
 */
export function exportAgentState(
  agent: StateAgent,
  text: string,
  rewound: RewindMark | null = null,
  maxBytes: number = AGENT_STATE_MAX,
): StateResult<{ text: string }> {
  if (agent === 'pi') {
    if (overCap(text, maxBytes)) return fail(stateTooLarge(maxBytes));
    const rows = rowsOf(text);
    if (rows === null) return fail(unreadableLine());
    if (rows[0]?.['type'] !== 'session') return fail(unreadableLine());
    return { ok: true, text };
  }
  const file = new ClaudeFile();
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (!lines.every((line, at) => file.add(line, at, -1))) return fail(unreadableLine());
  const choice = file.choose(rewound);
  if (typeof choice === 'string') return fail(claudeProblem(choice));
  const kept = [...choice.lines].map(([at, change]) => lineOf(lines[at]!, change));
  const added = choice.added.map((row) => JSON.stringify(row));
  const out = `${[...kept, ...added].join('\n')}\n`;
  return overCap(out, maxBytes) ? fail(stateTooLarge(maxBytes)) : { ok: true, text: out };
}

/** What counts is what is sent, not the size of the agent's file. */
export const stateTooLarge = (maxBytes: number): string =>
  fmt(_('This chat is too long for another device: at most {size} can be sent. It can go on where it is.'), {
    size: diskText(maxBytes),
  });

export const unreadableLine = (): string =>
  _(
    'A line in the agent’s file of this chat is damaged, so the chat cannot be moved. It can go on where it is.',
  );

/** What the person reads when a Claude Code file cannot go. */
export function claudeProblem(problem: ClaudeProblem): string {
  if (problem === 'empty')
    return _('The agent’s file of this chat holds no conversation yet. Send a message first.');
  return _(
    'The chat was reset, and Lotsman cannot tell which messages were removed then, so it does not copy the chat. It can go on where it is.',
  );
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
  maxBytes: number = AGENT_STATE_MAX,
): StateResult<{ dir: string; name: string; text: string }> {
  if (!plainFolder(cwd)) return fail('the working folder on this device is not a plain absolute path');
  if (overCap(text, maxBytes)) return fail(stateTooLarge(maxBytes));
  const rows = rowsOf(text);
  if (rows === null || rows.length === 0) return fail(unreadableLine());
  if (agent === 'pi') {
    const header = rows[0]!;
    const id = header['id'];
    const at = header['timestamp'];
    if (header['type'] !== 'session' || typeof id !== 'string' || typeof at !== 'string')
      return fail('the Pi session file does not start with its header');
    if (!safeId(id)) return fail('the Pi session id is not a plain id');
    // The file is filed under the id it names: that must be the session it was asked for.
    if (sessionId !== undefined && id !== sessionId)
      return fail('the Pi session file belongs to another session');
    // The name is built from the timestamp, so it must be one: a hostile header must not make a path.
    if (!PI_TIMESTAMP.test(at)) return fail('the Pi session file has no valid start time');
    rows[0] = { ...header, cwd };
    return {
      ok: true,
      dir: agentStateDir('pi', cwd),
      name: agentStateName('pi', id, at),
      text: textOf(rows),
    };
  }
  if (sessionId === undefined || !safeId(sessionId)) return fail('the session id is not a plain id');
  if (rows.some((row) => row['sessionId'] !== undefined && row['sessionId'] !== sessionId))
    return fail('the Claude Code session file belongs to another session');
  const moved = rows.map((row) => (typeof row['cwd'] === 'string' ? { ...row, cwd } : row));
  return {
    ok: true,
    dir: agentStateDir('claude', cwd),
    name: agentStateName('claude', sessionId),
    text: textOf(moved),
  };
}
