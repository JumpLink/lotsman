/**
 * What `lotsman_sessions_list` shows of a long list, and how an agent reaches the rest (#550). An answer is read
 * by a model on every call: hundreds of sessions and models cost it more than they tell it. So the default is what
 * matters now, with a count of what is left out, and the arguments reach everything else.
 */
import type { OfferedValue } from '@lotsman/core';
import { byRecency } from '@lotsman/session';

export const LIST_STATUSES = ['running', 'waiting', 'failed', 'idle', 'ended'] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];

/** Sessions in one answer when the caller names no `limit`. */
export const SESSIONS_LISTED = 15;
/** The most one answer lists; `skip` reaches those behind it. */
export const MAX_SESSIONS_LISTED = 100;
/** The places of the default answer each group has at most, so that no group hides the most recent sessions. */
const FAVOURITES_FIRST = 8;
const ACTIVE_FIRST = 8;
const FAILED_FIRST = 2;
const OWN_FIRST = 2;
/** A longer title is cut in the list; `lotsman_session_read` has all of it. */
const TITLE_LISTED = 80;

/** An agent with no more models than this shows all of them. */
export const MODELS_LISTED = 12;
/** Of an agent with more: the models used last, beside its default. */
export const MODELS_IN_USE_LISTED = 6;
/** How many near models a refused start names. */
const NEAR_MODELS = 8;

/** The arguments that choose among sessions, checked. */
export interface ListWish {
  /** Lower case; every one has to be in the title. */
  readonly words: readonly string[];
  readonly status: ListStatus | null;
  readonly limit: number;
  readonly skip: number;
}

export const LIST_KEYS = ['word', 'status', 'limit', 'skip'] as const;

export function wordsOf(value: unknown): string[] {
  if (value === undefined) return [];
  if (typeof value !== 'string' || value.trim() === '') throw new Error('"word" must be non-empty text');
  return value.toLowerCase().trim().split(/\s+/);
}

function countOf(value: unknown, name: string, least: number, most: number, none: number): number {
  if (value === undefined) return none;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least || value > most)
    throw new Error(
      `"${name}" must be a whole number from ${least}${most === Infinity ? '' : ` to ${most}`}`,
    );
  return value;
}

export function listWish(args: Record<string, unknown>): ListWish {
  const status = args['status'];
  if (status !== undefined && !LIST_STATUSES.some((known) => known === status))
    throw new Error(`"status" must be one of: ${LIST_STATUSES.join(', ')}`);
  return {
    words: wordsOf(args['word']),
    status: (status as ListStatus | undefined) ?? null,
    limit: countOf(args['limit'], 'limit', 1, MAX_SESSIONS_LISTED, SESSIONS_LISTED),
    skip: countOf(args['skip'], 'skip', 0, Infinity, 0),
  };
}

/** Whether the caller searches, rather than looking at what is there. */
export const isSearch = (wish: ListWish): boolean => wish.words.length > 0 || wish.status !== null;

const hasWords = (words: readonly string[], ...texts: readonly string[]): boolean => {
  const all = texts.join(' ').toLowerCase();
  return words.every((word) => all.includes(word));
};

/** What the choice needs to know of a session, here or on another device. */
export interface Listable {
  readonly title: string;
  readonly updatedAt: string;
  readonly status: ListStatus;
  /** A favourite of the person (ADR 0067). */
  readonly favourite: boolean;
  /** In the caller's own subtree. */
  readonly own: boolean;
  /** A subagent an agent runs by itself (ADR 0051): behind the sessions once it has ended. */
  readonly subagent: boolean;
}

export interface Listed<T> {
  readonly rows: readonly T[];
  /** How many come after `rows`, and what they do. */
  readonly more: number;
  readonly moreByStatus: Readonly<Partial<Record<ListStatus, number>>>;
}

/**
 * One order for the whole list, so that `skip` goes on where the last answer stopped: the person's newest favourites,
 * then those that work or wait, the last failed ones, the caller's own, then the most recent. What a group has past its places follows by time.
 */
function inOrder<T extends Listable>(all: readonly T[]): T[] {
  const newest = [...all].sort((a, b) => Number(a.subagent) - Number(b.subagent) || byRecency(a, b));
  const first = new Set<T>();
  const take = (count: number, is: (row: T) => boolean): void => {
    for (const row of newest.filter((candidate) => !first.has(candidate) && is(candidate)).slice(0, count))
      first.add(row);
  };
  take(FAVOURITES_FIRST, (row) => row.favourite);
  take(ACTIVE_FIRST, (row) => row.status === 'running' || row.status === 'waiting');
  take(FAILED_FIRST, (row) => row.status === 'failed');
  take(OWN_FIRST, (row) => row.own);
  return [...first, ...newest.filter((row) => !first.has(row))];
}

export function chooseSessions<T extends Listable>(all: readonly T[], wish: ListWish): Listed<T> {
  const matching = all.filter(
    (row) => (wish.status === null || row.status === wish.status) && hasWords(wish.words, row.title),
  );
  const ordered = isSearch(wish) ? [...matching].sort(byRecency) : inOrder(matching);
  const end = wish.skip + wish.limit;
  const left = ordered.slice(end);
  const moreByStatus: Partial<Record<ListStatus, number>> = {};
  for (const { status } of left) moreByStatus[status] = (moreByStatus[status] ?? 0) + 1;
  return { rows: ordered.slice(wish.skip, end), more: left.length, moreByStatus };
}

/** The line under a list that is not all of it: how many are left out, and how to reach them. */
export function moreLines(listed: Listed<unknown>, wish: ListWish): string[] {
  if (listed.more === 0) return [];
  const what = LIST_STATUSES.flatMap((status) => {
    const count = listed.moreByStatus[status];
    return count === undefined ? [] : [`${count} ${status}`];
  });
  const next = `skip=${wish.skip + listed.rows.length} goes on from here, limit (up to ${MAX_SESSIONS_LISTED}) lists more at once`;
  const search = isSearch(wish) ? '' : 'word="…" finds by title, status="…" by what they do; ';
  return [`(${listed.more} more left out: ${what.join(', ')}; ${search}${next})`];
}

/** The data beside `moreLines`. */
export const moreData = (listed: Listed<unknown>): Record<string, unknown> =>
  listed.more === 0 ? {} : { moreSessions: listed.more, moreByStatus: listed.moreByStatus };

export const listedTitle = (title: string): string => {
  const letters = [...title];
  return letters.length > TITLE_LISTED ? `${letters.slice(0, TITLE_LISTED - 1).join('')}…` : title;
};

/** The ids in `used` (newest first, with repeats) that are still offered: which models an agent is used with. */
export function modelsInUse(
  models: readonly OfferedValue[],
  used: readonly string[],
  first: string | null,
): OfferedValue[] {
  const byId = new Map(models.map((model) => [model.id, model]));
  const last = [...new Set(used)].filter((id) => id !== first && byId.has(id)).slice(0, MODELS_IN_USE_LISTED);
  return [...(first === null ? [] : [first]), ...last].flatMap((id) => byId.get(id) ?? []);
}

export const modelsWith = (models: readonly OfferedValue[], words: readonly string[]): OfferedValue[] =>
  models.filter((model) => hasWords(words, model.id, model.name));

/**
 * The models nearest to a wish that matched none, best first: those that share the most parts of its name. A help
 * for the caller's next try, never a match: `resolveOffered` alone decides that.
 */
export function nearModels(models: readonly OfferedValue[], wish: string): OfferedValue[] {
  const partsOf = (text: string): string[] => text.toLowerCase().match(/\p{L}+|\p{N}+/gu) ?? [];
  const wanted = new Set(partsOf(wish));
  const scored = models.map((model) => {
    const parts = new Set(partsOf(`${model.id} ${model.name}`));
    const shared = [...wanted].filter((part) => parts.has(part));
    // A number alone ("5") says nothing: a word has to be shared, and then the numbers tell versions apart.
    const words = shared.filter((part) => part.length >= 3 && !/^\p{N}/u.test(part));
    return { model, score: words.length === 0 ? 0 : words.length * 10 + shared.length, extra: parts.size };
  });
  return scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.extra - b.extra)
    .slice(0, NEAR_MODELS)
    .map(({ model }) => model);
}
