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

import type { TaskNote } from '@lotsman/session';

import { isTaskOver, taskElapsed, type AgentTask } from './agent-tasks.ts';
import { _, fmt } from './i18n.ts';

/** Subagents have their own card in the transcript, and a turn's end is its answer's end. */
const NOTED = new Set<string>(['script', 'watcher', 'background']);

/** The tasks that ended between two lists. */
export function endedNotes(before: readonly AgentTask[], after: readonly AgentTask[]): TaskNote[] {
  const running = new Set(before.filter((task) => !isTaskOver(task.state)).map((task) => task.id));
  return after.flatMap((task) =>
    running.has(task.id) && isTaskOver(task.state) && NOTED.has(task.kind) && task.endedAt !== null
      ? [
          {
            event: 'ended' as const,
            kind: task.kind as 'script' | 'watcher' | 'background',
            state: task.state as 'completed' | 'failed' | 'stopped',
            title: task.title,
            from: task.startedAt,
            to: task.endedAt,
          },
        ]
      : [],
  );
}

/** The turn the agent just started by itself, or `null` when `after` has no new one. */
export function wokeNote(before: readonly AgentTask[], after: readonly AgentTask[]): TaskNote | null {
  const turn = after.find(
    (task) => task.kind === 'turn' && !isTaskOver(task.state) && !before.some((old) => old.id === task.id),
  );
  if (!turn) return null;
  // The agent says why when it knows; only without that is it the watcher that still runs.
  if (turn.lastStep !== null) return { event: 'woke', reason: turn.lastStep };
  const watchers = after.filter((task) => task.kind === 'watcher' && !isTaskOver(task.state));
  if (watchers.length === 0) return { event: 'woke' };
  return watchers.length === 1
    ? { event: 'woke', watcher: watchers[0]!.title }
    : { event: 'woke', watcher: '' };
}

type Translate = (msgid: string) => string;
const same: Translate = (msgid) => msgid;

function line(note: TaskNote, _: Translate): string {
  if (note.event === 'woke') {
    if (note.reason) return fmt(_('The agent continues by itself: {reason}'), { reason: note.reason });
    if (note.watcher === undefined) return _('The agent continues by itself.');
    return note.watcher === ''
      ? _('A watcher reported something, and the agent continues.')
      : fmt(_('The watcher “{title}” reported something, and the agent continues.'), { title: note.watcher });
  }
  if (note.event === 'moved') return fmt(_('The script goes on in the background: {title}'), note);
  if (note.event !== 'ended')
    return fmt(_('The script ended before it could go to the background: {title}'), note);
  const facts = { title: note.title, time: taskElapsed(note.from, note.to, _) };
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
    default:
      return fmt(_('Background task stopped after {time}: {title}'), facts);
  }
}

/** For the person, in their language. */
export const taskNoteLine = (note: TaskNote): string => line(note, _);
/** For the record, in English like every system line. */
export const taskNoteRecord = (note: TaskNote): string => line(note, same);
