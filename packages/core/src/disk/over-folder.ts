/**
 * When the worktree Lotsman made for a chat goes by itself (ADR 0060, points 11 to 13): who has to be over with it,
 * how long it waits, and what the person reads meanwhile. Pure: the app looks, counts and removes.
 *
 * **The wait is counted, never read off a clock.** Whoever hosts the sessions adds up the time it has itself seen
 * them over, so neither a computer that slept nor a clock that was set makes an archive look old. The times in the
 * records only say whether it is still the same end.
 */

import { archivedIds, archivedMark, isAgentChild, isMoved, type SessionHead } from '@lotsman/session';

import { _, _n, fmt } from '../i18n.ts';
import type { OwnFolderNote } from './own-folder.ts';
import {
  folderStaysFrom,
  folderStaysText,
  savedSummary,
  type FolderStays,
  type IgnoredFiles,
} from './saved-folder.ts';
import { isInside } from './worktrees.ts';

export interface OverTimes {
  /** After the archive, and after a move to another device. */
  readonly archived: number;
  /** After whoever started the session ended it: that one may still look at the files. */
  readonly ended: number;
  /** Before one that stayed is looked at again, and how long nothing in it may have changed. */
  readonly again: number;
  /** After the archive took it by itself (ADR 0067): nobody has decided anything about its files. */
  readonly aged: number;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** How long the files of a chat stay that went into the archive by itself, the temporary ones too (ADR 0057). */
export const AGED_FILES_MS = 14 * DAY;
export const OVER_TIMES: OverTimes = { archived: HOUR, ended: DAY, again: HOUR, aged: AGED_FILES_MS };

/** An end, and how long it is waited for. Another `mark` is another end, and the wait begins anew. */
export interface Over {
  readonly mark: string;
  readonly waitMs: number;
  /** One that stayed waits this long for the next look. Absent: `OverTimes.again`. */
  readonly againMs?: number;
}

type Head = Pick<
  SessionHead,
  | 'id'
  | 'cwd'
  | 'parent'
  | 'parentDevice'
  | 'agentChild'
  | 'archivedAt'
  | 'archivedBy'
  | 'updatedAt'
  | 'movedTo'
>;
type Ends = Pick<OwnFolderNote, 'ended' | 'replaced'>;

const BESIDE = 'replaced';

/** Whether each session is over; `null` for one that goes on, and for one that is not among `heads`. */
export function sessionOver(
  heads: readonly Head[],
  times: OverTimes = OVER_TIMES,
): (id: string, ends: Ends) => Over | null {
  const byId = new Map(heads.map((head) => [head.id, head]));
  const away = archivedIds(heads);
  const archived = archivedMark(heads);
  const of = (id: string, { ended, replaced }: Ends, seen: ReadonlySet<string>): Over | null => {
    const head = byId.get(id);
    if (head === undefined || seen.has(id)) return null;
    const over = (how: string, waitMs: number): Over => ({ mark: `${id} ${how} ${head.updatedAt}`, waitMs });
    const put = away.has(id) ? archived(id) : null;
    if (away.has(id) && put?.by !== 'age') return over(`archived ${put?.at ?? ''}`, times.archived);
    if (isMoved(head)) return over(`moved ${head.movedTo!.at}`, times.archived);
    if (ended?.[id] !== undefined) return over(`ended ${ended[id]}`, times.ended);
    if (replaced?.includes(id)) return over(BESIDE, 0);
    // Last: whoever moved or ended it has decided, whatever the archive did afterwards.
    if (put) return { ...over(`aged ${put.at}`, times.aged), againMs: 24 * times.again };
    // A subagent runs in its parent's process and is over when that is.
    return isAgentChild(head) && head.parent !== undefined
      ? of(head.parent, { ended, replaced }, new Set([...seen, id]))
      : null;
  };
  return (id, ends) => of(id, ends, new Set());
}

/**
 * Whether everybody is over who has the worktree of `note` or works in it. `null`: somebody goes on, or that cannot
 * be told: no session is known at all, or one of its own is not found.
 */
export function folderOver(
  note: OwnFolderNote,
  heads: readonly Head[],
  over: (id: string, ends: Ends) => Over | null,
): Over | null {
  if (heads.length === 0) return null;
  const guests = heads.filter(({ cwd }) => cwd !== undefined && isInside(cwd, note.path)).map(({ id }) => id);
  const ids = [...new Set([...note.sessions, ...guests])].sort();
  if (ids.length === 0)
    return note.deleted?.agreed ? { mark: `deleted ${note.deleted.at}`, waitMs: 0 } : null;
  const ends = ids.map((id) => over(id, note));
  if (ends.some((end) => end === null)) return null;
  const all = ends as readonly Over[];
  // One that was started over says nothing by itself: the chat that took its place does.
  if (all.every(({ waitMs }) => waitMs === 0)) return null;
  return {
    mark: all.map(({ mark }) => mark).join('\n'),
    waitMs: Math.max(...all.map(({ waitMs }) => waitMs)),
    ...longest(all.flatMap(({ againMs }) => againMs ?? [])),
  };
}

const longest = (all: readonly number[]): Pick<Over, 'againMs'> =>
  all.length > 0 ? { againMs: Math.max(...all) } : {};

/** What is known of one worktree whose sessions are over. */
export interface FolderWait {
  readonly mark: string;
  /** How long it has been seen over, in milliseconds. */
  readonly waited: number;
  /** The `waited` at which it is looked at next. */
  readonly next: number;
  /** `Over.againMs`. */
  readonly again?: number;
  /** Why it stayed at the last look. */
  readonly stays?: readonly FolderStays[];
  readonly toSave?: number;
  /** The files nobody can make again, when they are all that keeps it. */
  readonly ignored?: IgnoredFiles;
}

/** `before` with the time that has passed since; another end begins at nothing. */
export function waitOn(before: FolderWait | undefined, over: Over, passed: number): FolderWait {
  if (before?.mark !== over.mark)
    return {
      mark: over.mark,
      waited: 0,
      next: over.waitMs,
      ...(over.againMs === undefined ? {} : { again: over.againMs }),
    };
  return { ...before, waited: before.waited + Math.max(0, passed) };
}

export const isDue = ({ waited, next }: FolderWait): boolean => waited >= next;

// ── What the person reads ───────────────────────────────────────────────────────────────────────

/** The worktree of an archived chat, for the line under its banner and for *Disk Use*. */
export type ArchivedFolderView =
  /** `long`: the days of one that went into the archive by itself. */
  | { readonly what: 'waits'; readonly long?: true }
  | { readonly what: 'saved' }
  | { readonly what: 'stays'; readonly why: FolderStays; readonly toSave: number | null }
  /** The question: these would be gone for good. */
  | { readonly what: 'asks'; readonly ignored: IgnoredFiles }
  /** Answered with *Keep Folder*. */
  | { readonly what: 'kept' };

/** Of a long list of files the first ones say what it is. */
const FILES_SHOWN = 5;

export function ignoredText({ names, count }: IgnoredFiles, most: number = FILES_SHOWN): string {
  const shown = names.slice(0, most);
  const more = count - shown.length;
  return [
    ...shown,
    ...(more > 0 ? [fmt(_n('and {count} more', 'and {count} more', more), { count: String(more) })] : []),
  ].join('\n');
}

export function archivedFolderText(view: ArchivedFolderView): string {
  switch (view.what) {
    case 'waits':
      if (view.long) return _('Its folder is saved and removed about two weeks after archiving');
      return _('Its folder is saved and removed about an hour after archiving');
    case 'saved':
      return _('Folder saved and removed');
    case 'stays':
      if (view.why === 'lost')
        return _('The folder was removed, and not by Lotsman. Nothing of it was saved.');
      return fmt(_('The folder stays: {reason}'), { reason: folderStaysText(view.why, view.toSave) });
    case 'asks':
      return _('The folder stays, because it holds files that git ignores. They cannot be saved:');
    case 'kept':
      return _('The folder stays, because you kept it for the files that git ignores');
  }
}

export const removeAnywayLabel = (): string => _('Remove Anyway');
export const keepFolderLabel = (): string => _('Keep Folder');

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** As it came off a link; `null` for nothing, and for what this version does not know. */
export function parseArchivedFolder(value: unknown): ArchivedFolderView | null {
  const { what, why, toSave, ignored, long } = fields(value);
  if (what === 'waits' && long === true) return { what, long };
  if (what === 'waits' || what === 'saved' || what === 'kept') return { what };
  if (what === 'stays' && typeof why === 'string')
    return { what, why: folderStaysFrom(why), toSave: typeof toSave === 'number' ? toSave : null };
  const { names, count, key } = fields(ignored);
  if (what !== 'asks' || typeof key !== 'string' || typeof count !== 'number' || !Array.isArray(names))
    return null;
  return { what, ignored: { names: names.filter((name) => typeof name === 'string'), count, key } };
}

/** What a delete takes of a chat's worktree. */
export interface FolderAtStake {
  /** `saved`: only the bundle is there. `stays`: the folder is there and is not removed, and why. */
  readonly what: 'saved' | 'there' | 'stays';
  readonly commits: number;
  readonly files: number;
}

/** The sentence in the question before a delete. */
export function atStakeText(stake: FolderAtStake): string {
  const { what, commits, files } = stake;
  if (what === 'stays')
    return _('Its working folder stays, because something in it cannot be saved. You find it in “Disk Use”.');
  const isEmpty = commits === 0 && files === 0;
  if (what === 'saved')
    return isEmpty
      ? _('Its saved working folder goes too.')
      : fmt(_('Its saved working folder goes too, with {what} that exist only there.'), {
          what: savedSummary({ commits, files }),
        });
  return isEmpty
    ? _('Its working folder goes too. Everything in it is also in the repository.')
    : fmt(_('Its working folder goes too, with {what} that exist only there.'), {
        what: savedSummary({ commits, files }),
      });
}

export function parseAtStake(value: unknown): FolderAtStake | null {
  const { what, commits, files } = fields(value);
  return (what === 'saved' || what === 'there' || what === 'stays') &&
    typeof commits === 'number' &&
    typeof files === 'number'
    ? { what, commits, files }
    : null;
}
