import { describe, expect, it } from '@gjsify/unit';

import {
  LOTSMAN_AIR_CAPABILITIES,
  narrowAsyncTaskNotification,
  narrowSubagentNotification,
} from '@lotsman/acp/air';
import { AcpClient } from '@lotsman/acp/client';
import { AgentSession } from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const SESSION = 'ses_fixture_air';

export default async () => {
  await describe('AIR — the advertisement', async () => {
    await it('declares asyncTasks, nativeSubagentSessions, backgroundSubagents and sessionRewind in initialize', async () => {
      // ADR 0016. Measured on what the fixture RECEIVED, like the fs flags.
      const fixture = new FixtureAgent();
      const client = new AcpClient({ transport: fixture.transport, airExtensions: true });
      await client.initialize();
      const sent = fixture.calls('initialize')[0]?.params as {
        clientCapabilities: { _meta?: unknown; session?: unknown };
      };
      // The chat draws notices (ADR 0043); a client that does not gets them in the answer.
      expect(sent.clientCapabilities.session).toStrictEqual({
        configOptions: { boolean: {} },
        notices: {},
        cursors: {},
        rewind: {},
      });
      expect(sent.clientCapabilities._meta).toStrictEqual({
        jetbrains: {
          air: {
            version: 1,
            capabilities: ['asyncTasks', 'nativeSubagentSessions', 'backgroundSubagents', 'sessionRewind'],
          },
        },
        // opencode's word for the same thing (ADR 0051); every other agent ignores the key.
        'opencode/child-session-updates': true,
      });
    });

    await it('declares nothing unless the caller asks: lotsman start and listen send no _meta', async () => {
      // Those wait for one turn; with backgroundSubagents it would end while a subagent still works.
      const fixture = new FixtureAgent();
      const client = new AcpClient({ transport: fixture.transport });
      await client.initialize();
      const sent = fixture.calls('initialize')[0]?.params as {
        clientCapabilities: { _meta?: unknown; session?: unknown };
      };
      expect(sent.clientCapabilities._meta).toBe(undefined);
      expect(sent.clientCapabilities.session).toStrictEqual({ configOptions: { boolean: {} } });
    });

    await it('the chat controller asks for them', async () => {
      // AgentSession is the one caller that maps child sessions; it passes airExtensions to openAgent.
      const fixture = new FixtureAgent();
      let asked = false;
      const session = new AgentSession({
        command: { id: 'fixture', title: 'Fixture', program: 'fixture', args: [] },
        events: { onSnapshot: () => {}, onEntries: () => {} },
        open: async (options) => {
          asked = options.airExtensions === true;
          const client = new AcpClient({ transport: fixture.transport, gate: options.gate });
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
        },
      });
      session.bind({ id: SESSION, cwd: '/fixture' });
      await session.prompt('hello');
      expect(asked).toBe(true);
    });

    await it('declares nothing that changes more than ADR 0016 and ADR 0044 weighed', async () => {
      // `rawInputRendering`, `diffPatch`, `planFile`, `sessionIndex`… each changes what the agent sends.
      // Widening this list is a decision with its own ADR, not an edit here.
      expect([...LOTSMAN_AIR_CAPABILITIES].sort()).toStrictEqual([
        'asyncTasks',
        'backgroundSubagents',
        'nativeSubagentSessions',
        'sessionRewind',
      ]);
    });
  });

  await describe('AIR subagents — narrowing', async () => {
    await it('reads a spawn with its prompt, and a terminal state', async () => {
      expect(
        narrowSubagentNotification({
          sessionId: SESSION,
          update: {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: 'agent_fixture_1',
            name: 'Explore',
            task: 'find the parser',
            prompt: 'Find where the parser lives.',
            capabilities: {},
          },
        }),
      ).toStrictEqual({
        sessionId: SESSION,
        update: {
          sessionUpdate: 'subagent_spawned',
          subagentSessionId: 'agent_fixture_1',
          name: 'Explore',
          task: 'find the parser',
          prompt: 'Find where the parser lives.',
        },
      });
      expect(
        narrowSubagentNotification({
          sessionId: SESSION,
          update: {
            sessionUpdate: 'subagent_state_update',
            subagentSessionId: 'agent_fixture_1',
            state: 'cancelled',
          },
        })?.update,
      ).toStrictEqual({
        sessionUpdate: 'subagent_state_update',
        subagentSessionId: 'agent_fixture_1',
        state: 'cancelled',
      });
    });

    await it('ignores an unknown state, a missing child id and a child that names itself', async () => {
      const base = { sessionUpdate: 'subagent_state_update', subagentSessionId: 'agent_fixture_1' };
      expect(narrowSubagentNotification({ sessionId: SESSION, update: { ...base, state: 'running' } })).toBe(
        null,
      );
      expect(
        narrowSubagentNotification({ sessionId: SESSION, update: { sessionUpdate: 'subagent_spawned' } }),
      ).toBe(null);
      expect(
        narrowSubagentNotification({
          sessionId: SESSION,
          update: { sessionUpdate: 'subagent_spawned', subagentSessionId: SESSION, name: 'x' },
        }),
      ).toBe(null);
    });
  });

  await describe('AIR async tasks — narrowing', async () => {
    await it('reads a spawn, with an absent field as null', async () => {
      const narrowed = narrowAsyncTaskNotification({
        sessionId: SESSION,
        update: {
          sessionUpdate: 'async_task_spawned',
          asyncTaskId: 'task_1',
          name: 'run the suite',
          taskType: 'bash',
        },
      });
      expect(narrowed).toStrictEqual({
        sessionId: SESSION,
        update: {
          sessionUpdate: 'async_task_spawned',
          asyncTaskId: 'task_1',
          name: 'run the suite',
          taskType: 'bash',
          description: null,
          canStop: false,
          toolCallId: null,
        },
      });
    });

    await it('reads a progress beat and a state update', async () => {
      expect(
        narrowAsyncTaskNotification({
          sessionId: SESSION,
          update: {
            sessionUpdate: 'async_task_progress',
            asyncTaskId: 'task_1',
            summary: 'compiling',
            _meta: { x: 1 },
          },
        })?.update,
      ).toStrictEqual({
        sessionUpdate: 'async_task_progress',
        asyncTaskId: 'task_1',
        description: null,
        summary: 'compiling',
        lastToolName: null,
      });
      expect(
        narrowAsyncTaskNotification({
          sessionId: SESSION,
          update: { sessionUpdate: 'async_task_state_update', asyncTaskId: 'task_1', state: 'completed' },
        })?.update,
      ).toStrictEqual({
        sessionUpdate: 'async_task_state_update',
        asyncTaskId: 'task_1',
        state: 'completed',
        summary: null,
      });
    });

    await it('returns null for another kind, a missing id or a state it does not know', async () => {
      expect(
        narrowAsyncTaskNotification({ sessionId: SESSION, update: { sessionUpdate: 'plan', entries: [] } }),
      ).toBe(null);
      expect(
        narrowAsyncTaskNotification({ sessionId: SESSION, update: { sessionUpdate: 'async_task_spawned' } }),
      ).toBe(null);
      expect(
        narrowAsyncTaskNotification({
          sessionId: SESSION,
          update: { sessionUpdate: 'async_task_state_update', asyncTaskId: 'task_1', state: 'exploded' },
        }),
      ).toBe(null);
      expect(narrowAsyncTaskNotification(null)).toBe(null);
    });

    await it('still arrives on the wire channel, never on the typed one', async () => {
      // The typed union mirrors the schema exactly; an extension kind must not leak into it.
      const fixture = new FixtureAgent();
      const client = new AcpClient({ transport: fixture.transport });
      await client.initialize();
      const typed: unknown[] = [];
      const wire: { method: string; params: unknown }[] = [];
      client.onSessionUpdate((notification) => typed.push(notification));
      client.onWireMessage((message) => wire.push(message));
      fixture.pushUpdate(SESSION, {
        sessionUpdate: 'async_task_spawned',
        asyncTaskId: 'task_1',
        name: 'watch',
      });
      expect(typed.length).toBe(0);
      expect(wire.length).toBe(1);
      expect(narrowAsyncTaskNotification(wire[0]?.params)?.update.asyncTaskId).toBe('task_1');
    });
  });

  await describe('AcpClient.onClosed', async () => {
    await it('is called once when the agent goes away', async () => {
      const fixture = new FixtureAgent();
      const client = new AcpClient({ transport: fixture.transport });
      await client.initialize();
      let calls = 0;
      client.onClosed(() => {
        calls += 1;
      });
      fixture.vanish();
      client.close();
      expect(calls).toBe(1);
    });
  });
};
