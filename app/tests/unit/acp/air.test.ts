import { describe, expect, it } from '@gjsify/unit';

import { LOTSMAN_AIR_CAPABILITIES, narrowAsyncTaskNotification } from '@lotsman/acp/air';
import { AcpClient } from '@lotsman/acp/client';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const SESSION = 'ses_fixture_air';

export default async () => {
  await describe('AIR async tasks — the advertisement', async () => {
    await it('declares asyncTasks under _meta.jetbrains.air on the wire, and nothing else', async () => {
      // Measured on what the fixture RECEIVED, like the fs flags: the constant could be right and the
      // initialize request could still leave it out.
      const fixture = new FixtureAgent();
      const client = new AcpClient({ transport: fixture.transport });
      await client.initialize();
      const sent = fixture.calls('initialize')[0]?.params as {
        clientCapabilities: {
          _meta?: { jetbrains?: { air?: { version?: number; capabilities?: string[] } } };
        };
      };
      const air = sent.clientCapabilities._meta?.jetbrains?.air;
      expect(air?.version).toBe(1);
      expect(air?.capabilities).toStrictEqual(['asyncTasks']);
    });

    await it('never declares the subagent capabilities that move permission requests to child sessions', async () => {
      // ADR 0016: a child session's `session/request_permission` would name an id lotsman does not
      // hold. Widening this list is a decision with its own ADR, not an edit here.
      const declared: readonly string[] = LOTSMAN_AIR_CAPABILITIES;
      expect(declared.includes('nativeSubagentSessions')).toBe(false);
      expect(declared.includes('backgroundSubagents')).toBe(false);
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
