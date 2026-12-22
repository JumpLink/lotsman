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

/**
 * What of a Claude Code file is the conversation, by `type`. `attachment` is not: its lines carry the
 * organisation (`credential_org`), the system prompt and the tool list (`prompt_snapshot`), the
 * environment, settings and hook output. A `system` line only as the marker of a compaction, because the
 * others carry hook commands. Anything else is not copied, and neither is a line type a newer version adds.
 */
function claudeKeeps(row: Record<string, unknown>): boolean {
  switch (row['type']) {
    case 'user':
    case 'assistant':
    case 'ai-title':
    case 'last-prompt':
      return true;
    case 'system':
      return row['subtype'] === 'compact_boundary';
    default:
      return false;
  }
}

/**
 * The keys of a kept line that are the conversation. A `user` line also carries `toolUseResult` (a second
 * copy of a tool's output), `permissionMode`, `entrypoint`, a classifier's context and more; none of that
 * is needed to continue, and none of it crosses.
 */
const CLAUDE_KEYS: ReadonlySet<string> = new Set([
  'type',
  'uuid',
  'parentUuid',
  'logicalParentUuid',
  'isSidechain',
  'timestamp',
  'sessionId',
  'cwd',
  'message',
  'subtype',
  'content',
  'isMeta',
  'isCompactSummary',
  'aiTitle',
  'lastPrompt',
  'leafUuid',
]);

const keysOf = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).filter(([key]) => CLAUDE_KEYS.has(key)));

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
function overCap(text: string): boolean {
  if (text.length > AGENT_STATE_MAX) return true;
  if (text.length * 3 <= AGENT_STATE_MAX) return false;
  return new TextEncoder().encode(text).length > AGENT_STATE_MAX;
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

/** The last rewind of a Claude Code session, as its adapter keeps it beside the session file (ADR 0044). */
export interface RewindMark {
  readonly resumeSessionAt: string;
  readonly droppedPromptUuid: string;
}

/** The adapter's `rewind.json`, or `null` when it is not one. */
export function parseRewindMark(text: string): RewindMark | null {
  try {
    const { resumeSessionAt, droppedPromptUuid } = JSON.parse(text) as Partial<RewindMark>;
    if (typeof resumeSessionAt === 'string' && typeof droppedPromptUuid === 'string')
      return { resumeSessionAt, droppedPromptUuid };
  } catch {
    // Not JSON: no mark, and the caller refuses.
  }
  return null;
}

/**
 * The rows without the turns a rewind dropped. Claude Code keeps those in the file as a branch, and only
 * the adapter's mark on this device says not to follow it, so they must not travel. Every row that
 * descends from the dropped message goes, and with them the `last-prompt` rows: they name the place to go
 * on from, and an adapter process writes an outdated one until it exits. `rows` is the whole file, since
 * the chain runs through rows that are not exported.
 */
function withoutRewound(
  rows: readonly Record<string, unknown>[],
  mark: RewindMark,
): Record<string, unknown>[] {
  const dropped = new Set<unknown>([mark.droppedPromptUuid]);
  return rows.filter((row) => {
    if (row['type'] === 'last-prompt') return false;
    if (typeof row['uuid'] !== 'string') return true;
    const parent = row['parentUuid'] ?? row['logicalParentUuid'];
    if (!dropped.has(row['uuid']) && !dropped.has(parent)) return true;
    dropped.add(row['uuid']);
    return false;
  });
}

/** The row that says where the conversation goes on: its newest message. */
function lastPromptRow(rows: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if ((row['type'] !== 'user' && row['type'] !== 'assistant') || row['isSidechain'] === true) continue;
    if (typeof row['uuid'] !== 'string') continue;
    return [{ type: 'last-prompt', leafUuid: row['uuid'], sessionId: row['sessionId'] }];
  }
  return [];
}

/**
 * What leaves this device: the file's text, filtered, or why it cannot go. `rewound` is the session's last
 * rewind, whose dropped turns stay behind.
 */
export function exportAgentState(
  agent: StateAgent,
  text: string,
  rewound: RewindMark | null = null,
): StateResult<{ text: string }> {
  if (overCap(text)) return fail('the agent’s session file is too large to move');
  const rows = rowsOf(text);
  if (rows === null) return fail('the agent’s session file has a line that is not JSON');
  if (agent === 'pi') {
    if (rows[0]?.['type'] !== 'session') return fail('the Pi session file does not start with its header');
    return { ok: true, text };
  }
  const kept = (rewound ? withoutRewound(rows, rewound) : rows).filter(claudeKeeps).map(keysOf);
  if (rewound) kept.push(...lastPromptRow(kept));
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
  if (!plainFolder(cwd)) return fail('the working folder on this device is not a plain absolute path');
  if (overCap(text)) return fail('the agent’s session file is too large to move');
  const rows = rowsOf(text);
  if (rows === null || rows.length === 0) return fail('the agent’s session file could not be read');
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
