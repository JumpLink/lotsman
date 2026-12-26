/**
 * The sessions under the talk view on the main session's page (ADR 0061, point 7): what waits for the person, what
 * works, and then what moved last. The list of all sessions is one tap away, so a few are enough.
 *
 * Pure: the window knows the marks and which sessions the main one has started.
 */

export interface PageSession {
  readonly id: string;
  readonly updatedAt: string;
}

/** The row marks in the order in which they matter here; one that is not named counts as resting. */
const ORDER = ['waiting', 'running', 'queued', 'stuck', 'background'];

/**
 * The first `count` of `sessions`. `own`: started from the main session, which goes first among equals at work. Among
 * the resting ones only the time counts: a session of last month is no news because the main one started it.
 */
export function pageSessions<T extends PageSession>(
  sessions: readonly T[],
  mark: (id: string) => string | null | undefined,
  own: (id: string) => boolean,
  count: number,
): T[] {
  const rank = ({ id }: T): number => {
    const at = ORDER.indexOf(mark(id) ?? '');
    return at < 0 ? ORDER.length * 2 : at * 2 + (own(id) ? 0 : 1);
  };
  return sessions
    .map((session) => ({ session, rank: rank(session) }))
    .sort((a, b) => a.rank - b.rank || (a.session.updatedAt < b.session.updatedAt ? 1 : -1))
    .slice(0, count)
    .map(({ session }) => session);
}
