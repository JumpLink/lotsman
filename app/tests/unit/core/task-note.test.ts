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
  taskNoteRecord,
  takesFullWidth,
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
  const settings: FixtureAgentOptions = { ...options };
  const agent = new FixtureAgent(settings);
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
  const push = async (update: Record<string, unknown>, to = ID) => {
    agent.pushUpdate(to, update);
    await new Promise((r) => setTimeout(r, 1));
  };
  const spawn = (asyncTaskId: string, taskType: string, name: string, extra: Record<string, unknown> = {}) =>
    push({ sessionUpdate: 'async_task_spawned', asyncTaskId, taskType, name, description: name, ...extra });
  const end = (asyncTaskId: string, state = 'completed') =>
    push({ sessionUpdate: 'async_task_state_update', asyncTaskId, state });
  /** One piece of the message `messageId`. */
  const say = (text: string, messageId = 'm1') =>
    push({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  const call = (toolCallId: string, status: string) =>
    push({
      sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update',
      toolCallId,
      title: 'Bash',
      kind: 'execute',
      status,
    });
  /** The transcript as drawn: one string per item. */
  const drawn = () =>
    toTranscriptItems(entries).map((item) => `${item.kind}: ${'text' in item ? item.text : ''}`);
  const notes = () => entries.filter((e) => e.task).map((e) => e.text);
  return {
    agent,
    settings,
    appended,
    session,
    entries,
    views,
    push,
    spawn,
    end,
    notes,
    say,
    call,
    drawn,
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

    await it('the end of a script never splits a message that is being written', async () => {
      const h = await idle();
      await h.spawn('s', 'shell', 'long tests');
      await h.spawn('t1', 'turn', 'Working', { description: 'A scheduled wakeup fired.' });
      await h.say('The impor');
      h.wait(1);
      await h.end('s');
      expect(h.notes().length).toBe(1);
      await h.say('tant part');
      await h.end('t1');
      expect(h.drawn().slice(-2)).toStrictEqual([
        'agent: The important part',
        'system: Background script finished after 1 min: long tests',
      ]);
    });

    await it('it waits for a tool step, and for the message only until the next one starts', async () => {
      const h = await idle();
      await h.spawn('a', 'shell', 'first');
      await h.spawn('b', 'shell', 'second');
      await h.spawn('t1', 'turn', 'Working', { description: 'A scheduled wakeup fired.' });
      await h.call('c1', 'pending');
      await h.end('a');
      expect(h.notes().length).toBe(1);
      await h.call('c1', 'completed');
      expect(h.notes().at(-1)).toBe('Background script finished after < 1 min: first');
      await h.say('One.', 'm1');
      await h.end('b');
      expect(h.notes().length).toBe(2);
      await h.say('Two.', 'm2');
      expect(h.entries.slice(-3).map((e) => e.text)).toStrictEqual([
        'One.',
        'Background script finished after < 1 min: second',
        'Two.',
      ]);
    });

    await it('in a turn the person started it waits for the turn’s end at the latest', async () => {
      const h = await idle();
      h.settings.holdTurn = true;
      await h.spawn('s', 'shell', 'long tests');
      const turn = h.session.prompt('second');
      await new Promise((r) => setTimeout(r, 2));
      await h.say('The impor');
      await h.end('s');
      expect(h.notes().length).toBe(0);
      await h.say('tant part');
      h.agent.releaseTurn();
      await turn;
      expect(h.notes().length).toBe(1);
      expect(h.drawn().some((item) => item.includes('The important part'))).toBe(true);
    });

    await it('a line that waits is not lost with the agent', async () => {
      const h = await idle();
      await h.spawn('t1', 'turn', 'Working', { description: 'A scheduled wakeup fired.' });
      await h.say('The impor');
      await h.spawn('s', 'shell', 'long tests');
      await h.end('s');
      await h.session.shutdown();
      expect(h.notes().at(-1)).toBe('Background script finished after < 1 min: long tests');
    });

    await it('the report of a script that ended is not the cause of a later turn', async () => {
      const h = await idle();
      const reason = 'Background command "long tests" completed (exit code 0)';
      const woke = async (id: string) => {
        await h.spawn(id, 'turn', 'Working', { description: reason });
        await h.say(`answer ${id}`, id);
        await h.end(id);
      };
      await h.spawn('w', 'monitor', 'watch the log');
      await h.spawn('s', 'shell', 'long tests');
      await h.end('s');
      await woke('t1');
      expect(h.notes().length).toBe(1);
      await woke('t2');
      expect(h.notes().at(-1)).toBe(
        'The watcher “watch the log” reported something, and the agent continues.',
      );
      await h.end('w', 'stopped');
      await h.say('a word between', 'x');
      await woke('t3');
      expect(h.notes().at(-1)).toBe('The agent continues by itself.');
    });

    await it('a note of a newer Lotsman reads as its stored text', () => {
      const ended = { event: 'ended', kind: 'script', state: 'completed', title: 't', from: '', to: '' };
      for (const task of [{ event: 'later' }, { ...ended, state: 'later' }, { ...ended, kind: 'later' }]) {
        const [item] = toTranscriptItems([
          { kind: 'system', text: 'what it said', at: '', task } as unknown as TranscriptEntry,
        ]);
        expect(item?.kind === 'system' && item.text).toBe('what it said');
      }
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

  await describe('tasks — what a subagent left running', async () => {
    const CHILD = 'agent_child_1';
    const child = async (h: Awaited<ReturnType<typeof idle>>, update: Record<string, unknown>) =>
      h.push(update, CHILD);
    const spawned = {
      sessionUpdate: 'subagent_spawned',
      subagentSessionId: CHILD,
      name: 'Explore',
      task: 'look around',
      prompt: 'look around',
    };
    const script = {
      sessionUpdate: 'async_task_spawned',
      asyncTaskId: 's',
      taskType: 'shell',
      name: 'long tests',
      canStop: true,
    };

    await it('stands in the parent’s list with a Stop that names the child, and outlives it', async () => {
      const h = await idle({ stopTasks: true });
      await h.push(spawned);
      await child(h, script);
      await h.push({
        sessionUpdate: 'subagent_state_update',
        subagentSessionId: CHILD,
        state: 'completed',
      });
      const [task] = h.session.tasks.running;
      expect(task?.title).toBe('long tests');
      expect(taskCaption(task!, START)).toBe('Script running · < 1 min · Explore');
      expect(h.session.tasksRunning).toBe(true);
      expect(await h.session.stopTask(task!.id)).toBe(true);
      expect(h.agent.taskStops).toStrictEqual([{ sessionId: CHILD, asyncTaskId: 's' }]);
      await child(h, { sessionUpdate: 'async_task_state_update', asyncTaskId: 's', state: 'stopped' });
      expect(h.session.tasksRunning).toBe(false);
      expect(h.notes()).toStrictEqual([
        'Subagent finished after < 1 min: Explore',
        'Background script stopped after < 1 min: long tests',
      ]);
    });

    await it('is found when it was announced before the child, and kept apart from the parent’s own', async () => {
      const h = await idle({ stopTasks: true });
      await h.spawn('s', 'shell', 'my own');
      await child(h, script);
      expect(h.session.tasks.running.length).toBe(1);
      await h.push(spawned);
      expect(
        h.session.tasks.running
          .filter((t) => t.kind === 'script')
          .map((t) => t.title)
          .join(),
      ).toBe('my own,long tests');
      await h.end('s');
      expect(h.session.tasks.running.some((t) => t.title === 'long tests')).toBe(true);
    });

    await it('work of a session this chat never opened does not keep it alive', async () => {
      const h = await idle();
      await h.push(script, 'ses_fixture_foreign');
      expect(h.session.tasksRunning).toBe(false);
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

    await it('a task that ends as Stop is pressed was not refused', async () => {
      const h = await idle({ stopTasks: false });
      await h.spawn('s', 'shell', 'long tests', { canStop: true });
      const stop = h.session.stopTask('s');
      h.agent.pushUpdate(ID, {
        sessionUpdate: 'async_task_state_update',
        asyncTaskId: 's',
        state: 'completed',
      });
      expect(await stop).toBe(true);
      expect(await h.session.stopTask('s')).toBe(true);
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

  await describe('tasks — old ends told again', async () => {
    await it('a load that tells of old scripts writes no line about them', async () => {
      const h = await idle();
      await h.spawn('s', 'shell', 'long tests');
      h.wait(3);
      await h.end('s');
      expect(h.notes().length).toBe(1);
      h.session.bind({ id: 'ses_fixture_other', cwd: '/fixture' });
      await h.session.prompt('elsewhere');
      h.settings.holdLoad = true;
      h.session.bind({ id: ID, cwd: '/fixture' });
      const sent = h.session.prompt('back again');
      await new Promise((r) => setTimeout(r, 5));
      expect(h.agent.calls('session/load').at(-1)?.params).toMatchObject({ sessionId: ID });
      for (const id of ['s', 't', 'u']) {
        await h.spawn(id, 'shell', `script ${id}`);
        h.wait(1);
        await h.end(id);
      }
      h.agent.releaseLoad();
      await sent;
      expect(h.notes().length).toBe(1);
      // What ends after it is news again.
      await h.spawn('v', 'shell', 'more tests');
      h.wait(3);
      await h.end('v');
      expect(h.notes().at(-1)).toBe('Background script finished after 3 min: more tests');
    });

    const ended = (title: string, ms: number): TranscriptEntry => {
      const task = {
        event: 'ended' as const,
        kind: 'script' as const,
        state: 'completed' as const,
        title,
        from: new Date(START).toISOString(),
        to: new Date(START + ms).toISOString(),
      };
      return { kind: 'system', text: taskNoteRecord(task), at: task.to, sessionId: ID, task };
    };
    const texts = (entries: TranscriptEntry[]) =>
      toTranscriptItems(entries).map((item) => ('text' in item ? item.text : ''));

    await it('one that an older Lotsman wrote is not shown', () => {
      const old = Array.from({ length: 200 }, (_each, n) => ended(`old ${n}`, n % 3));
      expect(texts(old)).toStrictEqual([]);
      expect(texts([...old, ended('real', 61_000)])).toStrictEqual([
        'Background script finished after 1 min: real',
      ]);
    });

    await it('a line names a command in one short line', () => {
      const [text] = texts([ended(`cd /fixture/project\n${'run --all  && '.repeat(400)}`, 61_000)]);
      expect(
        text!.startsWith('Background script finished after 1 min: cd /fixture/project run --all && run'),
      ).toBe(true);
      expect(text!.length < 170).toBe(true);
      expect(text!.endsWith('…')).toBe(true);
    });

    await it('many lines in a row are several rows, and none is lost', () => {
      const rows = texts(Array.from({ length: 30 }, (_each, n) => ended(`script ${n}`, 61_000)));
      expect(rows.map((row) => row.split('\n').length)).toStrictEqual([12, 12, 6]);
    });

    await it('only a long message with long lines takes the full width', () => {
      expect(takesFullWidth('short')).toBe(false);
      expect(takesFullWidth('word '.repeat(400))).toBe(true);
      expect(takesFullWidth('a short line\n'.repeat(400))).toBe(false);
    });
  });
}
