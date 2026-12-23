import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  HostedSession,
  OPENCODE_COMMAND,
  type AgentSessionEvents,
  type AgentSnapshot,
  type PermissionQuestion,
} from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const SESSION = { id: 'ses_fixture_host_1', cwd: '/fixture' };
const PERMISSION = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
];

function hosted(agent: FixtureAgent): HostedSession {
  return new HostedSession(
    (events) =>
      new AgentSession({
        command: OPENCODE_COMMAND,
        now: () => '2026-10-01T12:00:00.000Z',
        events,
        open: async (options) => {
          const client = new AcpClient({ transport: agent.transport, gate: options.gate });
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
        },
      }),
  );
}

interface Viewer {
  readonly events: AgentSessionEvents;
  readonly snapshots: AgentSnapshot[];
  readonly asked: PermissionQuestion[];
  readonly settled: string[];
  answer(optionId: string | null): void;
}

function viewer(): Viewer {
  const snapshots: AgentSnapshot[] = [];
  const asked: PermissionQuestion[] = [];
  const settled: string[] = [];
  const pending: ((id: string | null) => void)[] = [];
  return {
    snapshots,
    asked,
    settled,
    answer: (id) => pending.shift()?.(id),
    events: {
      onSnapshot: (s) => snapshots.push(s),
      onEntries: () => undefined,
      onPermission: (q) => {
        asked.push(q);
        return new Promise((resolve) => pending.push(resolve));
      },
      onPermissionSettled: (id) => settled.push(id),
    },
  };
}

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 2000 && !done(); i += 1) await new Promise((r) => setTimeout(r, 1));
};

export default async () => {
  await describe('hosted-session — one controller, many viewers', async () => {
    await it('replays the last snapshot to a viewer that joins late', async () => {
      const host = hosted(new FixtureAgent());
      const first = viewer();
      const view = host.attach(first.events);
      view.bind(SESSION);
      await view.prompt('hello');
      const late = viewer();
      host.attach(late.events);
      expect(late.snapshots.length).toBe(0);
      await Promise.resolve();
      expect(late.snapshots.length).toBe(1);
      expect(late.snapshots[0]?.sessionId).toBe(SESSION.id);
      await host.end(0);
    });

    await it('tells every viewer that the conversation was reset', async () => {
      let events: AgentSessionEvents | null = null;
      const host = new HostedSession((given) => {
        events = given;
        return new AgentSession({ command: OPENCODE_COMMAND, events: given });
      });
      const heard: string[] = [];
      for (const name of ['a', 'b'])
        host.attach({
          ...viewer().events,
          onRewound: (id, result) => heard.push(`${name} ${id} ${result.point.index}`),
        });
      const point = { cursorId: 'c', index: 4, text: 't', at: '', model: null, prompts: 1 };
      events!.onRewound?.('ses_x', { point, model: null, modelNotRestored: false });
      expect(heard).toStrictEqual(['a ses_x 4', 'b ses_x 4']);
      await host.end(0);
    });

    await it('a viewer shutdown detaches and leaves the session running', async () => {
      const host = hosted(new FixtureAgent());
      const a = viewer();
      const view = host.attach(a.events);
      view.bind(SESSION);
      await view.shutdown();
      expect(host.viewers).toBe(0);
      const b = viewer();
      const again = host.attach(b.events);
      await again.prompt('still here');
      expect(again.snapshot.sessionId).toBe(SESSION.id);
      await host.end(0);
    });

    await it('the first viewer to answer a card decides; the other hears it settled', async () => {
      const agent = new FixtureAgent({ permissionOptions: PERMISSION });
      const host = hosted(agent);
      const a = viewer();
      const b = viewer();
      const view = host.attach(a.events);
      host.attach(b.events);
      view.bind(SESSION);
      const turn = view.prompt('do a thing');
      await until(() => a.asked.length === 1 && b.asked.length === 1);
      b.answer('allow');
      a.answer('reject');
      await turn;
      expect(agent.permissionOutcomes.length).toBe(1);
      expect(agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'selected', optionId: 'allow' });
      expect(a.settled).toStrictEqual([a.asked[0]!.id]);
      await host.end(0);
    });

    await it('a card waits for a viewer that comes after the one that left', async () => {
      const agent = new FixtureAgent({ permissionOptions: PERMISSION });
      const host = hosted(agent);
      const a = viewer();
      const view = host.attach(a.events);
      view.bind(SESSION);
      const turn = view.prompt('do a thing');
      await until(() => a.asked.length === 1);
      view.detach();
      a.answer(null);
      expect(host.openCards.length).toBe(1);
      const b = viewer();
      host.attach(b.events);
      await Promise.resolve();
      expect(b.asked.length).toBe(1);
      b.answer('allow');
      await turn;
      expect(agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'selected', optionId: 'allow' });
      await host.end(0);
    });

    await it('ending the host answers an open card cancelled', async () => {
      const agent = new FixtureAgent({ permissionOptions: PERMISSION });
      const host = hosted(agent);
      const a = viewer();
      const view = host.attach(a.events);
      view.bind(SESSION);
      void view.prompt('do a thing');
      await until(() => a.asked.length === 1);
      await host.end(0);
      await until(() => agent.permissionOutcomes.length === 1);
      expect(agent.permissionOutcomes[0]?.outcome.outcome).toBe('cancelled');
    });
  });
};
