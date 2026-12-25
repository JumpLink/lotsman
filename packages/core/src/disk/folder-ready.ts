/**
 * What makes a new worktree ready to work in (ADR 0060, points 5, 16 and 17): the ignored files that come along, the
 * person's setup command, and what the chat and the agent are told about both. Pure: the app runs the programs.
 */

import { confirmationAge } from '../confirmation.ts';
import { _, _n, fmt } from '../i18n.ts';

/** A line for the chat: `title` alone, or with `detail` behind it. */
export interface FolderLine {
  readonly title: string;
  readonly detail?: string;
  readonly severity?: 'info' | 'warning';
}

/** A file that came along, with git's hash of what was in it: later that tells whether it was changed. */
export interface CopiedFile {
  readonly path: string;
  readonly hash: string;
}

export const MOST_COPIES = 1000;
export const MOST_COPY_BYTES = 100_000_000;
/** More of a list than this is not read. Then some files are missing from it, and that is said. */
export const MOST_COPY_LIST = 2_000_000;

export interface CopyChoice {
  readonly take: readonly string[];
  /** Matched, and not copied: a link, no plain file, a name with a line break, or over a limit. */
  readonly left: readonly string[];
  /** There are more than the list has. */
  readonly more: boolean;
}

/** From `<bytes> <kind>/<path>`, each ended by NUL, as `stat` says it without following a link. */
export function chooseCopies(list: string): CopyChoice {
  const more = list !== '' && (list.length >= MOST_COPY_LIST || !list.endsWith('\0'));
  const take: string[] = [];
  const left: string[] = [];
  let bytes = 0;
  // What follows the last NUL was cut off.
  for (const one of list.split('\0').slice(0, -1)) {
    const slash = one.indexOf('/');
    const [head, path] = [one.slice(0, slash), one.slice(slash + 1)];
    const size = Number.parseInt(head, 10);
    const plain = /^\d+ regular (empty )?file$/.test(head) && path !== '' && !/[\n\r]/.test(path);
    if (!plain || take.length >= MOST_COPIES || bytes + size > MOST_COPY_BYTES) {
      left.push(path.replace(/[\n\r]/g, ' '));
      continue;
    }
    bytes += size;
    take.push(path);
  }
  return { take, left, more };
}

const NAMED = 50;

function names(all: readonly string[]): string {
  const rest = all.length - NAMED;
  const shown = all.slice(0, NAMED).join('\n');
  return rest > 0 ? `${shown}\n${fmt(_n('and {n} more', 'and {n} more', rest), { n: rest })}` : shown;
}

/** Names only, never what is in the files. `null`: there was nothing to copy. */
export function copiesLine(
  copied: readonly CopiedFile[],
  left: readonly string[],
  more: boolean,
): FolderLine | null {
  if (copied.length === 0 && left.length === 0 && !more) return null;
  const parts = [names(copied.map(({ path }) => path))];
  if (left.length > 0)
    parts.push(
      `${_('Not copied, because they are links, too many or too large, or git would not ignore them here:')}\n${names(left)}`,
    );
  if (more) parts.push(_('There are more files than Lotsman looks at.'));
  const count = copied.length;
  return {
    title:
      count === 0
        ? _('No files copied from .worktreeinclude')
        : fmt(_n('{n} file copied from .worktreeinclude', '{n} files copied from .worktreeinclude', count), {
            n: count,
          }),
    detail: parts.filter((part) => part !== '').join('\n\n'),
    severity: left.length > 0 || more ? 'warning' : 'info',
  };
}

/** The branch could not be fetched, so the worktree starts from what was there. */
export function notFetchedLine(from: string, fetchedAt: number | null, now: Date): FolderLine {
  const title = fmt(_('{branch} could not be fetched'), { branch: from });
  const age = fetchedAt === null ? null : confirmationAge(new Date(fetchedAt).toISOString(), now);
  return {
    title,
    detail:
      age === null
        ? _('The working folder starts from what is on this device.')
        : fmt(_('The working folder starts from what is on this device, last fetched {age}.'), { age }),
    severity: 'warning',
  };
}

/** Longer than this, and it is ended: whatever waits for it should not wait for ever. */
export const SETUP_LIMIT_MS = 15 * 60 * 1000;
export const MOST_SETUP_COMMAND = 2000;

/** What the person may type as one: a single line, since the entry has only one. */
export const isSetupCommand = (text: unknown): text is string =>
  typeof text === 'string' &&
  text.trim() !== '' &&
  text.length <= MOST_SETUP_COMMAND &&
  // eslint-disable-next-line no-control-regex
  !/[\x00-\x08\x0a-\x1f\x7f]/.test(text);

/** How the setup command ended: by itself with a code, or why it was ended. */
export interface SetupEnd {
  readonly how: 'ended' | 'stopped' | 'late' | 'memory' | 'failed';
  /** For `ended`. */
  readonly code: number | null;
  readonly ms: number;
  /** The last of what it wrote. */
  readonly tail: string;
}

export const setupWorked = (end: SetupEnd): boolean => end.how === 'ended' && end.code === 0;

/** A terminal's colours and cursor moves, and what a progress bar wrote over. For reading, not for a terminal. */
export function plainOutput(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[@-Z\\-_])/g, '')
      .replace(/\r+\n/g, '\n')
      .replace(/[^\n]*\r/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      .trim()
  );
}

const seconds = (ms: number): number => Math.max(1, Math.round(ms / 1000));

/** The one line in the chat, its output behind it. */
export function setupLine(command: string, end: SetupEnd): FolderLine {
  const title = {
    ended:
      end.code === 0
        ? _('Setup finished')
        : fmt(_('Setup failed with exit code {code}'), { code: end.code ?? '' }),
    stopped: _('Setup stopped'),
    late: _('Setup ended after 15 minutes'),
    memory: _('Setup ended because memory ran out'),
    failed: _('Setup could not be started'),
  }[end.how];
  const took = fmt(_n('It took {n} second.', 'It took {n} seconds.', seconds(end.ms)), {
    n: seconds(end.ms),
  });
  return {
    title,
    detail: [`$ ${command}`, end.tail, took].filter((part) => part !== '').join('\n\n'),
    severity: setupWorked(end) ? 'info' : 'warning',
  };
}

/** For the agent, in English. `null` end: it still runs, because the person did not want to wait. */
export function setupNote(command: string, end: SetupEnd | null, log: string): string {
  const where = `Its output is in ${log}.`;
  const what = `The person's setup command for this repository (\`${command}\`)`;
  if (end === null)
    return `${what} is still running in this folder: the person chose not to wait for it. Something you need may not be there yet. ${where}`;
  switch (end.how) {
    case 'ended':
      return end.code === 0
        ? `${what} has run here and ended with exit code 0. ${where}`
        : `${what} failed here with exit code ${end.code ?? 'unknown'}. ${where}`;
    case 'stopped':
      return `${what} was stopped before it was done. ${where}`;
    case 'late':
      return `${what} was ended after 15 minutes, before it was done. ${where}`;
    case 'memory':
      return `${what} was ended because memory ran out. ${where}`;
    case 'failed':
      return `${what} could not be started.`;
  }
}
