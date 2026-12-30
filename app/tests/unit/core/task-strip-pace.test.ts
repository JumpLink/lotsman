import { describe, expect, it } from '@gjsify/unit';

import {
  NO_TASKS,
  TASK_LINE_STAYS_MS,
  TASK_SHOWN_AFTER_MS,
  TaskStripPace,
  agentTasksView,
  type AgentTask,
} from '@lotsman/core';

const T0 = Date.parse('2026-10-01T12:00:00.000Z');

const task = (id: string, startedAt = T0): AgentTask => ({
  id,
  kind: 'script',
  title: `Script ${id}`,
  lastStep: null,
  state: 'running',
  startedAt: new Date(startedAt).toISOString(),
  endedAt: null,
});
const view = (...tasks: AgentTask[]) => agentTasksView(tasks);

export default async () => {
  await describe('task strip pace', async () => {
    await it('a script that ends soon never shows', async () => {
      const pace = new TaskStripPace();
      const first = pace.next(view(task('a')), 'chat', T0);
      expect(first.view.visible).toBe(false);
      expect(first.againInMs).toBe(TASK_SHOWN_AFTER_MS);
      const after = pace.next(NO_TASKS, 'chat', T0 + 2_000);
      expect(after.view.visible).toBe(false);
      expect(after.againInMs).toBe(null);
    });

    await it('one that runs on shows after the wait, and its end stays readable for a moment', async () => {
      const pace = new TaskStripPace();
      pace.next(view(task('a')), 'chat', T0);
      const at = T0 + TASK_SHOWN_AFTER_MS;
      const shown = pace.next(view(task('a')), 'chat', at);
      expect(shown.view.running.length).toBe(1);
      expect(shown.againInMs).toBe(null);
      const ended = pace.next(NO_TASKS, 'chat', at + 1_000);
      expect(ended.view.visible).toBe(true);
      expect(ended.view.running.length).toBe(0);
      expect(ended.view.summary).toBe('Ended: Script a');
      expect(ended.againInMs).toBe(TASK_LINE_STAYS_MS);
      const gone = pace.next(NO_TASKS, 'chat', at + 1_000 + TASK_LINE_STAYS_MS);
      expect(gone.view.visible).toBe(false);
      expect(gone.againInMs).toBe(null);
    });

    await it('a script beside a longer one does not change the line', async () => {
      const pace = new TaskStripPace();
      const at = T0 + 60_000;
      const paced = pace.next(view(task('long'), task('short', at)), 'chat', at);
      expect(paced.view.running.map(({ id }) => id).join()).toBe('long');
      expect(paced.view.summary).toBe(view(task('long')).summary);
      expect(paced.againInMs).toBe(TASK_SHOWN_AFTER_MS);
    });

    await it('the line stays up for a script that follows, until that one shows', async () => {
      const pace = new TaskStripPace();
      const at = T0 + 60_000;
      pace.next(view(task('a')), 'chat', at);
      pace.next(NO_TASKS, 'chat', at);
      const b = task('b', at + 1_000);
      expect(pace.next(view(b), 'chat', at + 1_000).againInMs).toBe(TASK_LINE_STAYS_MS - 1_000);
      const held = pace.next(view(b), 'chat', at + TASK_LINE_STAYS_MS);
      expect(held.view.summary).toBe('Ended: Script a');
      expect(held.againInMs).toBe(1_000 + TASK_SHOWN_AFTER_MS - TASK_LINE_STAYS_MS);
      const next = pace.next(view(b), 'chat', at + 1_000 + TASK_SHOWN_AFTER_MS);
      expect(next.view.running[0]?.id).toBe('b');
    });

    await it('short scripts one after another do not keep an old line for ever', async () => {
      const pace = new TaskStripPace();
      const at = T0 + 60_000;
      pace.next(view(task('a')), 'chat', at);
      pace.next(NO_TASKS, 'chat', at);
      pace.next(view(task('b', at + 3_000)), 'chat', at + 3_000);
      expect(pace.next(NO_TASKS, 'chat', at + TASK_LINE_STAYS_MS + 500).view.visible).toBe(false);
    });

    await it('work that has run for long shows at once in a chat just opened', async () => {
      const paced = new TaskStripPace().next(view(task('a')), 'chat', T0 + 3_600_000);
      expect(paced.view.visible).toBe(true);
    });

    await it('counts from when it was first seen when the start is a time to come', async () => {
      const pace = new TaskStripPace();
      const ahead = task('a', T0 + 3_600_000);
      expect(pace.next(view(ahead), 'chat', T0).view.visible).toBe(false);
      expect(pace.next(view(ahead), 'chat', T0 + TASK_SHOWN_AFTER_MS).view.visible).toBe(true);
    });

    await it('nothing lingers in another chat', async () => {
      const pace = new TaskStripPace();
      pace.next(view(task('a')), 'chat', T0 + 60_000);
      expect(pace.next(NO_TASKS, 'other', T0 + 60_000).view.visible).toBe(false);
    });
  });
};
