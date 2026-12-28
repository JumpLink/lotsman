/**
 * The transcript's lines about background work: a script or watcher ended, and the agent went on
 * without a prompt (ADR 0016).
 *
 * **Why they exist.** A background script ends after its tool call was long `completed`, and a watcher's
 * event starts a turn nobody asked for. Without a line, the first is not on record at all and the second
 * is an answer to nothing.
 *
 * The record holds the facts beside an English sentence, so a surface can say it in the person's
 * language (`taskNoteLine`). Pure, no `gi://`.
 */

import type { TaskNote, TranscriptEntry } from '@lotsman/session';

import { isTaskOver, outlivesItsCall, taskElapsed, type AgentTask } from './agent-tasks.ts';
import { _, fmt } from './i18n.ts';

const NOTED = new Set<string>(['script', 'watcher', 'background']);

/**
 * Whether a task's end gets a line. A turn's end is its answer's end, and a subagent the agent waits for has
 * its card in the transcript; the card of one in the background says "done" while it still works (ADR 0051).
 */
const noted = (task: AgentTask): boolean => NOTED.has(task.kind) || outlivesItsCall(task);

/** The tasks that ended between two lists. */
export function endedNotes(before: readonly AgentTask[], after: readonly AgentTask[]): TaskNote[] {
  const running = new Set(before.filter((task) => !isTaskOver(task.state)).map((task) => task.id));
  return after.flatMap((task) =>
    running.has(task.id) && isTaskOver(task.state) && noted(task) && task.endedAt !== null
      ? [
          {
            event: 'ended' as const,
            kind: task.kind as 'script' | 'watcher' | 'background' | 'subagent',
            state: task.state as 'completed' | 'failed' | 'stopped',
            title: task.title,
            from: task.startedAt,
            to: task.endedAt,
          },
        ]
      : [],
  );
}

/**
 * Whether the reason is the report of a task that has ended already. **The adapter names the last task
 * summary it heard as the cause of every later turn of its own**, so a watcher's event an hour after a
 * script would read as "script completed" again.
 */
function isOldReport(reason: string, tasks: readonly AgentTask[], lastReason: string | null): boolean {
  return tasks.some(
    (task) =>
      isTaskOver(task.state) &&
      task.kind !== 'turn' &&
      (task.lastStep === reason || (task.title !== '' && reason.includes(`"${task.title}"`))) &&
      // Where the end has no line of its own, its report is news once.
      (noted(task) || lastReason === reason),
  );
}

/** What earlier lines said: the reason last given, and whether a task's end still waits for its answer. */
export interface WokeContext {
  readonly lastReason: string | null;
  readonly endUnanswered: boolean;
}

/** The turn the agent just started by itself, or `null` when `after` has no new one. */
export function wokeNote(
  before: readonly AgentTask[],
  after: readonly AgentTask[],
  said: WokeContext = { lastReason: null, endUnanswered: false },
): TaskNote | null {
  const turn = after.find(
    (task) =>
      task.kind === 'turn' &&
      task.owner === undefined &&
      !isTaskOver(task.state) &&
      !before.some((old) => old.id === task.id),
  );
  if (!turn) return null;
  // The agent says why when it knows; only without that is it the watcher that still runs.
  if (turn.lastStep !== null) {
    if (!isOldReport(turn.lastStep, after, said.lastReason)) return { event: 'woke', reason: turn.lastStep };
    // The first turn after that end is most likely its answer: no watcher is blamed for it.
    if (said.endUnanswered) return { event: 'woke' };
  }
  const watchers = after.filter((task) => task.kind === 'watcher' && !isTaskOver(task.state));
  if (watchers.length === 0) return { event: 'woke' };
  return watchers.length === 1
    ? { event: 'woke', watcher: watchers[0]!.title }
    : { event: 'woke', watcher: '' };
}

/** An end this soon after its start is no run: nothing a person starts in the background is over that fast. */
const REPLAYED_MS = 50;

/**
 * Whether the line was written for a task the agent only told again. An agent that loads a session announces
 * every script it ever ran and its end, in one go; until 0.11.0 each became a line, hundreds at once.
 */
export function isReplayedEnd(note: TaskNote): boolean {
  return note.event === 'ended' && Date.parse(note.to) - Date.parse(note.from) <= REPLAYED_MS;
}

/** A script's title is its whole command, which can be a page long; its card in the transcript shows it in full. */
const TITLE_MAX = 120;

function shortTitle(title: string): string {
  const flat = title.replace(/\s+/g, ' ').trim();
  return flat.length > TITLE_MAX ? `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…` : flat;
}

type Translate = (msgid: string) => string;
const same: Translate = (msgid) => msgid;

/** `null`: a note of a newer Lotsman, which only its stored text can say. */
function line(note: TaskNote, _: Translate): string | null {
  if (note.event === 'woke') {
    if (note.reason) return fmt(_('The agent continues by itself: {reason}'), { reason: note.reason });
    if (note.watcher === undefined) return _('The agent continues by itself.');
    return note.watcher === ''
      ? _('A watcher reported something, and the agent continues.')
      : fmt(_('The watcher “{title}” reported something, and the agent continues.'), {
          title: shortTitle(note.watcher),
        });
  }
  if (note.event === 'moved')
    return fmt(_('The script goes on in the background: {title}'), { title: shortTitle(note.title) });
  if (note.event === 'lost')
    return fmt(_('The script failed or was not run to its end: {title}'), { title: shortTitle(note.title) });
  if (note.event !== 'ended') return null;
  const facts = { title: shortTitle(note.title), time: taskElapsed(note.from, note.to, _) };
  switch (`${note.kind} ${note.state}`) {
    case 'script completed':
      return fmt(_('Background script finished after {time}: {title}'), facts);
    case 'script failed':
      return fmt(_('Background script failed after {time}: {title}'), facts);
    case 'script stopped':
      return fmt(_('Background script stopped after {time}: {title}'), facts);
    case 'watcher completed':
      return fmt(_('Watcher ended after {time}: {title}'), facts);
    case 'watcher failed':
      return fmt(_('Watcher failed after {time}: {title}'), facts);
    case 'watcher stopped':
      return fmt(_('Watcher stopped after {time}: {title}'), facts);
    case 'background completed':
      return fmt(_('Background task finished after {time}: {title}'), facts);
    case 'background failed':
      return fmt(_('Background task failed after {time}: {title}'), facts);
    case 'background stopped':
      return fmt(_('Background task stopped after {time}: {title}'), facts);
    case 'subagent completed':
      return fmt(_('Subagent finished after {time}: {title}'), facts);
    case 'subagent failed':
      return fmt(_('Subagent failed after {time}: {title}'), facts);
    case 'subagent stopped':
      return fmt(_('Subagent stopped after {time}: {title}'), facts);
    default:
      return null;
  }
}

/** For the person, in their language. */
export const taskNoteLine = (note: TaskNote): string | null => line(note, _);
/** For the record, in English like every system line. */
export const taskNoteRecord = (note: TaskNote): string => line(note, same) ?? '';

/** The last line of a subagent's record. */
export function subagentEnd(
  sessionId: string,
  title: string,
  state: 'completed' | 'failed' | 'stopped',
  from: string,
  to: string,
): TranscriptEntry {
  const task = { event: 'ended' as const, kind: 'subagent' as const, state, title, from, to };
  return { kind: 'system', text: taskNoteRecord(task), at: to, sessionId, task };
}
