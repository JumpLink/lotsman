/**
 * Claude Code's file of a session, line by line: what of it may leave the folder it is in (ADR 0040), and which
 * part when it is very long (ADR 0056). Pure: the caller hands over the lines and writes what comes out.
 *
 * **Two passes, so the size of the file does not matter.** The first one hands every line to `add`, which keeps
 * who follows whom and how large the line will be, and not its words. `choose` then says which lines go, and the
 * second pass hands those to `lineOf`. A file of 800 MB is read in the memory its index needs.
 *
 * **What may not cross** (ADR 0031: logins never travel): see `agent-state.ts`. Both lists here are allowlists.
 */

/**
 * What of a Claude Code file is the conversation, by `type`. `attachment` is not: its lines carry the
 * organisation (`credential_org`), the system prompt and the tool list (`prompt_snapshot`), the
 * environment, settings and hook output. A `system` line only as the marker of a compaction, because the
 * others carry hook commands. An `assistant` line that reports a refusal of the API ("You've hit your limit")
 * is the agent's own remark: it is kept from the model by a key that does not cross. Anything else is not copied, and neither is a line type a newer version adds.
 */
function claudeKeeps(row: Line): boolean {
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
 * is needed to continue, and none of it crosses. `compactMetadata` crosses in part (`Compaction`).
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

type Line = Record<string, unknown>;

/** What of `compactMetadata` crosses. The rest names organisations (`preCompactOrganizations`) and tools. */
const COMPACT_KEYS = ['trigger', 'preTokens', 'postTokens', 'durationMs'] as const;

/**
 * The messages a compaction kept, word for word, beside its summary. They stand **before** its marker in the
 * file, and only this says that they go on: without it the agent loads the summary alone. Claude Code ignores
 * the whole list when one message of it is missing, so it may only name what crosses.
 */
interface Compaction {
  readonly rest: Line;
  readonly anchor: string | null;
  /** `preservedMessages`, which newer versions write; `null` when there is only the segment. */
  readonly uuids: readonly string[] | null;
  /** `preservedSegment`: the first and the last of them. */
  readonly head: string | null;
  readonly tail: string | null;
}

/** One line of the file without its words. */
interface Row {
  /** Where the caller finds the line again. */
  readonly at: number;
  /** Size of the line as it leaves, 0 for one that stays. */
  readonly bytes: number;
  readonly type: string;
  readonly uuid: string | null;
  readonly parentUuid: string | null;
  readonly logicalParentUuid: string | null;
  readonly leafUuid: string | null;
  readonly sessionId: unknown;
  readonly side: boolean;
  readonly prompt: boolean;
  readonly compaction: Compaction | null;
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

/** Which lines of a file go, and how they are joined. */
export interface ClaudeChoice {
  /** The lines by their place in the file, with the keys that change. */
  readonly lines: ReadonlyMap<number, Line>;
  /** Lines the file does not have, after all others. */
  readonly added: readonly Line[];
  /** What it comes to, to a few bytes a line. */
  readonly bytes: number;
  /** Older parts stayed behind: what the agent had replaced by a summary. */
  readonly cut: boolean;
  /** Every session id the lines name. */
  readonly sessions: ReadonlySet<unknown>;
  /** The messages among them, each with its place in the file. */
  readonly messages: ReadonlyMap<string, number>;
}

const textOr = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const lineOr = (value: unknown): Line | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Line) : null;

function parsed(text: string): Line | null {
  try {
    return lineOr(JSON.parse(text));
  } catch {
    return null;
  }
}

/** How large a line is when it goes. `plain`: every character of it is one byte, so nothing has to be encoded. */
function sizeOf(line: Line, plain: boolean): number {
  let size = 2;
  for (const key in line) {
    if (!CLAUDE_KEYS.has(key) || line[key] === undefined) continue;
    const value = JSON.stringify(line[key]);
    size += key.length + 4 + (plain ? value.length : new TextEncoder().encode(value).length);
  }
  return size;
}

const keysOf = (row: Line): Line =>
  Object.fromEntries(Object.entries(row).filter(([key]) => CLAUDE_KEYS.has(key)));

function compactionOf(row: Line): Compaction | null {
  const data = lineOr(row['compactMetadata']);
  if (row['type'] !== 'system' || row['subtype'] !== 'compact_boundary' || data === null) return null;
  const messages = lineOr(data['preservedMessages']);
  const segment = lineOr(data['preservedSegment']);
  const uuids = messages?.['uuids'];
  return {
    rest: Object.fromEntries(COMPACT_KEYS.filter((key) => key in data).map((key) => [key, data[key]])),
    anchor: textOr(messages?.['anchorUuid']) ?? textOr(segment?.['anchorUuid']),
    uuids: Array.isArray(uuids) ? uuids.filter((id): id is string => typeof id === 'string') : null,
    head: textOr(segment?.['headUuid']),
    tail: textOr(segment?.['tailUuid']),
  };
}

const parentOf = (row: Row): string | null => row.parentUuid ?? row.logicalParentUuid;

/** A message of the main conversation. */
const isMessage = (row: Row): boolean => (row.type === 'user' || row.type === 'assistant') && !row.side;

/** What a person sent, not the answer of a tool: a rewind always goes back to before one of these. */
function isPrompt(row: Line): boolean {
  if (row['type'] !== 'user' || row['isSidechain'] === true) return false;
  const content = lineOr(row['message'])?.['content'];
  return !(Array.isArray(content) && content.some((part) => lineOr(part)?.['type'] === 'tool_result'));
}

/**
 * `rows` with a message whose parent is not in the file put behind the message before it. Files moved by a
 * Lotsman up to 0.8.0 have such gaps, one per turn (`relinked`): a walk up the parents would end at the first
 * one, and the turns before it would be lost with the next rewind.
 *
 * Claude Code itself can name a message before a compaction that it never wrote. The last one the compaction
 * kept is the same place then.
 */
function withoutGaps(rows: readonly Row[]): Row[] {
  const known = new Map(rows.map((row, index) => [row.uuid, index]));
  let before: string | null = null;
  return rows.map((row, index) => {
    const { compaction, logicalParentUuid: logical } = row;
    if (compaction !== null && logical !== null && !known.has(logical)) {
      const tail = compaction.tail ?? compaction.uuids?.at(-1) ?? null;
      return (known.get(tail) ?? index) < index ? { ...row, logicalParentUuid: tail } : row;
    }
    if (!isMessage(row)) return row;
    const parent = parentOf(row);
    const gap = parent !== null && !known.has(parent) && before !== null;
    const whole = gap ? { ...row, parentUuid: before } : row;
    before = row.uuid;
    return whole;
  });
}

const byUuid = (rows: readonly Row[]): Map<string, Row> =>
  new Map(rows.flatMap((row) => (row.uuid === null ? [] : [[row.uuid, row] as const])));

/** `from` and everything it follows, up to the start or to where a parent is missing. */
function lineUp(from: string | null, rows: ReadonlyMap<string, Row>): Row[] {
  const line = new Set<Row>();
  for (let at = from; at !== null;) {
    const row = rows.get(at);
    if (!row || line.has(row)) break;
    line.add(row);
    at = parentOf(row);
  }
  return [...line];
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
function keptAfterRewind(rows: readonly Row[], mark: RewindMark): { rows: Row[]; last: Row | null } | null {
  const byId = byUuid(rows);
  const droppedAt = rows.findIndex((row) => row.uuid === mark.droppedPromptUuid);
  if (droppedAt < 0 || !byId.has(mark.resumeSessionAt)) return null;

  const dropped = new Set<string | null>([mark.droppedPromptUuid]);
  let newest = mark.resumeSessionAt;
  for (const row of rows.slice(droppedAt + 1)) {
    if (row.uuid === null) continue;
    const parent = parentOf(row);
    if (parent !== null && dropped.has(parent)) dropped.add(row.uuid);
    else if (isMessage(row)) newest = row.uuid;
  }

  const line = lineUp(newest, byId);
  const kept = new Set(line.map((row) => row.uuid));
  const left = rows.filter((row) => {
    if (row.type === 'last-prompt') return false;
    if (row.uuid === null || kept.has(row.uuid)) return true;
    const parent = parentOf(row);
    if (row.prompt || parent === null || !kept.has(parent)) return false;
    kept.add(row.uuid);
    return true;
  });
  // The place itself may be a row that is not exported.
  return { rows: left, last: line.find(isMessage) ?? null };
}

/** The messages a compaction kept, oldest first. An older version names only the first and the last. */
function preservedBy(row: Row, rows: ReadonlyMap<string, Row>): string[] {
  const { uuids, head, tail } = row.compaction ?? {};
  if (uuids) return uuids.filter((id) => rows.has(id));
  if (!head || !tail) return [];
  const line = lineUp(tail, rows).map(({ uuid }) => uuid!);
  const first = line.indexOf(head);
  return first < 0 ? [] : line.slice(0, first + 1).reverse();
}

/**
 * `out`, the rows that may go, from the oldest compaction on with which they stay below `budget`, and at least
 * from the last one on.
 *
 * **Only at a compaction the conversation goes through.** What was before it reaches the model as its summary
 * and as the messages it kept, and those come along. The place where the agent goes on decides, not the order
 * of the file: after a rewind to before a compaction that one is on a dead branch, and a cut there would
 * lose the conversation. `null`: it goes through none, and there is no such place.
 */
function newestSections(
  out: readonly Row[],
  goesOnAt: string | null,
  rows: ReadonlyMap<string, Row>,
  budget: number,
): Row[] | null {
  const places = new Map(out.map((row, index) => [row.uuid, index]));
  /** What goes from `out[index]` on. */
  const sizes = new Array<number>(out.length + 1).fill(0);
  for (let index = out.length - 1; index >= 0; index -= 1)
    sizes[index] = sizes[index + 1]! + out[index]!.bytes;

  let found: { readonly from: number; readonly kept: ReadonlySet<number> } | null = null;
  const preserved = new Set<number>();
  for (const row of lineUp(goesOnAt, rows)) {
    if (row.type !== 'system' || row.side) continue;
    const from = places.get(row.uuid);
    if (from === undefined) continue;
    for (const id of preservedBy(row, rows)) {
      const place = places.get(id);
      if (place !== undefined) preserved.add(place);
    }
    const kept = new Set([...preserved].filter((place) => place < from));
    const size = [...kept].reduce((sum, place) => sum + out[place]!.bytes, sizes[from]!);
    if (found !== null && size > budget) break;
    found = { from, kept };
  }
  if (found === null) return null;
  const { from, kept } = found;
  // The title is written when it changes, so the newest one may be from long before.
  const titled = out.map((row) => row.type).lastIndexOf('ai-title');
  return out.filter((_row, index) => index >= from || kept.has(index) || index === titled);
}

/** For every row that goes, the next one above it that goes too, or `null` at the start. */
function nextAbove(
  kept: readonly Row[],
  rows: ReadonlyMap<string, Row>,
): (id: string | null) => string | null {
  const there = new Set(kept.map((row) => row.uuid));
  return (id) => {
    const seen = new Set<string>();
    let at = id;
    while (at !== null && !there.has(at)) {
      const row: Row | undefined = rows.get(at);
      if (!row || seen.has(at)) return null;
      seen.add(at);
      at = parentOf(row);
    }
    return at;
  };
}

/** `compactMetadata` as it goes: what the compaction kept, of what is there. */
function metadataOf(row: Row, kept: ReadonlySet<string | null>, rows: ReadonlyMap<string, Row>): Line {
  const { rest, anchor, uuids: listed } = row.compaction!;
  const uuids = preservedBy(row, rows).filter((id) => kept.has(id));
  if (uuids.length === 0 || anchor === null || !kept.has(anchor)) return rest;
  return {
    ...rest,
    preservedSegment: { headUuid: uuids[0], anchorUuid: anchor, tailUuid: uuids.at(-1) },
    ...(listed === null ? {} : { preservedMessages: { anchorUuid: anchor, uuids } }),
  };
}

/** Why a file cannot go. The words are the caller's. */
export type ClaudeProblem = 'rewind' | 'empty';

export class ClaudeFile {
  readonly #rows: Row[] = [];
  readonly #messages = new Set<string>();
  readonly #ids = new Map<string, string>();

  /** One string for an id, however many lines name it. The rest of a line is gone after `add`. */
  #idOf(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const known = this.#ids.get(value);
    if (known !== undefined) return known;
    this.#ids.set(value, value);
    return value;
  }

  /** Take the line at `at`, `size` bytes of the file; `false` when it is not one of a session file. */
  add(text: string, at: number, size: number): boolean {
    const line = parsed(text);
    if (line === null) return false;
    const uuid = this.#idOf(line['uuid']);
    const goes = claudeKeeps(line);
    const type = textOr(line['type']) ?? '';
    if (uuid !== null && (type === 'user' || type === 'assistant')) this.#messages.add(uuid);
    // A line nobody follows and that stays behind is not needed again.
    if (!goes && uuid === null) return true;
    const bytes = goes ? sizeOf(line, text.length === size) : 0;
    this.#rows.push({
      at,
      bytes,
      type,
      uuid,
      parentUuid: this.#idOf(line['parentUuid']),
      logicalParentUuid: this.#idOf(line['logicalParentUuid']),
      leafUuid: this.#idOf(line['leafUuid']),
      sessionId: this.#idOf(line['sessionId']) ?? line['sessionId'],
      side: line['isSidechain'] === true,
      prompt: isPrompt(line),
      compaction: compactionOf(line),
    });
    return true;
  }

  /** The ids of all messages in the file, dropped turns included. */
  get messages(): ReadonlySet<string> {
    return this.#messages;
  }

  /** The first compaction in the file. A copy that was cut starts with it. */
  get firstCompaction(): string | null {
    return this.#rows.find((row) => row.type === 'system' && row.bytes > 0)?.uuid ?? null;
  }

  /**
   * What goes. `rewound` is the session's last rewind, whose dropped turns stay behind. With a `budget` in
   * bytes, a longer conversation goes without its oldest parts (`newestSections`); it may still be larger.
   */
  choose(rewound: RewindMark | null = null, budget: number | null = null): ClaudeChoice | ClaudeProblem {
    const steps = this.choosing(rewound, budget);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /** `choose` in steps, for a caller that has other work: 100,000 lines are 80 ms at once. */
  *choosing(
    rewound: RewindMark | null = null,
    budget: number | null = null,
  ): Generator<undefined, ClaudeChoice | ClaudeProblem, undefined> {
    const whole = withoutGaps(this.#rows);
    yield;
    const live = rewound ? keptAfterRewind(whole, rewound) : { rows: whole, last: null };
    if (live === null) return 'rewind';
    yield;
    const rows = byUuid(whole);
    yield;
    const all = live.rows.filter((row) => row.bytes > 0);
    const sumOf = (some: readonly Row[]): number => some.reduce((sum, row) => sum + row.bytes, 0);
    let kept = all;
    if (budget !== null && sumOf(all) > budget) {
      // Claude Code goes on from the place its last `last-prompt` names, else from the newest message.
      const names = (row: Row): boolean => row.leafUuid !== null && rows.has(row.leafUuid);
      const last = all.filter((row) => isMessage(row) || (row.type === 'last-prompt' && names(row))).at(-1);
      const place = live.last?.uuid ?? last?.leafUuid ?? last?.uuid ?? null;
      kept = newestSections(all, place, rows, budget) ?? all;
    }
    yield;
    const above = nextAbove(kept, rows);
    yield;
    const there = new Set(kept.map((row) => row.uuid));
    const lines = new Map<number, Line>();
    for (const row of kept) {
      if (lines.size % 5000 === 4999) yield;
      const change: Line = {};
      for (const key of ['parentUuid', 'logicalParentUuid', 'leafUuid'] as const)
        if (row[key] !== null) change[key] = above(row[key]);
      if (row.compaction !== null) change['compactMetadata'] = metadataOf(row, there, rows);
      // It names a place that did not come along.
      if (row.type === 'last-prompt' && row.leafUuid !== null && change['leafUuid'] === null) continue;
      lines.set(row.at, change);
    }
    if (lines.size === 0) return 'empty';
    yield;
    const { last } = live;
    return {
      lines,
      added: last ? [{ type: 'last-prompt', leafUuid: above(last.uuid), sessionId: last.sessionId }] : [],
      bytes: sumOf(kept),
      cut: kept.length < all.length,
      sessions: new Set(kept.map((row) => row.sessionId).filter((id) => id !== undefined)),
      messages: new Map(
        kept.flatMap(({ type, uuid, at }) =>
          uuid !== null && (type === 'user' || type === 'assistant') ? [[uuid, at] as const] : [],
        ),
      ),
    };
  }

  /** The place of the line with this id, `null` when it is not in the file. */
  placeOf(uuid: string): number | null {
    return this.#rows.find((row) => row.uuid === uuid)?.at ?? null;
  }
}

/**
 * The line `text` as it goes, with the keys of `change` in it, or `null` when it cannot be read. With `cwd` the
 * folder it names is that one.
 */
export function lineOf(text: string, change: Line, cwd?: string): string | null {
  const line = parsed(text);
  if (line === null) return null;
  const moved = cwd !== undefined && typeof line['cwd'] === 'string' ? { cwd } : {};
  return JSON.stringify({ ...keysOf(line), ...change, ...moved });
}
