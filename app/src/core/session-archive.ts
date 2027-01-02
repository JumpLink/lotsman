/**
 * The archive as a surface shows it (ADR 0055): which rows are put away, which device has to be asked to
 * change one, what a search finds, and which sessions nobody touched for a while.
 *
 * Pure, no `gi://`. The rows are the list's own (`mergeRows`): a session of another device is keyed
 * `remote:<device>:<id>`, and `RemoteRows.of` knows its device.
 */

import { PARENT_ON_READER } from '@lotsman/core';
import {
  archivedIds,
  byRecency,
  isAgentChild,
  isFavourite,
  labelOf,
  type SessionRecord,
} from '@lotsman/session';

import { underRemote, type RemoteRows } from './remote-rows.ts';
import { nestTree } from './session-groups.ts';
import { descendantsOf } from './tree-collapse.ts';

/**
 * The rows that are put away. Each device decides for its own sessions, so a session another device runs for
 * an archived one here stays in the list until its own device archived it. `asked`: what the person just
 * asked for and no device has answered yet.
 */
export function awayRows(
  local: readonly SessionRecord[],
  remote: RemoteRows,
  asked: ReadonlyMap<string, boolean> = new Map(),
): Set<string> {
  const away = archivedIds(local);
  for (const { id } of remote.records) if (remote.of(id)?.archived) away.add(id);
  for (const [id, archived] of asked) {
    if (archived) away.add(id);
    else away.delete(id);
  }
  return away;
}

/** The rows that are favourites (ADR 0067), as the device of each says. One that is put away is none. */
export function favouriteRows(
  local: readonly SessionRecord[],
  remote: RemoteRows,
  away: ReadonlySet<string>,
): Set<string> {
  const ids = [
    ...local.filter(isFavourite).map(({ id }) => id),
    // One that a session started stands below that one, whatever its device says.
    ...remote.records
      .filter(({ id, parent }) => parent === undefined && remote.of(id)?.favourite)
      .map(({ id }) => id),
  ];
  return new Set(ids.filter((id) => !away.has(id)));
}

/** One call to one device's host; `device` is `null` for this one. */
export interface ShelfTarget {
  readonly device: string | null;
  readonly name: string;
  readonly ids: readonly string[];
  /** The rows of `ids`, in the same order. */
  readonly keys: readonly string[];
}

export interface ShelfTargets {
  readonly calls: readonly ShelfTarget[];
  /** The devices that hold one of them too and cannot be asked: offline, or not allowed. */
  readonly unreachable: readonly string[];
}

/**
 * Whom to ask for `keys`. `below` adds what they started: `'devices'` only what runs on another device than
 * the session that started it (each host takes its own children along), `'all'` every one of them.
 *
 * A session that moved (ADR 0040) has a copy on the device it left, under the same id. It goes the same way,
 * or a deleted session would come back into the list as that copy. Only a copy whose own record says that it
 * went to that very device: ids are each device's own to choose, so the same id alone proves nothing, and a
 * paired device must not be able to name a session of this one.
 */
export function shelfTargets(
  keys: readonly string[],
  local: readonly SessionRecord[],
  remote: RemoteRows,
  below: 'none' | 'devices' | 'all',
): ShelfTargets {
  const rows = [...underRemote(local), ...remote.records];
  const wanted = new Set(keys);
  if (below !== 'none') {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const under = descendantsOf(nestTree(rows));
    const deviceOf = (id: string): string | null => remote.of(id)?.device ?? null;
    for (const key of keys)
      for (const id of under.get(key) ?? []) {
        const row = byId.get(id)!;
        if (isAgentChild(row)) continue;
        if (below === 'all' || deviceOf(id) !== deviceOf(row.parent!)) wanted.add(id);
      }
  }
  const sessionOf = (id: string): string => remote.of(id)?.sessionId ?? id;
  // `PARENT_ON_READER` is how `RemoteRows` names this device.
  const placeOf = (id: string, device = remote.of(id)?.device ?? PARENT_ON_READER): string =>
    `${device}\u001f${sessionOf(id)}`;
  const places = new Set([...wanted].map((id) => placeOf(id)));
  const moved = rows.filter((row) => row.movedTo !== undefined && !wanted.has(row.id));
  // Again after each hit: a session can have moved more than once.
  for (let more = true; more;) {
    more = false;
    for (const { id, movedTo } of moved)
      if (!wanted.has(id) && places.has(placeOf(id, movedTo!.device))) {
        wanted.add(id);
        places.add(placeOf(id));
        more = true;
      }
  }
  const calls = new Map<string | null, { name: string; ids: string[]; keys: string[] }>();
  const unreachable = new Set<string>();
  for (const row of rows) {
    if (!wanted.has(row.id)) continue;
    const origin = remote.of(row.id);
    if (origin && !(origin.online && origin.mayArchive)) {
      unreachable.add(origin.name);
      continue;
    }
    const device = origin?.device ?? null;
    const call = calls.get(device) ?? { name: origin?.name ?? '', ids: [], keys: [] };
    call.ids.push(sessionOf(row.id));
    call.keys.push(row.id);
    calls.set(device, call);
  }
  return {
    calls: [...calls].map(([device, call]) => ({ device, ...call })),
    unreachable: [...unreachable],
  };
}

/** Lower case and without accents, so that "uber" finds "Über". */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The words of a search; none for a blank one. */
export function searchWords(query: string): string[] {
  return foldText(query)
    .split(/\s+/)
    .filter((word) => word !== '');
}

/** Whether every word is in what a row says of itself. */
export function rowMatches(
  record: SessionRecord,
  device: string | undefined,
  words: readonly string[],
): boolean {
  const said = foldText([labelOf(record), record.agent, record.cwd, device ?? ''].join('\n'));
  return words.every((word) => said.includes(word));
}

const SNIPPET_BEFORE = 24;
const SNIPPET_MAX = 160;

/**
 * The newest message of `record` that holds every word, cut to the place where the first one stands, or
 * `null`. What was written, not what the tools printed: a file an agent read would find every session.
 */
export function messageMatch(record: SessionRecord, words: readonly string[]): string | null {
  for (let index = record.turns.length - 1; index >= 0; index--) {
    const { kind, text } = record.turns[index]!;
    if (kind !== 'user' && kind !== 'agent') continue;
    const folded = foldText(text);
    if (words.length === 0 || !words.every((word) => folded.includes(word))) continue;
    // Folding can change the length, so the place is close, not exact: good enough to read around it.
    const at = Math.min(...words.map((word) => folded.indexOf(word)));
    const from = Math.max(0, at - SNIPPET_BEFORE);
    const cut = text
      .slice(from, from + SNIPPET_MAX)
      .replace(/\s+/g, ' ')
      .trim();
    return `${from > 0 ? '…' : ''}${cut}`;
  }
  return null;
}

/** A session with what it started, that nobody touched for a while. */
export interface Untouched {
  readonly record: SessionRecord;
  /** How many sessions go with it; its agent's own subagents are not counted. */
  readonly below: number;
  /** When anything in it last moved. */
  readonly updatedAt: string;
}

/**
 * The sessions of `rows` (those in the list) nothing moved in since `before`, longest untouched last.
 * `stays`: those that are not offered, with everything around them, because they work, wait, or are the
 * main session. A session whose time cannot be read is not offered: how old it is, nobody knows.
 */
export function untouchedSince(
  rows: readonly SessionRecord[],
  before: Date,
  stays: (record: SessionRecord) => boolean,
): Untouched[] {
  const tree = nestTree([...rows].sort(byRecency));
  const under = descendantsOf(tree);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const limit = before.getTime();
  return tree.flatMap(({ record, depth }) => {
    if (depth > 0) return [];
    const all = [record, ...(under.get(record.id) ?? []).map((id) => byId.get(id)!)];
    if (all.some(stays)) return [];
    const times = all.map(({ updatedAt }) => Date.parse(updatedAt));
    if (!times.every((time) => time < limit)) return [];
    return [
      {
        record,
        below: all.filter((one) => one !== record && !isAgentChild(one)).length,
        updatedAt: new Date(Math.max(...times)).toISOString(),
      },
    ];
  });
}

/** The sessions `id` started, on any device, without its agent's own subagents. */
export function startedBy(id: string, rows: readonly SessionRecord[]): string[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (descendantsOf(nestTree(rows)).get(id) ?? []).filter((one) => !isAgentChild(byId.get(one)!));
}
