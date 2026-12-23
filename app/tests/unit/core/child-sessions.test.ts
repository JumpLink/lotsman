/** Subagents of an agent without AIR: opencode's child updates and pi's tool call (ADR 0051). Synthetic. */

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import { CHILD_UPDATE_METHOD, childOfCall, narrowChildUpdate } from '@lotsman/acp/child-sessions';
import type { SessionUpdate } from '@lotsman/acp/types';
import {
  AgentSession,
  childStep,
  foldToolCall,
  mergeCallFacts,
  OPENCODE_COMMAND,
  type AgentTask,
  type AlwaysAllowScope,
  type CallFacts,
  type PermissionMode,
  type PermissionQuestion,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const ROOT = 'ses_fixture_root';
const CHILD = 'ses_fixture_child_1';
const NAME = 'Count the colours';
const AT = '2026-12-01T10:00:00.000Z';
const OPTIONS = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];

const message = (event: Record<string, unknown>, child = CHILD, title = NAME, parent = ROOT) => ({
  rootSessionId: ROOT,
  childSessionId: child,
  parentSessionId: parent,
  depth: parent === ROOT ? 1 : 2,
  title,
  ...event,
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

/** A chat after one finished turn, with an agent that speaks opencode's channel. */
async function chat(
  options: { mode?: PermissionMode; always?: AlwaysAllowScope; hostConfirmed?: string } = {},
) {
  const agent = new FixtureAgent();
  const entries: TranscriptEntry[] = [];
  const questions: PermissionQuestion[] = [];
  const answers: ((id: string | null) => void)[] = [];
  const confirmed: string[] = [];
  let at = Date.parse(AT);
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    append: () => undefined,
    now: () => new Date(at).toISOString(),
    permissionMode: options.mode ?? 'manual',
    ...(options.always ? { hostTools: { alwaysAllow: options.always } } : {}),
    ...(options.hostConfirmed ? { hostTools: { hostConfirmed: [{ name: options.hostConfirmed }] } } : {}),
    events: {
      onSnapshot: () => undefined,
      onHostConfirm: async ({ view }) => {
        confirmed.push(view.tool);
        return false;
      },
      onEntries: (batch) => void entries.push(...batch),
      onPermission: (question) =>
        new Promise<string | null>((resolve) => {
          questions.push(question);
          answers.push(resolve);
        }),
    },
    open: async (o) => {
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
    },
  });
  session.bind({ id: ROOT, cwd: '/fixture' });
  await session.prompt('delegate it');
  const tell = async (event: Record<string, unknown>, child = CHILD, title = NAME, parent = ROOT) => {
    agent.pushNotification(CHILD_UPDATE_METHOD, message(event, child, title, parent));
    await tick();
  };
  const status = (value: string, child = CHILD, title = NAME, parent = ROOT) =>
    tell({ type: 'status', status: value }, child, title, parent);
  const call = async (update: Record<string, unknown>) => {
    agent.pushUpdate(ROOT, { title: 'subagent', kind: 'think', ...update });
    await tick();
  };
  const ask = async (toolCallId: string, title: string) => {
    const before = questions.length;
    const outcome = agent.requestPermission({
      sessionId: ROOT,
      toolCall: { toolCallId, title, kind: 'edit', status: 'pending', rawInput: { path: 'note.txt' } },
      options: OPTIONS,
    });
    await tick();
    return { outcome, asked: questions.length > before, view: questions.at(-1)?.view };
  };
  return {
    agent,
    session,
    entries,
    confirmed,
    tell,
    status,
    call,
    ask,
    answer: (id: string | null) => answers.shift()?.(id),
    wait: (min: number) => (at += min * 60_000),
    rows: () => session.tasks.running.map((task) => `${task.title}|${task.lastStep ?? ''}`),
    notes: () => entries.filter((entry) => entry.task).map((entry) => entry.text),
  };
}

export default async function run(): Promise<void> {
  await describe('child sessions — narrowing opencode’s notification', async () => {
    const narrow = (params: unknown) => narrowChildUpdate(CHILD_UPDATE_METHOD, params);

    await it('a status is the subagent update every other agent gives', () => {
      const states = ['created', 'running', 'completed', 'failed', 'interrupted'].map((status) => {
        const update = narrow(message({ type: 'status', status }))?.subagent;
        return update?.sessionUpdate === 'subagent_state_update' ? update.state : update?.sessionUpdate;
      });
      expect(states).toStrictEqual([
        'subagent_spawned',
        'subagent_spawned',
        'completed',
        'failed',
        'cancelled',
      ]);
    });

    await it('what it does not know is nothing, never an error', () => {
      expect(narrowChildUpdate('opencode/other', message({ type: 'status', status: 'created' }))).toBe(null);
      for (const params of [
        null,
        'text',
        {},
        message({ type: 'status', status: 'from_the_future' }),
        message({ type: 'status', status: 'constructor' }),
        message({ type: 'status' }),
        message({ type: 'later' }),
        message({ type: 'update', update: { sessionUpdate: 'later' } }),
        message({ type: 'status', status: 'created' }, ROOT),
        { ...message({ type: 'status', status: 'created' }), rootSessionId: 7 },
      ])
        expect(narrow(params)).toBe(null);
    });

    await it('a child without a title is still announced', () => {
      const { title: _title, ...untitled } = message({ type: 'status', status: 'created' });
      const update = narrow(untitled)?.subagent;
      expect(update?.sessionUpdate === 'subagent_spawned' && update.name).toBe(CHILD);
    });

    await it('a call belongs to a child by its id, not by a similar one', () => {
      expect(childOfCall(`${CHILD}:call_1`, [CHILD])).toBe(CHILD);
      expect(childOfCall(`${CHILD}0:call_1`, [CHILD])).toBe(null);
      expect(childOfCall('call_1', [CHILD])).toBe(null);
      expect(childOfCall(undefined, [CHILD])).toBe(null);
    });
  });

  await describe('child sessions — the row in the parent’s chat', async () => {
    const input = { agent: 'general', description: NAME, prompt: 'Read colours.txt and count.' };

    await it('one row from the call to the end, with its name and what it does', async () => {
      const h = await chat();
      await h.call({ sessionUpdate: 'tool_call', toolCallId: 'c1', status: 'pending', rawInput: {} });
      expect(h.rows()).toStrictEqual([]);
      const running = { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' };
      await h.call({ ...running, rawInput: input });
      expect(h.rows()).toStrictEqual([`${NAME}|`]);
      await h.status('created');
      expect(h.rows()).toStrictEqual([`${NAME}|`]);
      // opencode repeats the running call after the child was announced, then completes it at once.
      await h.call({ ...running, rawInput: input });
      await h.call({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' });
      await h.status('running');
      expect(h.rows()).toStrictEqual([`${NAME}|`]);
      expect(h.session.turnRunning).toBe(false);
      expect(h.session.tasksRunning).toBe(true);
      await h.tell({
        type: 'update',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: `${CHILD}:call_1`,
          title: `${NAME}: read`,
          kind: 'read',
          status: 'in_progress',
          locations: [{ path: '/fixture/colours.txt' }],
        },
      });
      expect(h.rows()).toStrictEqual([`${NAME}|read colours.txt`]);
      h.wait(3);
      await h.status('completed');
      expect(h.session.tasksRunning).toBe(false);
      expect(h.notes()).toStrictEqual([`Subagent finished after 3 min: ${NAME}`]);
    });

    await it('a failed and an interrupted one say so, and one that runs again is a new round', async () => {
      const h = await chat();
      await h.status('created');
      await h.status('failed');
      h.wait(60);
      await h.status('running');
      expect(h.session.tasksRunning).toBe(true);
      h.wait(2);
      await h.status('interrupted');
      expect(h.notes()).toStrictEqual([
        `Subagent failed after < 1 min: ${NAME}`,
        `Subagent stopped after 2 min: ${NAME}`,
      ]);
    });

    await it('several and nested ones each have a row in the one chat', async () => {
      const h = await chat();
      await h.status('created');
      await h.status('created', 'ses_fixture_child_2', 'List the colours');
      await h.status('created', 'ses_fixture_child_3', 'Inner work', CHILD);
      expect(h.session.tasks.running.length).toBe(3);
      await h.status('completed');
      await h.status('completed', 'ses_fixture_child_3', 'Inner work', CHILD);
      // The inner one goes on after its own parent has ended.
      await h.status('running', 'ses_fixture_child_3', 'Inner work', CHILD);
      expect(h.rows()).toStrictEqual(['List the colours|', 'Inner work|']);
    });

    await it('what a subagent writes and calls is not written into the parent’s record', async () => {
      const h = await chat();
      await h.status('created');
      const before = h.entries.length;
      const content = { type: 'text', text: 'said by the subagent' };
      await h.tell({ type: 'update', update: { sessionUpdate: 'agent_message_chunk', content } });
      expect(h.entries.length).toBe(before);
    });

    await it('a row does not run for ever after its session was loaded again', async () => {
      // Measured: opencode sends nothing more about a running child after a load.
      const h = await chat();
      await h.status('created');
      h.session.bind({ id: 'ses_fixture_b', cwd: '/fixture' });
      await h.session.prompt('something else');
      expect(h.session.tasksRunning).toBe(true);
      h.session.bind({ id: ROOT, cwd: '/fixture' });
      await h.session.prompt('back again');
      expect(h.session.tasksRunning).toBe(false);
    });

    await it('a child of a session nobody opened here has no row', async () => {
      const h = await chat();
      h.agent.pushNotification(CHILD_UPDATE_METHOD, {
        ...message({ type: 'status', status: 'created' }),
        rootSessionId: 'ses_fixture_foreign',
      });
      await tick();
      expect(h.session.tasksRunning).toBe(false);
    });
  });

  await describe('child sessions — a question asked under the parent’s id (guardrail 2)', async () => {
    await it('is labelled, and Auto does not answer it; the parent’s own it does', async () => {
      const h = await chat({ mode: 'auto' });
      await h.status('created');
      const own = await h.ask('call_own', 'note.txt');
      expect(own.asked).toBe(false);
      const childs = await h.ask(`${CHILD}:call_1`, `${NAME}: note.txt`);
      expect(childs.asked).toBe(true);
      expect(childs.view?.subagent).toBe(NAME);
      expect(childs.view?.tool).toBe('note.txt');
      h.answer('reject');
      await childs.outcome;
      expect(h.entries.at(-1)?.text.includes(`(subagent: ${NAME})`)).toBe(true);
    });

    await it('also when the child had ended before it asks', async () => {
      const h = await chat({ mode: 'auto' });
      await h.status('created');
      await h.status('completed');
      expect((await h.ask(`${CHILD}:call_1`, 'note.txt')).asked).toBe(true);
      h.answer(null);
    });

    await it('also when it was announced while another conversation was open', async () => {
      const h = await chat({ mode: 'auto' });
      h.session.bind({ id: 'ses_fixture_b', cwd: '/fixture' });
      await h.session.prompt('something else');
      await h.status('created');
      h.session.bind({ id: ROOT, cwd: '/fixture' });
      await h.session.prompt('back again');
      const childs = await h.ask(`${CHILD}:call_1`, `${NAME}: note.txt`);
      expect(childs.asked).toBe(true);
      expect(childs.view?.subagent).toBe(NAME);
      h.answer(null);
    });

    await it('one that was never announced is asked as another session’s, and its “always” is not the chat’s', async () => {
      const h = await chat({ always: 'session' });
      const childs = await h.ask(`${CHILD}:call_1`, 'note.txt');
      expect(childs.view?.foreign).toBe(true);
      h.answer('always');
      await childs.outcome;
      expect(h.entries.at(-1)?.text.includes(CHILD)).toBe(true);
      expect((await h.ask('call_own', 'note.txt')).asked).toBe(true);
      h.answer(null);
      const auto = await chat({ mode: 'auto' });
      expect((await auto.ask(`${CHILD}:call_1`, 'note.txt')).asked).toBe(true);
      auto.answer(null);
      // A colon alone says nothing: some models number their calls that way.
      expect((await auto.ask('functions.write:0', 'note.txt')).asked).toBe(false);
      expect((await auto.ask(`${ROOT}:call_1`, 'note.txt')).asked).toBe(false);
    });

    await it('a subagent’s name in front of a title hides no tool the host confirms itself', async () => {
      for (const rule of ['Place order: 7', '7']) {
        const h = await chat({ hostConfirmed: rule });
        await h.status('created', CHILD, 'Place order');
        expect((await h.ask(`${CHILD}:call_1`, 'Place order: 7')).asked).toBe(false);
        expect(h.confirmed).toStrictEqual(['7']);
      }
    });

    await it('an “always” for a subagent never answers its parent, nor the subagent again', async () => {
      const h = await chat({ always: 'session' });
      await h.status('created');
      const first = await h.ask(`${CHILD}:call_1`, 'note.txt');
      h.answer('always');
      // Under the session scope the agent hears about this one call only.
      expect((await first.outcome).outcome).toStrictEqual({ outcome: 'selected', optionId: 'once' });
      expect((await h.ask('call_own', 'note.txt')).asked).toBe(true);
      h.answer(null);
      expect((await h.ask(`${CHILD}:call_2`, 'note.txt')).asked).toBe(true);
      h.answer(null);
    });
  });

  await describe('subagents an agent shows only as a tool call', async () => {
    /** Folds the updates of one call the way a session does. */
    const fold = (updates: Record<string, unknown>[]): readonly AgentTask[] => {
      let facts: CallFacts | undefined;
      let tasks: readonly AgentTask[] = [];
      for (const update of updates) {
        const one = { toolCallId: 'p1', ...update } as unknown as SessionUpdate;
        facts = mergeCallFacts(facts, one) ?? undefined;
        tasks = foldToolCall(tasks, one, () => AT, facts);
      }
      return tasks;
    };
    const start = { sessionUpdate: 'tool_call', title: 'subagent', kind: 'other', status: 'pending' };
    const go = (rawInput: unknown) => ({
      sessionUpdate: 'tool_call_update',
      status: 'in_progress',
      rawInput,
    });
    const says = (text: string, status = 'in_progress') => ({
      sessionUpdate: 'tool_call_update',
      status,
      content: [{ type: 'content', content: { type: 'text', text } }],
    });
    const one = { agent: 'scout', task: 'Count the colours\nin colours.txt' };

    await it('pi: named after its agent, with its task until it reports, and its end', () => {
      let updates = [start, go(one), says('(running...)')];
      expect(fold(updates)[0]?.title).toBe('scout');
      expect(fold(updates)[0]?.lastStep).toBe('Count the colours');
      updates = [...updates, says('Reading.\nThree colours.')];
      expect(fold(updates)[0]?.lastStep).toBe('Three colours.');
      expect(fold([...updates, says('done', 'completed')])[0]?.state).toBe('completed');
      expect(fold([...updates, says('aborted', 'failed')])[0]?.state).toBe('failed');
    });

    await it('pi: several in one call are one row that names them all', () => {
      const tasks = fold([
        start,
        go({ tasks: [one, { agent: 'worker', task: 'List them' }, one] }),
        says('Parallel: 1/3 done, 2 running, 0 pending...'),
      ]);
      expect(tasks.length).toBe(1);
      expect(tasks[0]?.title).toBe('scout, worker');
      expect(tasks[0]?.lastStep).toBe('Parallel: 1/3 done, 2 running, 0 pending...');
      expect(fold([start, go({ chain: [one] })])[0]?.title).toBe('scout');
    });

    await it('no other tool is taken for one', () => {
      for (const rawInput of [
        { prompt: 'a lighthouse', description: 'an image' },
        { agent: 'scout' },
        { tasks: ['write', 'test'] },
        { tasks: [] },
        null,
        'text',
      ])
        expect(fold([start, go(rawInput)]).length).toBe(0);
      expect(fold([{ ...start, kind: 'execute' }, go(one)]).length).toBe(0);
    });

    await it('a child’s step names the file where the title is only the tool’s', () => {
      const step = (title: string, kind = 'read', path = '/fixture/src/a.ts') =>
        childStep({
          sessionUpdate: 'tool_call',
          toolCallId: 'x',
          title,
          kind,
          locations: [{ path }],
        } as SessionUpdate);
      expect(step('read')).toBe('read a.ts');
      expect(step('Read src/a.ts')).toBe('Read src/a.ts');
      expect(step('make', 'execute')).toBe('make');
      expect(step(' ')).toBe(null);
    });
  });
}
