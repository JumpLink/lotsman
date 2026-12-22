/** Scripts, watchers and self-started turns: what they are, how long, how they ended (ADR 0016). */

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient, ASYNC_TASK_STOP_METHOD } from '@lotsman/acp';
import { narrowAsyncTaskNotification } from '@lotsman/acp/air';
import {
  AgentSession,
  OPENCODE_COMMAND,
  taskCaption,
  taskElapsed,
  taskIcon,
  toTranscriptItems,
  type AgentTask,
  type AgentTasksView,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_tasks';
const START = Date.parse('2026-12-01T10:00:00.000Z');

/** A chat that holds a session after one finished turn, on a clock the test moves. */
async function idle(options: FixtureAgentOptions = {}) {
  const agent = new FixtureAgent({ ...options });
  const entries: TranscriptEntry[] = [];
  const views: AgentTasksView[] = [];
  const appended: string[] = [];
  let at = START;
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    append: (sessionId) => void appended.push(sessionId),
    now: () => new Date(at).toISOString(),
    events: {
      onSnapshot: () => undefined,
      onEntries: (batch) => void entries.push(...batch),
      onTasks: (view) => void views.push(view),
    },
    open: async (o) => {
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  session.bind({ id: ID, cwd: '/fixture' });
  await session.prompt('first');
  const push = async (update: Record<string, unknown>) => {
    agent.pushUpdate(ID, update);
    await new Promise((r) => setTimeout(r, 1));
  };
  const spawn = (asyncTaskId: string, taskType: string, name: string, extra: Record<string, unknown> = {}) =>
    push({ sessionUpdate: 'async_task_spawned', asyncTaskId, taskType, name, description: name, ...extra });
  const end = (asyncTaskId: string, state = 'completed') =>
    push({ sessionUpdate: 'async_task_state_update', asyncTaskId, state });
  const notes = () => entries.filter((e) => e.task).map((e) => e.text);
  return {
    agent,
    appended,
    session,
    entries,
    views,
    push,
    spawn,
    end,
    notes,
    wait: (min: number) => (at += min * 60_000),
  };
}

export default async function run(): Promise<void> {
  await describe('tasks — what the agent announced', async () => {
    await it('a script, a watcher and a turn of its own are told apart; a new type is background work', async () => {
      const h = await idle();
      await h.spawn('s', 'shell', 'long tests', { canStop: true });
      await h.spawn('w', 'monitor', 'watch the log', { canStop: false });
      await h.spawn('x', 'from_the_future', 'something');
      const { running, summary } = h.session.tasks;
      expect(running.map((t) => t.kind).join()).toBe('script,watcher,background');
      expect(running.map((t) => t.canStop === true).join()).toBe('true,false,false');
      expect(new Set(running.map(taskIcon)).size).toBe(3);
      expect(summary).toBe('3 tasks running');
    });

    await it('one task is named in the closed strip, and says how long it runs', async () => {
      const h = await idle();
      await h.spawn('w', 'monitor', 'watch the log');
      expect(h.session.tasks.summary).toBe('Watching: watch the log');
      expect(taskCaption(h.session.tasks.running[0]!, START + 4 * 60_000)).toBe('Watching · 4 min');
    });

    await it('the running time is coarse and never negative', () => {
      const from = new Date(START).toISOString();
      const after = (ms: number) => taskElapsed(from, START + ms);
      expect(after(-5000)).toBe('< 1 min');
      expect(after(59_000)).toBe('< 1 min');
      expect(after(12 * 60_000)).toBe('12 min');
      expect(after(125 * 60_000)).toBe('2 h 5 min');
    });

    await it('the filler for "no cause known" is not taken for a cause', () => {
      const spawned = (description: string) =>
        narrowAsyncTaskNotification({
          sessionId: ID,
          update: {
            sessionUpdate: 'async_task_spawned',
            asyncTaskId: 't',
            name: 'n',
            taskType: 'turn',
            description,
          },
        })?.update as { description: string | null };
      expect(spawned('Claude Code started a turn without a prompt.').description).toBe(null);
      expect(spawned('A scheduled wakeup fired.').description).toBe('A scheduled wakeup fired.');
    });
  });

  await describe('tasks — the lines in the transcript', async () => {
    await it('how a script ended, and after how long; said once', async () => {
      const h = await idle();
      for (const state of ['completed', 'failed', 'stopped']) {
        await h.spawn(state, 'shell', 'long tests');
        h.wait(12);
        await h.end(state, state);
        await h.end(state, state);
      }
      expect(h.notes()).toStrictEqual([
        'Background script finished after 12 min: long tests',
        'Background script failed after 12 min: long tests',
        'Background script stopped after 12 min: long tests',
      ]);
      const last = toTranscriptItems(h.entries).at(-1);
      expect(last?.kind).toBe('system');
    });

    await it('a watcher that wakes the agent stands before the answer it causes', async () => {
      const h = await idle();
      await h.spawn('w', 'monitor', 'watch the log');
      await h.spawn('t1', 'turn', 'Working', { description: 'Claude Code started a turn without a prompt.' });
      await h.push({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'An error came.' },
      });
      expect(h.entries.slice(-2).map((e) => `${e.kind}: ${e.text}`)).toStrictEqual([
        'system: The watcher “watch the log” reported something, and the agent continues.',
        'agent: An error came.',
      ]);
      expect(h.entries.filter((e) => e.kind === 'user').length).toBe(1);
      await h.spawn('w2', 'monitor', 'watch the build');
      await h.end('t1');
      await h.spawn('t2', 'turn', 'Working', { description: 'Claude Code started a turn without a prompt.' });
      expect(h.notes().at(-1)).toBe('A watcher reported something, and the agent continues.');
    });

    await it('a cause the agent names is shown as sent, and not again under the end it repeats', async () => {
      const h = await idle();
      await h.spawn('t1', 'turn', 'Working', { description: 'A scheduled wakeup fired.' });
      expect(h.notes()).toStrictEqual(['The agent continues by itself: A scheduled wakeup fired.']);
      await h.end('t1');
      await h.spawn('s', 'shell', 'long tests');
      await h.end('s');
      await h.spawn('t2', 'turn', 'Working', { description: 'Background command "long tests" completed' });
      expect(h.notes().length).toBe(2);
      await h.end('t2');
      expect(h.notes().length).toBe(2);
    });

    await it('an update that names another session writes nothing into that session’s record', async () => {
      const h = await idle();
      const other = (update: Record<string, unknown>) => h.agent.pushUpdate('ses_fixture_foreign', update);
      other({ sessionUpdate: 'async_task_spawned', asyncTaskId: 's', taskType: 'shell', name: 'not ours' });
      other({ sessionUpdate: 'async_task_state_update', asyncTaskId: 's', state: 'completed' });
      await new Promise((r) => setTimeout(r, 2));
      expect(h.appended.includes(ID)).toBe(true);
      expect(h.appended.includes('ses_fixture_foreign')).toBe(false);
    });

    await it('a script that dies with its agent is not dropped without a word', async () => {
      const h = await idle();
      await h.spawn('s', 'shell', 'long tests');
      await h.session.shutdown();
      expect(h.notes()).toStrictEqual(['Background script stopped after < 1 min: long tests']);
    });
  });

  await describe('tasks — Stop', async () => {
    const running = (h: { session: AgentSession }): AgentTask | undefined => h.session.tasks.running[0];

    await it('asks the agent for that one task, and says so until its end arrives', async () => {
      const h = await idle({ stopTasks: true });
      await h.spawn('s', 'shell', 'long tests', { canStop: true });
      const stop = h.session.stopTask('s');
      expect(running(h)?.stopping).toBe(true);
      expect(await h.session.stopTask('s')).toBe(false);
      expect(await stop).toBe(true);
      expect(h.agent.taskStops).toStrictEqual([{ sessionId: ID, asyncTaskId: 's' }]);
      await h.end('s', 'stopped');
      expect(h.session.tasks.visible).toBe(false);
    });

    await it('a refusal gives the button back', async () => {
      const h = await idle({ stopTasks: false });
      await h.spawn('s', 'shell', 'long tests', { canStop: true });
      expect(await h.session.stopTask('s')).toBe(false);
      expect(running(h)?.stopping).toBe(undefined);
    });

    await it('a task that was not announced as stoppable is never asked about', async () => {
      const h = await idle({ stopTasks: true });
      await h.spawn('w', 'monitor', 'watch the log', { canStop: false });
      expect(await h.session.stopTask('w')).toBe(false);
      expect(await h.session.stopTask('unknown')).toBe(false);
      expect(h.agent.taskStops.length).toBe(0);
      expect(ASYNC_TASK_STOP_METHOD).toBe('_session/async_task/stop');
    });
  });
}
