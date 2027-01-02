/**
 * When the running-tasks line over the composer may change. Pure, no `gi://`: the widget asks what to draw
 * now and when to ask again.
 *
 * **Why it exists.** An agent often runs scripts of a second or two. Drawn as they came and went, each one
 * put the line in and took it out again, and the conversation jumped twice per script. So a task gets the
 * line only once it has run for {@link TASK_SHOWN_AFTER_MS}, and the line stays for
 * {@link TASK_LINE_STAYS_MS} after the last one ended, or until a task that follows has got its turn.
 */

import { NO_TASKS, agentTasksView, type AgentTask, type AgentTasksView } from './agent-tasks.ts';
import { _, fmt } from './i18n.ts';

/** A task that ends sooner than this never shows. */
export const TASK_SHOWN_AFTER_MS = 5_000;
/** How long the line says that the last task has ended before it goes. */
export const TASK_LINE_STAYS_MS = 4_000;

export interface PacedTasks {
  readonly view: AgentTasksView;
  /** Ask again after this many milliseconds although nothing else changed; `null`: not needed. */
  readonly againInMs: number | null;
}

export class TaskStripPace {
  #chat: string | null = null;
  /** Since when each running task is known to run. */
  #since: ReadonlyMap<string, number> = new Map();
  /** The newest task of the line, while the line is up. */
  #last: AgentTask | null = null;
  #endedAt: number | null = null;

  /** What to draw at `now` (ms) for the tasks of `chat`. Another chat starts afresh: nothing lingers in it. */
  next(tasks: AgentTasksView, chat: string | null, now: number): PacedTasks {
    if (chat !== this.#chat) {
      this.#chat = chat;
      this.#since = new Map();
      this.#last = null;
      this.#endedAt = null;
    }
    // The task's own start too: work that has run for an hour shows at once in a chat just opened.
    this.#since = new Map(
      tasks.running.map(({ id, startedAt }) => [
        id,
        Math.min(this.#since.get(id) ?? now, Date.parse(startedAt) || now),
      ]),
    );
    const waits = (task: AgentTask) => this.#since.get(task.id)! + TASK_SHOWN_AFTER_MS - now;
    const shown = tasks.running.filter((task) => waits(task) <= 0);
    const young = tasks.running.filter((task) => waits(task) > 0).map(waits);
    const soonest = young.length > 0 ? Math.min(...young) : null;
    if (shown.length > 0) {
      this.#last = shown.at(-1)!;
      this.#endedAt = null;
      return { view: agentTasksView(shown), againInMs: soonest };
    }
    if (this.#last === null) return { view: NO_TASKS, againInMs: soonest };
    this.#endedAt ??= now;
    const stays = this.#endedAt + TASK_LINE_STAYS_MS - now;
    if (stays <= 0 && soonest === null) {
      this.#last = null;
      this.#endedAt = null;
      return { view: NO_TASKS, againInMs: null };
    }
    return {
      view: { running: [], visible: true, summary: fmt(_('Ended: {title}'), { title: this.#last.title }) },
      againInMs: Math.min(...young, ...(stays > 0 ? [stays] : [])),
    };
  }
}
