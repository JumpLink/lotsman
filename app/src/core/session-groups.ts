/**
 * Group session records for a sidebar list, under date headers.
 *
 * Pure on purpose: no clock is read here — `now` is a parameter — so a test can pin the calendar
 * and the module stays usable from a surface that already knows the time. It takes a flat list and
 * returns labelled sections; the rest of `app/src/core` owns state, this only buckets.
 *
 * Three decisions in here are deliberate and are the ones a reader is most likely to "fix" wrongly:
 *
 * **1. Local calendar days, not 24-hour windows.** A person reads "Yesterday" as the day before,
 * not as "up to 24 hours ago". At 23:59 the difference between the two readings is a whole day: the
 * rolling-window version calls last night's late session "Today" and this morning's early one
 * "Yesterday", which is the opposite of what happened. So the comparison is on
 * `getFullYear`/`getMonth`/`getDate` — the day the person is living in, per their own clock.
 * The difference is measured between two local midnights, which is why it is rounded and not
 * floored: a DST day is 23 or 25 hours, so a raw division lands on 0.958 or 1.042 and only rounding
 * tells 1 day from 2.
 *
 * **2. Fixed English strings, not `Intl`.** `toLocaleDateString` and `Intl.DateTimeFormat` would be
 * the idiomatic choice, and they would break the test suite in exactly the way that wastes an
 * afternoon: this file's tests run on GJS *and* Node, and the two do not carry the same locale data,
 * so a weekday name or a `HH:MM` differs per runtime and the failure looks like a logic bug. The
 * strings below are the contract, not a fallback.
 *
 * **3. Group, then flatten — never sort and then split.** `byRecency` compares the `updatedAt`
 * strings as text, and a record whose timestamp cannot be parsed (a hand-edited store, a truncated
 * write) is ordered by its garbage characters rather than by a time: the runtime's collation decides
 * whether it collides above the ISO strings or between them, and the two runtimes this suite runs
 * on do not have to agree. A sort-then-split implementation would then emit an `earlier` section,
 * then `today`, then a *second* `earlier`. Grouping first makes each bucket contiguous whatever the
 * sort does, so one section cannot reappear in the middle of the list.
 */

import { _, _p } from '../i18n.ts';
import { dayAndMonth } from '@lotsman/core';
import { byRecency, isAgentChild, type SessionHead, type SessionRecord } from '@lotsman/session';

export type SessionGroupLabel = 'today' | 'yesterday' | 'this-week' | 'earlier';

/** The order the sections are rendered in, oldest last. The sidebar's reading order, top to bottom. */
export const GROUP_ORDER: readonly SessionGroupLabel[] = ['today', 'yesterday', 'this-week', 'earlier'];

/** Header text per section. Translated at use, never at load. */
export const groupTitles = (): Readonly<Record<SessionGroupLabel, string>> => ({
  today: _('Today'),
  yesterday: _('Yesterday'),
  'this-week': _('This week'),
  earlier: _('Earlier'),
});

export interface SessionGroup {
  readonly label: SessionGroupLabel;
  readonly records: readonly SessionRecord[];
}

const MS_PER_DAY = 86_400_000;

/** Short weekday names, indexed by `getDay()` — 0 is Sunday, so the order is not the ISO order. */
const weekdays = (): readonly string[] => [
  _p('weekday', 'Sun'),
  _p('weekday', 'Mon'),
  _p('weekday', 'Tue'),
  _p('weekday', 'Wed'),
  _p('weekday', 'Thu'),
  _p('weekday', 'Fri'),
  _p('weekday', 'Sat'),
];

/**
 * Midnight at the start of the day the given instant falls in, in the local zone.
 *
 * A local constructor call (`new Date(y, m, d)`) rather than a UTC one: the day is the one the
 * person is in. `Date.UTC` with the local components would be shorter and immune to DST, but it
 * would also be a second, quieter definition of "the day", one place to keep right.
 */
function localMidnight(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

/** Calendar days from `then` to `now`: positive when `then` is older, negative when it is ahead. */
function dayDiff(now: Date, then: Date): number {
  // Rounded, not floored: a 23-hour day is 0.958 of 24 and a 25-hour day 1.042, and only the
  // rounding keeps a two-day gap from being reported as one across a spring-forward switch.
  return Math.round((localMidnight(now).getTime() - localMidnight(then).getTime()) / MS_PER_DAY);
}

/**
 * Which section a timestamp belongs to.
 *
 * An unparseable timestamp is `earlier` rather than a throw: a sidebar renders a list, and one
 * corrupt record must not take the whole list down with it. `earlier` is the section nobody is
 * looking at, which is where a record whose age is genuinely unknown belongs.
 */
export function groupOf(updatedAt: string, now: Date): SessionGroupLabel {
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return 'earlier';
  const diff = dayDiff(now, at);
  // A negative diff is clock skew, or a session store written by a machine whose time was wrong.
  // The record is not in the future as far as the person is concerned, it is *now* — and it must
  // not vanish into a section, so it stays in `today`, pinned to the top where they will see it.
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff <= 6) return 'this-week';
  return 'earlier';
}

/**
 * Split a list into its date sections, newest first within each.
 *
 * Buckets first, sort second (see the file header): each section is built by pushing into its own
 * array, so the sections come out contiguous by construction and the input is never sorted in place
 * — the store's array is shared state, and a sidebar render must not reorder it.
 */
export function groupByDate(records: readonly SessionRecord[], now: Date): SessionGroup[] {
  const buckets = new Map<SessionGroupLabel, SessionRecord[]>();
  for (const record of records) {
    const label = groupOf(record.updatedAt, now);
    const bucket = buckets.get(label);
    if (bucket) bucket.push(record);
    else buckets.set(label, [record]);
  }

  const groups: SessionGroup[] = [];
  for (const label of GROUP_ORDER) {
    const bucket = buckets.get(label);
    // An empty section is not rendered at all: a "Yesterday" header above a single entry is a
    // promise the list does not keep, and it moves the entries the person came for.
    if (bucket === undefined || bucket.length === 0) continue;
    groups.push({ label, records: [...bucket].sort(byRecency) });
  }
  return groups;
}

/**
 * The time at the end of a sidebar row: the time of day for today, a weekday for this week, a date
 * for anything older. Follows the section, because a row under "Today" needs no date and a row under
 * "Earlier" cannot use a weekday that is now three weeks old.
 *
 * Empty for an unparseable timestamp — an empty string is the one thing a row can carry that reads
 * as "no time to show" rather than as a wrong one.
 */
export function timeLabelOf(updatedAt: string, now: Date): string {
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return '';
  switch (groupOf(updatedAt, now)) {
    case 'today':
      return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
    case 'yesterday':
      return groupTitles().yesterday;
    case 'this-week':
      return weekdays()[at.getDay()];
    case 'earlier': {
      // A day and a short month, the way a conversation list says it; the year only once it is not
      // this one. It was an ISO date, which sorts well and reads like a log file. Local parts, not
      // `toISOString()`: that would be UTC, and a session from late last night would show tomorrow.
      // The catalogue's own names rather than `Intl`: GJS and Node do not carry the same locale data.
      const day = dayAndMonth(at);
      return at.getFullYear() === now.getFullYear() ? day : `${day} ${at.getFullYear()}`;
    }
  }
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

/** One row of the sidebar's session tree (ADR 0023). */
export interface TreeRow {
  readonly record: SessionRecord;
  /** 0 for a session the person started, 1 for its child, … */
  readonly depth: number;
  /** How many sessions in the list name this one as `parent`. */
  readonly children: number;
  /** The parent's record, for a row with `depth > 0`. */
  readonly parent: SessionRecord | null;
  /** The row that stands for the older ended subagents of `parent`: how many. It is no session. */
  readonly more?: number;
}

/**
 * `ordered` as a tree: each session right after its parent, children in the order given. A session
 * whose parent is not in the list is a root, so a deleted parent never hides its children. A cycle
 * (a hand-edited store) cannot loop: every record is placed once.
 */
export function nestTree(ordered: readonly SessionRecord[]): TreeRow[] {
  const byId = new Map(ordered.map((record) => [record.id, record]));
  const kids = new Map<string, SessionRecord[]>();
  for (const record of ordered) {
    const parent = record.parent;
    if (parent === undefined || parent === record.id || !byId.has(parent)) continue;
    const list = kids.get(parent) ?? [];
    list.push(record);
    kids.set(parent, list);
  }
  const placed = new Set<string>();
  const rows: TreeRow[] = [];
  const place = (record: SessionRecord, depth: number, parent: SessionRecord | null): void => {
    if (placed.has(record.id)) return;
    placed.add(record.id);
    const children = kids.get(record.id) ?? [];
    rows.push({ record, depth, children: children.length, parent });
    for (const child of children) place(child, depth + 1, record);
  };
  for (const record of ordered) {
    const parent = record.parent;
    const isChild = parent !== undefined && parent !== record.id && byId.has(parent);
    if (!isChild) place(record, 0, null);
  }
  // What a cycle left out: placed as roots, so nothing disappears.
  for (const record of ordered) place(record, 0, null);
  return rows;
}

/** How many ended subagents stay in a list under their parent (ADR 0051); a parent can start dozens a day. */
export const ENDED_SUBAGENTS_LISTED = 5;

/**
 * Which of `records` a list leaves out: per parent, the ended subagents past the newest few. `kept` says
 * which stay whatever their age: those that work, wait or are open. By parent, the ids left out.
 */
export function olderSubagents(
  records: readonly SessionHead[],
  kept: (id: string) => boolean,
): Map<string, Set<string>> {
  const byParent = new Map<string, SessionHead[]>();
  for (const record of records) {
    if (!isAgentChild(record) || kept(record.id)) continue;
    const list = byParent.get(record.parent!) ?? [];
    list.push(record);
    byParent.set(record.parent!, list);
  }
  const out = new Map<string, Set<string>>();
  for (const [parent, ended] of byParent) {
    if (ended.length <= ENDED_SUBAGENTS_LISTED) continue;
    const older = [...ended].sort(byRecency).slice(ENDED_SUBAGENTS_LISTED);
    out.set(parent, new Set(older.map((record) => record.id)));
  }
  return out;
}

const MORE = 'more:';

/**
 * The rows of `tree` a list builds: all of them, except the agents' subagents (ADR 0051). Those are built
 * once their parent is expanded, and of the ended ones only the newest, with a row for the rest, until `all`
 * names the parent. So a day with hundreds of subagents costs a list nothing until someone looks.
 */
export function builtRows(
  tree: readonly TreeRow[],
  is: {
    readonly expanded: (id: string) => boolean;
    /** Works, waits or is open: built whatever its age. */
    readonly kept: (id: string) => boolean;
    readonly all: (parent: string) => boolean;
  },
): TreeRow[] {
  const older = olderSubagents(
    tree.map((row) => row.record),
    is.kept,
  );
  const rows: TreeRow[] = [];
  const left = new Set<string>();
  // The parents whose subtree is being walked, for the row that ends it.
  const open: TreeRow[] = [];
  const close = (depth: number): void => {
    while (open.length > 0 && open[open.length - 1]!.depth >= depth) {
      const { record, depth: at } = open.pop()!;
      const more = older.get(record.id)?.size;
      if (!more || left.has(record.id) || !is.expanded(record.id) || is.all(record.id)) continue;
      const stand = { ...record, id: `${MORE}${record.id}`, turns: [] };
      rows.push({ record: stand, depth: at + 1, children: 0, parent: record, more });
    }
  };
  for (const row of tree) {
    close(row.depth);
    open.push(row);
    const { record, parent } = row;
    if (
      parent &&
      (left.has(parent.id) ||
        (isAgentChild(record) &&
          (!is.expanded(parent.id) || (!is.all(parent.id) && older.get(parent.id)?.has(record.id) === true))))
    )
      left.add(record.id);
    else rows.push(row);
  }
  close(0);
  return rows;
}

/**
 * A record the chat hands over (`onConversation`) was built by the agent session, which knows nothing
 * of the tree or of what the store learnt since: a chat re-attached to a running session replays the
 * record from the session's start, without a rename, the naming agent's title, the later turns or
 * `updatedAt`. Put over the list's copy, it would lift a child out from under its parent, bring back a
 * title the person renamed and sort the row back to its start, until the next reload. So a session the
 * list already has keeps the list's copy; only a parent the chat's record names itself wins (the window
 * sets one on a new child), together with its device.
 */
export function keepListedRecord(record: SessionRecord, known: readonly SessionRecord[]): SessionRecord {
  const before = known.find((candidate) => candidate.id === record.id);
  if (!before) return record;
  const merged: SessionRecord = { ...record, ...before };
  if (record.parent !== undefined && record.parent !== before.parent) {
    merged.parent = record.parent;
    if (record.parentDevice !== undefined) merged.parentDevice = record.parentDevice;
    else delete merged.parentDevice;
  }
  return merged;
}
