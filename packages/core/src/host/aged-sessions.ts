/**
 * Which chats go into the archive by themselves (ADR 0067): those in whose tree nothing was touched for the time in
 * the setting. Pure: the app looks, keeps the clock and puts them away.
 *
 * **Time counts only while somebody looks.** Of a gap between two looks that is longer than a day, one day counts. So
 * neither a computer that was off for weeks nor a clock that jumps ahead makes everything old at once, and what was
 * there before the first look begins to count at that look.
 */

import { archivedIds, isAgentChild, isFavourite, localParentOf, type SessionHead } from '@lotsman/session';

const DAY = 24 * 60 * 60_000;
/** The most of one gap between two looks that counts. */
export const GAP_MOST_MS = DAY;
/** Longer than any choice in the setting: what lies this far back needs no exact account. */
const REMEMBERED_MS = 31 * DAY;

export interface AgeClock {
  readonly lookedAt: number;
  /** From when to when nobody looked, oldest first. */
  readonly away: readonly (readonly [from: number, to: number])[];
}

/** The clock after a look at `now`. `null`: it was never looked before, or that cannot be read. */
export function lookAt(clock: AgeClock | null, now: number): AgeClock {
  if (clock === null) return { lookedAt: now, away: [[0, now]] };
  // Set back: what it said of the time after now is not true.
  const away = clock.away.filter(([, to]) => to <= now);
  if (now - clock.lookedAt > GAP_MOST_MS) away.push([clock.lookedAt + GAP_MOST_MS, now]);
  const next: AgeClock = { lookedAt: now, away };
  return { lookedAt: now, away: away.filter(([, to]) => countedSince(next, to) < REMEMBERED_MS) };
}

/** How much of the time since `at` counts, up to the last look. */
export function countedSince({ lookedAt, away }: AgeClock, at: number): number {
  const unseen = away.reduce((sum, [from, to]) => sum + Math.max(0, to - Math.max(from, at)), 0);
  return Math.max(0, lookedAt - at - unseen);
}

/** As it was kept; `null` for what is no clock. */
export function parseAgeClock(value: unknown): AgeClock | null {
  const { lookedAt, away } = (value ?? {}) as Record<string, unknown>;
  const isTime = (one: unknown): one is number => typeof one === 'number' && Number.isFinite(one);
  if (!isTime(lookedAt) || !Array.isArray(away)) return null;
  const isSpan = (one: unknown): one is [number, number] =>
    Array.isArray(one) && one.length === 2 && one.every(isTime) && one[0] <= one[1];
  return away.every(isSpan) ? { lookedAt, away } : null;
}

type Head = Pick<
  SessionHead,
  | 'id'
  | 'parent'
  | 'parentDevice'
  | 'agentChild'
  | 'archivedAt'
  | 'archivedBy'
  | 'favouriteAt'
  | 'updatedAt'
  | 'touchedAt'
>;

/** When somebody last did something with it; `NaN` when that cannot be read. */
const touched = ({ updatedAt, touchedAt }: Head): number =>
  touchedAt === undefined ? Date.parse(updatedAt) : Math.max(Date.parse(updatedAt), Date.parse(touchedAt));

/**
 * The sessions to put away, those longest untouched first: each the top of a tree, which goes with it. A tree stays
 * with one session in it that `stays` holds back, or of which it is not known when it was touched.
 */
export function agedSessions(
  heads: readonly Head[],
  clock: AgeClock,
  afterMs: number,
  stays: (id: string) => boolean,
): readonly string[] {
  const byId = new Map(heads.map((head) => [head.id, head]));
  const away = archivedIds(heads);
  const topOf = new Map<string, string | null>();
  /** `null`: its parents go round in a circle. */
  const top = (head: Head): string | null => {
    const path: string[] = [];
    let at = head;
    let found: string | null | undefined;
    for (;;) {
      found = topOf.get(at.id);
      if (found !== undefined) break;
      if (path.includes(at.id)) {
        found = null;
        break;
      }
      path.push(at.id);
      const parent = localParentOf(at);
      const up = parent === null ? undefined : byId.get(parent);
      if (up === undefined) {
        found = at.id;
        break;
      }
      at = up;
    }
    for (const id of path) topOf.set(id, found);
    return found;
  };

  const last = new Map<string, number>();
  for (const head of heads) {
    const root = top(head);
    if (root === null || away.has(root)) continue;
    const at = isFavourite(head) || stays(head.id) ? Infinity : touched(head);
    // `NaN` stays `NaN`, and nothing compares with it.
    last.set(root, Math.max(last.get(root) ?? -Infinity, at));
  }
  return [...last]
    .filter(([id, at]) => {
      const root = byId.get(id);
      return (
        root !== undefined && !isAgentChild(root) && Number.isFinite(at) && countedSince(clock, at) >= afterMs
      );
    })
    .sort(([, a], [, b]) => a - b)
    .map(([id]) => id);
}
