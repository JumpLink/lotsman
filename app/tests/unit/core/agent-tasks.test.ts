import { describe, expect, it } from '@gjsify/unit';

import type { AsyncTaskUpdate, SubagentUpdate } from '@lotsman/acp/air';
import type { SessionUpdate } from '@lotsman/acp/types';
import {
  FINISHED_TASKS_KEPT,
  agentTasksView,
  endTurn,
  foldAsyncTask,
  foldChildStep,
  foldSubagent,
  foldToolCall,
  hasRunningTask,
  mergeCallFacts,
  stopRunning,
  taskIcon,
  type AgentTask,
} from '@lotsman/core';

const AT = '2026-10-01T12:00:00.000Z';
const now = (): string => AT;

function spawn(id: string, name = 'run the suite'): AsyncTaskUpdate {
  return {
    sessionUpdate: 'async_task_spawned',
    asyncTaskId: id,
    name,
    taskType: 'bash',
    description: name,
    toolCallId: null,
    canStop: false,
  };
}

function fold(updates: AsyncTaskUpdate[], start: readonly AgentTask[] = []): readonly AgentTask[] {
  return updates.reduce((tasks, update) => foldAsyncTask(tasks, update, now), start);
}

const delegation = (
  status: 'pending' | 'in_progress' | 'completed',
  extra: Record<string, unknown> = {},
): SessionUpdate => ({
  sessionUpdate: 'tool_call',
  toolCallId: 'call_agent',
  title: 'Review the parser',
  kind: 'think',
  status,
  rawInput: {
    description: 'Review the parser',
    prompt: 'look at it',
    subagent_type: 'general-purpose',
    ...extra,
  },
});

export default async () => {
  await describe('agent tasks — background jobs', async () => {
    await it('a spawn is a running background task', async () => {
      const tasks = fold([spawn('task_1')]);
      expect(tasks.length).toBe(1);
      expect(tasks[0]?.kind).toBe('script');
      expect(tasks[0]?.state).toBe('running');
      expect(tasks[0]?.title).toBe('run the suite');
      expect(tasks[0]?.startedAt).toBe(AT);
    });

    await it('progress sets the last step, the summary before the tool name', async () => {
      const tasks = fold([
        spawn('task_1'),
        {
          sessionUpdate: 'async_task_progress',
          asyncTaskId: 'task_1',
          description: null,
          summary: null,
          lastToolName: 'Bash',
        },
        {
          sessionUpdate: 'async_task_progress',
          asyncTaskId: 'task_1',
          description: null,
          summary: 'tests pass',
          lastToolName: 'Read',
        },
      ]);
      expect(tasks[0]?.lastStep).toBe('tests pass');
    });

    await it('a terminal state ends it, and a late progress beat cannot revive it', async () => {
      const tasks = fold([
        spawn('task_1'),
        {
          sessionUpdate: 'async_task_state_update',
          asyncTaskId: 'task_1',
          state: 'failed',
          summary: 'exit 1',
        },
        {
          sessionUpdate: 'async_task_progress',
          asyncTaskId: 'task_1',
          description: null,
          summary: 'still going',
          lastToolName: null,
        },
        { sessionUpdate: 'async_task_state_update', asyncTaskId: 'task_1', state: 'running', summary: null },
      ]);
      expect(tasks[0]?.state).toBe('failed');
      expect(tasks[0]?.lastStep).toBe('exit 1');
      expect(tasks[0]?.endedAt).toBe(AT);
    });

    await it('paused is still under way', async () => {
      const tasks = fold([
        spawn('task_1'),
        { sessionUpdate: 'async_task_state_update', asyncTaskId: 'task_1', state: 'paused', summary: null },
      ]);
      expect(agentTasksView(tasks).running.length).toBe(1);
    });

    await it('a progress beat for a task the list does not hold starts nothing', async () => {
      const tasks = fold([
        {
          sessionUpdate: 'async_task_progress',
          asyncTaskId: 'task_9',
          description: 'watch logs',
          summary: null,
          lastToolName: null,
        },
      ]);
      expect(tasks.length).toBe(0);
    });

    await it('keeps a bounded number of finished tasks, and every running one', async () => {
      const updates: AsyncTaskUpdate[] = [spawn('keep')];
      for (let i = 0; i < FINISHED_TASKS_KEPT + 5; i += 1) {
        updates.push(spawn(`done_${i}`), {
          sessionUpdate: 'async_task_state_update',
          asyncTaskId: `done_${i}`,
          state: 'completed',
          summary: null,
        });
      }
      const tasks = fold(updates);
      expect(tasks.filter((task) => task.state === 'completed').length).toBe(FINISHED_TASKS_KEPT);
      expect(tasks.some((task) => task.id === 'keep')).toBe(true);
      expect(tasks.some((task) => task.id === 'done_0')).toBe(false);
    });
  });

  await describe('agent tasks — subagents', async () => {
    await it('a delegation tool call is a running subagent until it returns', async () => {
      let tasks = foldToolCall([], delegation('in_progress'), now);
      expect(tasks[0]?.kind).toBe('subagent');
      expect(tasks[0]?.title).toBe('Review the parser');
      expect(agentTasksView(tasks).running.length).toBe(1);
      tasks = foldToolCall(
        tasks,
        { sessionUpdate: 'tool_call_update', toolCallId: 'call_agent', status: 'completed' },
        now,
      );
      expect(tasks[0]?.state).toBe('completed');
      expect(agentTasksView(tasks).visible).toBe(false);
    });

    await it('ignores other tool calls, a compaction (think without a prompt) and a background delegation', async () => {
      const read: SessionUpdate = {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_read',
        title: 'Read a file',
        kind: 'read',
        status: 'in_progress',
      };
      const compact: SessionUpdate = {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_c',
        title: 'Compact conversation',
        kind: 'think',
        status: 'in_progress',
      };
      const empty: readonly AgentTask[] = [];
      expect(foldToolCall(empty, read, now)).toBe(empty);
      expect(foldToolCall(empty, compact, now)).toBe(empty);
      expect(foldToolCall(empty, delegation('in_progress', { run_in_background: true }), now)).toBe(empty);
    });

    await it('stopRunning closes subagents only, or everything', async () => {
      const tasks = fold([spawn('task_1')], foldToolCall([], delegation('in_progress'), now));
      const afterTurn = stopRunning(tasks, 'subagent', now);
      expect(afterTurn.find((task) => task.kind === 'subagent')?.state).toBe('stopped');
      expect(afterTurn.find((task) => task.kind === 'script')?.state).toBe('running');
      expect(agentTasksView(stopRunning(afterTurn, null, now)).visible).toBe(false);
    });
  });

  await describe('agent tasks — child sessions (AIR nativeSubagentSessions)', async () => {
    const spawned = (prompt: string | null = 'look at it'): SubagentUpdate => ({
      sessionUpdate: 'subagent_spawned',
      subagentSessionId: 'agent_child_1',
      name: 'Review the parser',
      task: 'review',
      prompt,
    });
    const ended: SubagentUpdate = {
      sessionUpdate: 'subagent_state_update',
      subagentSessionId: 'agent_child_1',
      state: 'completed',
    };

    await it('a spawn is a running subagent, its steps show, its state update ends it', async () => {
      let tasks = foldSubagent([], spawned(), now);
      expect(tasks[0]?.kind).toBe('subagent');
      expect(tasks[0]?.childSessionId).toBe('agent_child_1');
      tasks = foldChildStep(tasks, 'agent_child_1', 'Read src/parser.ts');
      expect(tasks[0]?.lastStep).toBe('Read src/parser.ts');
      tasks = foldSubagent(tasks, ended, now);
      expect(tasks[0]?.state).toBe('completed');
      expect(hasRunningTask(tasks)).toBe(false);
    });

    await it('a cancelled or lost child reads as stopped', async () => {
      const tasks = foldSubagent(
        foldSubagent([], spawned(), now),
        { sessionUpdate: 'subagent_state_update', subagentSessionId: 'agent_child_1', state: 'disconnected' },
        now,
      );
      expect(tasks[0]?.state).toBe('stopped');
    });

    await it('the end of a turn leaves a child running, and stops a call row', async () => {
      const tasks = foldToolCall(
        foldSubagent([], spawned('other prompt'), now),
        delegation('in_progress'),
        now,
      );
      expect(tasks.length).toBe(2);
      const after = endTurn(tasks, now);
      expect(after.find((task) => task.childSessionId !== undefined)?.state).toBe('running');
      expect(after.find((task) => task.id.startsWith('tool:'))?.state).toBe('stopped');
    });

    await it('a foreground call and its child session are one row, in either order', async () => {
      // Call first, then the spawn: the spawn takes the call's row over.
      let tasks = foldSubagent(foldToolCall([], delegation('in_progress'), now), spawned(), now);
      expect(agentTasksView(tasks).running.length).toBe(1);
      expect(tasks[0]?.childSessionId).toBe('agent_child_1');
      // Spawn first, then the call: the call adds no row.
      tasks = foldToolCall(foldSubagent([], spawned(), now), delegation('in_progress'), now);
      expect(agentTasksView(tasks).running.length).toBe(1);
    });

    await it('a state update for a child the list never saw changes nothing', async () => {
      const empty: readonly AgentTask[] = [];
      expect(foldSubagent(empty, ended, now)).toBe(empty);
    });
  });

  await describe('agent tasks — a subagent call split over updates, as the adapter sends it', async () => {
    await it('kind on the first update, rawInput on a later one: still a subagent', async () => {
      // claude-agent-acp 0.114: the streamed tool_call has kind and an empty rawInput; the refinement has
      // the rawInput and drops the unchanged kind.
      const first: SessionUpdate = {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_split',
        title: 'Task',
        kind: 'think',
        status: 'pending',
        rawInput: {},
      };
      const refinement: SessionUpdate = {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_split',
        title: 'Review the parser',
        rawInput: {
          description: 'Review the parser',
          prompt: 'look at it',
          subagent_type: 'general-purpose',
        },
      };
      let facts = mergeCallFacts(undefined, first);
      let tasks = foldToolCall([], first, now, facts);
      expect(tasks.length).toBe(0);
      facts = mergeCallFacts(facts ?? undefined, refinement);
      tasks = foldToolCall(tasks, refinement, now, facts);
      expect(agentTasksView(tasks).running.map((task) => task.title)).toStrictEqual(['Review the parser']);
      const done: SessionUpdate = {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_split',
        status: 'completed',
      };
      tasks = foldToolCall(tasks, done, now, mergeCallFacts(facts ?? undefined, done));
      expect(agentTasksView(tasks).visible).toBe(false);
    });
  });

  await describe('agent tasks — the view', async () => {
    await it('is hidden with nothing running and counts what runs', async () => {
      expect(agentTasksView([]).visible).toBe(false);
      const view = agentTasksView(fold([spawn('a'), spawn('b')]));
      expect(view.visible).toBe(true);
      expect(view.summary).toBe('2 tasks running');
      expect(agentTasksView(fold([spawn('a')])).summary).toBe('Script running: run the suite');
    });

    // A spinner for a task that runs for hours redrew the window at 60 frames a second (idle-load probe).
    await it('draws every state with a still icon, a pause apart', async () => {
      const [running] = fold([spawn('a')]);
      expect(taskIcon(running!)).toBe('utilities-terminal-symbolic');
      expect(taskIcon({ ...running!, state: 'paused' })).toBe('media-playback-pause-symbolic');
      expect(taskIcon({ ...running!, state: 'completed' })).toBe('utilities-terminal-symbolic');
    });
  });
};
