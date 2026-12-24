import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  OPENCODE_COMMAND,
  SessionService,
  callHost,
  mayCall,
  parseLiveEntries,
  type AgentSessionOptions,
  type PermissionQuestion,
  type Principal,
} from '@lotsman/core';

import { endOnHost } from '../../../src/core/end-agent.ts';
import { FixtureAgent } from '../../support/fixture-agent.ts';

const PERSON: Principal = { kind: 'person' };
const AGENT: Principal = { kind: 'session', id: 'ses_fixture_asker' };
const device = (...rights: ('view' | 'reply' | 'grant' | 'start')[]): Principal => ({
  kind: 'device',
  id: 'dev_fixture_1',
  rights,
});
const OPTIONS = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
];

function service(agent: FixtureAgent, spawned?: () => Promise<void>): SessionService {
  return new SessionService({
    build: (options: AgentSessionOptions) =>
      new AgentSession({
        ...options,
        open: async (o) => {
          const client = new AcpClient({ transport: agent.transport, gate: o.gate });
          o.onSpawn?.(() => client.close());
          await spawned?.();
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
        },
      }),
  });
}

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 2000 && !done(); i += 1) await new Promise((r) => setTimeout(r, 1));
};

/** A session asking a permission, one viewer that never answers. */
async function asking(): Promise<{ svc: SessionService; agent: FixtureAgent; id: string; question: string }> {
  const agent = new FixtureAgent({ permissionOptions: OPTIONS });
  const svc = service(agent);
  const asked: PermissionQuestion[] = [];
  const { view } = svc.host({
    command: OPENCODE_COMMAND,
    events: {
      onSnapshot: () => undefined,
      onEntries: () => undefined,
      onPermission: (q) => {
        asked.push(q);
        return new Promise(() => undefined);
      },
    },
  });
  view.bind({ id: 'ses_fixture_host_2', cwd: '/fixture' });
  void view.prompt('do a thing');
  await until(() => asked.length === 1);
  return { svc, agent, id: 'ses_fixture_host_2', question: asked[0]!.id };
}

export default async () => {
  await describe('host-calls — who may do what', async () => {
    await it('the person may do everything', async () => {
      for (const op of ['list', 'prompt', 'cancel', 'stop', 'restart', 'answer'] as const)
        expect(mayCall(PERSON, op, 'permission').ok).toBe(true);
    });

    await it('a device needs view to list, start to drive, grant or reply for a card', async () => {
      expect(mayCall(device(), 'list').ok).toBe(false);
      expect(mayCall(device('view'), 'list').ok).toBe(true);
      expect(mayCall(device('view'), 'prompt').ok).toBe(false);
      expect(mayCall(device('start'), 'prompt').ok).toBe(true);
      expect(mayCall(device('view', 'reply'), 'answer', 'permission').ok).toBe(false);
      expect(mayCall(device('view', 'grant'), 'answer', 'permission').ok).toBe(true);
      expect(mayCall(device('view', 'reply'), 'answer', 'ask').ok).toBe(true);
    });

    await it('a device reads with view; config and resume drive, so they need start', async () => {
      expect(mayCall(device(), 'read').ok).toBe(false);
      expect(mayCall(device('view'), 'read').ok).toBe(true);
      for (const op of ['config', 'resume'] as const) {
        expect(mayCall(device('view'), op).ok).toBe(false);
        expect(mayCall(device('start'), op).ok).toBe(true);
      }
    });

    await it("an agent on another device has its device's rights, minus answer, stop, restart, config, start", async () => {
      const remoteAgent = (...rights: ('view' | 'reply' | 'grant' | 'start')[]) =>
        ({ kind: 'agent', device: 'dev_synthetic', session: 'ses_remote', rights }) as const;
      expect(mayCall(remoteAgent(), 'list').ok).toBe(false);
      expect(mayCall(remoteAgent('view'), 'read').ok).toBe(true);
      expect(mayCall(remoteAgent('view'), 'prompt').ok).toBe(false);
      for (const op of ['prompt', 'cancel', 'resume'] as const)
        expect(mayCall(remoteAgent('start'), op).ok).toBe(true);
      const all = remoteAgent('view', 'reply', 'grant', 'start');
      for (const op of ['stop', 'restart', 'config', 'start'] as const)
        expect(mayCall(all, op).ok).toBe(false);
      expect(mayCall(all, 'answer', 'ask').ok).toBe(false);
      expect(mayCall(all, 'answer', 'permission').ok).toBe(false);
    });

    await it('restarting an agent needs start, and no agent may do it', async () => {
      expect(mayCall(device('view'), 'restart').ok).toBe(false);
      expect(mayCall(device('start'), 'restart').ok).toBe(true);
      expect(mayCall(AGENT, 'restart').ok).toBe(false);
    });

    await it('an agent never answers a card', async () => {
      expect(mayCall(AGENT, 'answer', 'permission').ok).toBe(false);
      expect(mayCall(AGENT, 'answer', 'ask').ok).toBe(false);
      expect(mayCall(AGENT, 'prompt').ok).toBe(true);
    });
  });

  await describe('host-calls — served on live sessions', async () => {
    await it('lists a live session with its open card', async () => {
      const { svc, id, question } = await asking();
      const listed = await callHost(svc, PERSON, 'list', {});
      expect(listed).toStrictEqual({
        ok: true,
        value: [{ id, status: 'waiting', viewers: 1, cards: [question], agent: true }],
      });
      await svc.close(0);
    });

    await it('a device with grant answers once; an always and an agent are refused', async () => {
      const { svc, agent, id, question } = await asking();
      expect((await callHost(svc, AGENT, 'answer', { id, question, option: 'allow' })).ok).toBe(false);
      expect((await callHost(svc, device('view'), 'answer', { id, question, option: 'allow' })).ok).toBe(
        false,
      );
      const always = await callHost(svc, device('view', 'grant'), 'answer', {
        id,
        question,
        option: 'always',
      });
      expect(always.ok).toBe(false);
      const once = await callHost(svc, device('view', 'grant'), 'answer', { id, question, option: 'allow' });
      expect(once).toStrictEqual({ ok: true, value: true });
      await until(() => agent.permissionOutcomes.length === 1);
      expect(agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'selected', optionId: 'allow' });
      const late = await callHost(svc, PERSON, 'answer', { id, question, option: 'reject' });
      expect(late.ok).toBe(false);
      await svc.close(0);
    });

    await it('a prompt while a turn runs is refused; stop ends the session', async () => {
      const { svc, id } = await asking();
      expect((await callHost(svc, PERSON, 'prompt', { id, text: 'more' })).ok).toBe(false);
      expect((await callHost(svc, device('view'), 'stop', { id })).ok).toBe(false);
      expect(await callHost(svc, PERSON, 'stop', { id })).toStrictEqual({ ok: true, value: true });
      expect(svc.find(id)).toBe(undefined);
    });

    await it('a window that watches ends the session itself, also one that is at work or gone', async () => {
      const { svc, id } = await asking();
      const link = async (op: 'stop', args: { readonly id: string }): Promise<unknown> => {
        const answer = await callHost(svc, PERSON, op, args);
        if (!answer.ok) throw new Error(answer.error);
        return answer.value;
      };
      // What a viewer's going leaves behind: the host rests only what is at rest.
      expect(await svc.restUnwatched(0, 1)).toBe(0);
      expect(await svc.restUnwatched(0, 2)).toBe(0);
      expect(svc.find(id) !== undefined).toBe(true);
      await endOnHost(link, id);
      expect(svc.find(id)).toBe(undefined);
      await endOnHost(link, id);
      let said = '';
      await endOnHost(async () => Promise.reject(new Error('the link closed')), id).catch(
        (error: unknown) => {
          said = String(error);
        },
      );
      expect(said).toContain('the link closed');
    });

    await it('a restart keeps the session and its viewers, and needs a word when work would be lost', async () => {
      const agents = [new FixtureAgent({ holdTurn: true }), new FixtureAgent()];
      let opened = 0;
      const svc = new SessionService({
        build: (options: AgentSessionOptions) =>
          new AgentSession({
            ...options,
            open: async (o) => {
              const client = new AcpClient({ transport: agents[opened++]!.transport, gate: o.gate });
              o.onSpawn?.(() => client.close());
              await client.initialize();
              return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
            },
          }),
      });
      const { view } = svc.host({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      const id = 'ses_fixture_host_4';
      view.bind({ id, cwd: '/fixture' });
      const restart = (who: Principal, stop?: true) =>
        callHost(svc, who, 'restart', { id, ...(stop ? { stop } : {}) });
      expect(await restart(PERSON)).toStrictEqual({ ok: true, value: 'none' });

      const sent = view.prompt('a long question');
      await until(() => agents[0]!.calls('session/prompt').length === 1);
      agents[0]!.pushUpdate(id, {
        sessionUpdate: 'async_task_spawned',
        asyncTaskId: 'task_fixture',
        name: 'run the suite',
        taskType: 'bash',
      });
      await until(() => svc.find(id)!.runningTasks.length === 1);
      const listed = await callHost(svc, device('view'), 'list', {});
      expect(parseLiveEntries(listed.ok ? listed.value : null)).toStrictEqual([
        { id, status: 'running', viewers: 1, cards: [], agent: true, tasks: ['run the suite'] },
      ]);

      expect(await restart(PERSON)).toStrictEqual({ ok: true, value: 'busy' });
      expect((await restart(device('view'), true)).ok).toBe(false);
      expect(opened).toBe(1);
      expect(await restart(device('view', 'start'), true)).toStrictEqual({ ok: true, value: 'restarted' });
      await sent;
      expect(opened).toBe(2);
      const hosted = svc.find(id)!;
      expect(hosted.viewers).toBe(1);
      expect(hosted.runningTasks.length).toBe(0);
      expect(hosted.controller.agentRunning).toBe(true);
      await svc.close(0);
    });

    await it('an unknown session is refused, not guessed', async () => {
      const svc = service(new FixtureAgent());
      expect((await callHost(svc, PERSON, 'prompt', { id: 'ses_none', text: 'hi' })).ok).toBe(false);
    });

    await it('the agent of a session nobody watches ends after a while, and the session stays', async () => {
      const agents = [new FixtureAgent(), new FixtureAgent()];
      let opened = 0;
      const svc = new SessionService({
        build: (options: AgentSessionOptions) =>
          new AgentSession({
            ...options,
            open: async (o) => {
              const client = new AcpClient({ transport: agents[opened++]!.transport, gate: o.gate });
              o.onSpawn?.(() => client.close());
              await client.initialize();
              return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
            },
          }),
      });
      const events = { onSnapshot: () => undefined, onEntries: () => undefined };
      const { view, hosted } = svc.host({ command: OPENCODE_COMMAND, events });
      const id = 'ses_fixture_host_3';
      view.bind({ id, cwd: '/fixture' });
      await view.prompt('hello');
      // Watched: never, however long it does nothing.
      expect(await svc.restUnwatched(10, 0)).toBe(0);
      expect(await svc.restUnwatched(10, 100)).toBe(0);
      await view.shutdown();
      expect(await svc.restUnwatched(10, 200)).toBe(0);
      expect(await svc.restUnwatched(10, 209)).toBe(0);
      // Someone looked in between two looks: the time starts again.
      hosted.attach(events).detach();
      expect(await svc.restUnwatched(10, 210)).toBe(0);
      // So does a turn.
      await hosted.controller.prompt('and again');
      expect(await svc.restUnwatched(10, 220)).toBe(0);
      expect(hosted.controller.agentRunning).toBe(true);
      expect(await svc.restUnwatched(10, 230)).toBe(1);
      expect(hosted.controller.agentRunning).toBe(false);
      expect(svc.status(id)).toBe('idle');
      expect(await svc.restUnwatched(10, 300)).toBe(0);
      // The next message starts an agent again.
      await hosted.controller.prompt('still there?');
      expect(opened).toBe(2);
      expect(hosted.controller.agentRunning).toBe(true);
      await svc.close(0);
    });

    await it('an agent that set itself a reminder is not ended for doing nothing', async () => {
      const agent = new FixtureAgent();
      const svc = service(agent);
      const { view, hosted } = svc.host({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      const id = 'ses_fixture_host_5';
      view.bind({ id, cwd: '/fixture' });
      await view.prompt('wake me at nine');
      const call = { toolCallId: 'call_1', title: 'CronCreate', kind: 'other' };
      agent.pushUpdate(id, { sessionUpdate: 'tool_call', ...call, status: 'pending' });
      agent.pushUpdate(id, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' });
      const reminds = (): boolean => (hosted.controller as AgentSession).remindersSet;
      await until(reminds);
      expect(reminds()).toBe(true);
      await view.shutdown();
      expect(await svc.restUnwatched(10, 0)).toBe(0);
      expect(await svc.restUnwatched(10, 100)).toBe(0);
      // Ended for another reason, the reminder is gone with it.
      expect(await svc.restIdle(id)).toBe(1);
      expect(reminds()).toBe(false);
      await svc.close(0);
    });

    await it('the memory watchdog leaves a session alone that is opened but not started', async () => {
      let atStart = -1;
      // Looked at in the handshake: the process is there, the turn has not said anything yet.
      const svc: SessionService = service(new FixtureAgent(), async () => {
        atStart = await svc.restIdle();
      });
      const { view, hosted } = svc.host({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      view.bind({ id: 'ses_fixture_host_4', cwd: '/fixture' });
      // As a session about to be continued (ADR 0045): open, its mode set, no agent yet.
      view.setSessionMode('manual');
      expect(await svc.restIdle()).toBe(0);
      await view.prompt('go on');
      expect(atStart).toBe(0);
      expect(hosted.controller.agentRunning).toBe(true);
      // The fixture's agent has no processes, so there is nothing to measure it by.
      expect(svc.agentSessions()).toStrictEqual([]);
      expect(await svc.restIdle('ses_fixture_other')).toBe(0);
      expect(await svc.restIdle('ses_fixture_host_4')).toBe(1);
      expect(hosted.controller.permissionMode).toBe('manual');
      expect(svc.status('ses_fixture_host_4')).toBe('idle');
      await svc.close(0);
    });

    await it('a session that is being reset counts as working and takes no prompt', async () => {
      let prompts = 0;
      const svc = new SessionService({
        build: (options: AgentSessionOptions) => {
          const session = new AgentSession(options);
          return new Proxy(session, {
            get: (target, key) => {
              if (key === 'snapshot') return { ...target.snapshot, sessionId: 'ses_1', rewinding: true };
              if (key === 'prompt') return async () => void prompts++;
              if (key === 'agentRunning') return true;
              const value = Reflect.get(target, key, target) as unknown;
              return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
            },
          });
        },
      });
      const { view } = svc.host({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      const result = await callHost(svc, PERSON, 'prompt', { id: 'ses_1', text: 'next' });
      expect(result.ok).toBe(false);
      expect(prompts).toBe(0);
      expect(svc.status('ses_1')).toBe('running');
      view.detach();
      // Nobody watches it, and it must not be ended half way.
      expect(await svc.restIdle()).toBe(0);
      for (const now of [1, 2]) expect(await svc.restUnwatched(0, now)).toBe(0);
      await svc.close(0);
    });
  });
};
