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
 * others carry hook commands. An `assistant` line that reports a refusal of the API ("You've hit your limit")
 * is the agent's own remark: it is kept from the model by a key that does not cross. Anything else is not copied, and neither is a line type a newer version adds.
 */
function claudeKeeps(row: Record<string, unknown>): boolean {
  switch (row['type']) {
    case 'assistant':
      return row['isApiErrorMessage'] !== true;
    case 'user':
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

type Row = Record<string, unknown>;

const parentOf = (row: Row): unknown => row['parentUuid'] ?? row['logicalParentUuid'];

/** A message of the main conversation. */
const isMessage = (row: Row): boolean =>
  (row['type'] === 'user' || row['type'] === 'assistant') && row['isSidechain'] !== true;

/** What a person sent, not the answer of a tool: a rewind always goes back to before one of these. */
function isPrompt(row: Row): boolean {
  if (row['type'] !== 'user' || row['isSidechain'] === true) return false;
  const content = (row['message'] as { content?: unknown } | undefined)?.content;
  return !(
    Array.isArray(content) &&
    content.some((part) => (part as { type?: unknown } | null)?.type === 'tool_result')
  );
}

/**
 * `rows` with a message whose parent is not in the file put behind the message before it. Files moved by a
 * Lotsman up to 0.8.0 have such gaps, one per turn (`relinked`): a walk up the parents would end at the first
 * one, and the turns before it would be lost with the next rewind.
 */
function withoutGaps(rows: readonly Row[]): Row[] {
  const known = new Set<unknown>(rows.map((row) => row['uuid']));
  let before: unknown = null;
  return rows.map((row) => {
    if (!isMessage(row)) return row;
    const parent = parentOf(row);
    const gap = typeof parent === 'string' && !known.has(parent) && before !== null;
    const whole = gap ? { ...row, parentUuid: before } : row;
    before = row['uuid'];
    return whole;
  });
}

/** `kept`, with whatever pointed at a row of `rows` that stays behind pointing at the next one above it. */
function relinked(kept: readonly Row[], rows: readonly Row[]): Row[] {
  const parents = new Map<unknown, unknown>();
  for (const row of rows)
    if (typeof row['uuid'] === 'string') parents.set(row['uuid'], parentOf(row) ?? null);
  const there = new Set<unknown>(kept.map((row) => row['uuid']));
  const above = (id: unknown): unknown => {
    const seen = new Set<unknown>();
    let at = id;
    while (typeof at === 'string' && !there.has(at) && parents.has(at) && !seen.has(at)) {
      seen.add(at);
      at = parents.get(at);
    }
    return at;
  };
  return kept.map((row) => {
    const links = ['parentUuid', 'logicalParentUuid', 'leafUuid'].filter(
      (key) => typeof row[key] === 'string',
    );
    const moved = links.filter((key) => above(row[key]) !== row[key]);
    return moved.length === 0
      ? row
      : { ...row, ...Object.fromEntries(moved.map((key) => [key, above(row[key])])) };
  });
}

/**
 * The conversation that goes on after a rewind, or `null` when the mark does not fit the file. Claude Code
 * keeps dropped turns in the file as branches, and only the mark on this device says not to follow the last
 * one, so none of them may travel.
 *
 * Built from what is kept, because the mark names one branch and an earlier rewind may have left another at
 * the same place. A row is written after its parent, and what the person sent after the last rewind after
 * the message it dropped: so the newest message behind that one, and not below it, is where the
 * conversation is, and without one it is where the agent goes on from. Its line of parents stays, and what
 * hangs on that line, except from another prompt on. The `last-prompt` rows name the place to go on from,
 * and an adapter process writes an outdated one until it exits, so they are replaced. `rows` is the whole
 * file, since the line runs through rows that are not exported.
 */
function keptAfterRewind(rows: readonly Row[], mark: RewindMark): Row[] | null {
  const byId = new Map<unknown, Row>();
  for (const row of rows) if (typeof row['uuid'] === 'string') byId.set(row['uuid'], row);
  const droppedAt = rows.findIndex((row) => row['uuid'] === mark.droppedPromptUuid);
  if (droppedAt < 0 || !byId.has(mark.resumeSessionAt)) return null;

  const dropped = new Set<unknown>([mark.droppedPromptUuid]);
  let newest: unknown = mark.resumeSessionAt;
  for (const row of rows.slice(droppedAt + 1)) {
    if (typeof row['uuid'] !== 'string') continue;
    if (dropped.has(parentOf(row))) dropped.add(row['uuid']);
    else if (isMessage(row)) newest = row['uuid'];
  }

  const kept = new Set<unknown>();
  let last: Row | null = null;
  for (let row = byId.get(newest); row && !kept.has(row['uuid']); row = byId.get(parentOf(row))) {
    kept.add(row['uuid']);
    // The place itself may be a row that is not exported.
    if (last === null && isMessage(row)) last = row;
  }
  const out = rows.filter((row) => {
    if (row['type'] === 'last-prompt') return false;
    if (typeof row['uuid'] !== 'string' || kept.has(row['uuid'])) return true;
    if (isPrompt(row) || !kept.has(parentOf(row))) return false;
    kept.add(row['uuid']);
    return true;
  });
  if (last) out.push({ type: 'last-prompt', leafUuid: last['uuid'], sessionId: last['sessionId'] });
  return out;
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
  if (overCap(text, maxBytes)) return fail('the agent’s session file is too large to move');
  const rows = rowsOf(text);
  if (rows === null) return fail('the agent’s session file has a line that is not JSON');
  if (agent === 'pi') {
    if (rows[0]?.['type'] !== 'session') return fail('the Pi session file does not start with its header');
    return { ok: true, text };
  }
  const whole = withoutGaps(rows);
  const live = rewound ? keptAfterRewind(whole, rewound) : whole;
  if (live === null) return fail('the chat was reset, and what was dropped then could not be told apart');
  const kept = relinked(live.filter(claudeKeeps), whole).map(keysOf);
  if (kept.length === 0) return fail('the Claude Code session file holds no conversation');
  return { ok: true, text: textOf(kept) };
}

/** The ids of the messages in a Claude Code file, dropped turns included; `null` when it cannot be read. */
export function claudeMessageIds(text: string): ReadonlySet<string> | null {
  const rows = rowsOf(text);
  if (rows === null) return null;
  const ids = rows.filter((row) => row['type'] === 'user' || row['type'] === 'assistant');
  return new Set(ids.flatMap(({ uuid }) => (typeof uuid === 'string' ? [uuid] : [])));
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
  if (overCap(text, maxBytes)) return fail('the agent’s session file is too large to move');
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
