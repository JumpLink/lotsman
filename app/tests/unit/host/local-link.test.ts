import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  LinkCaller,
  OPENCODE_COMMAND,
  SessionService,
  connectLink,
  listenLink,
  readHostFile,
  remoteBackends,
  serveHostLink,
  UnwatchedCards,
  WindowQuestions,
  liveActivity,
  parseLiveEntries,
  writeHostFile,
  type Question,
  type AgentSessionOptions,
  type AgentSnapshot,
  type PermissionQuestion,
} from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const OPTIONS = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
];

const until = async (done: () => boolean, ms = 4000): Promise<boolean> => {
  for (let i = 0; i < ms && !done(); i += 5) await new Promise((r) => setTimeout(r, 5));
  return done();
};

/** A host process and a window process, in one: a service behind a link, and a caller in front. */
async function hostAndWindow(agent: FixtureAgent) {
  const stored: { kind: string }[] = [];
  const service = new SessionService({
    build: (options: AgentSessionOptions) =>
      new AgentSession({
        ...options,
        open: async (o) => {
          const client = new AcpClient({ transport: agent.transport, gate: o.gate });
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
        },
      }),
  });
  const server = await listenLink((link) =>
    serveHostLink(link, {
      service,
      optionsFor: (spec) => ({ ...spec, append: (_id, entries) => void stored.push(...entries) }),
    }),
  );
  const caller = new LinkCaller(await connectLink(server.address));
  return { service, server, caller, stored };
}

function viewer() {
  const snapshots: AgentSnapshot[] = [];
  const asked: PermissionQuestion[] = [];
  const settled: string[] = [];
  let answer: (option: string | null) => void = () => undefined;
  const events = {
    onSnapshot: (s: AgentSnapshot) => void snapshots.push(s),
    onEntries: () => undefined,
    onPermission: (q: PermissionQuestion) =>
      new Promise<string | null>((resolve) => {
        asked.push(q);
        answer = resolve;
      }),
    onPermissionSettled: (id: string) => void settled.push(id),
  };
  return { events, snapshots, asked, settled, answer: (o: string | null) => answer(o) };
}

export default async () => {
  await describe('local-link — the token', async () => {
    await it('a wrong token is refused; host.json is 0600', async () => {
      const server = await listenLink(() => undefined);
      let refused = false;
      try {
        await connectLink({ port: server.address.port, token: '0'.repeat(64) }, 1500);
      } catch {
        refused = true;
      }
      expect(refused).toBe(true);
      const file = join(mkdtempSync(join(tmpdir(), 'lotsman-host-')), 'lotsman', 'host.json');
      writeHostFile(file, server.address);
      expect(readHostFile(file)).toStrictEqual(server.address);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      await server.close();
    });
  });

  await describe('local-link — a chat through the proxy', async () => {
    await it('a remote viewer starts a session, prompts, and answers its card', async () => {
      const agent = new FixtureAgent({ permissionOptions: OPTIONS });
      const { service, server, caller, stored } = await hostAndWindow(agent);
      const v = viewer();
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: v.events });
      expect(backend.turnRunning).toBe(false);
      backend.startConversation('/fixture');
      expect(backend.snapshot.startsConversation).toBe(true);
      backend.bind({ id: 'ses_fixture_link_1', cwd: '/fixture' });
      const turn = backend.prompt('do a thing');
      expect(await until(() => v.asked.length === 1)).toBe(true);
      expect(backend.turnRunning).toBe(true);
      expect(service.find('ses_fixture_link_1')?.openCards.length).toBe(1);
      v.answer('allow');
      expect(await until(() => agent.permissionOutcomes.length === 1)).toBe(true);
      expect(agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'selected', optionId: 'allow' });
      await turn;
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(stored.some((e) => e.kind === 'user')).toBe(true);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('a viewer that leaves keeps the session; a second one attaches and sees the card', async () => {
      const agent = new FixtureAgent({ permissionOptions: OPTIONS });
      const { service, server, caller } = await hostAndWindow(agent);
      const first = viewer();
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: first.events });
      backend.bind({ id: 'ses_fixture_link_2', cwd: '/fixture' });
      void backend.prompt('do a thing').catch(() => undefined);
      expect(await until(() => first.asked.length === 1)).toBe(true);
      caller.link.close();
      expect(await until(() => service.find('ses_fixture_link_2')?.viewers === 0)).toBe(true);
      expect(service.find('ses_fixture_link_2')?.openCards.length).toBe(1);

      const again = new LinkCaller(await connectLink(server.address));
      const second = viewer();
      const { RemoteBackend, asChatBackend } = await import('@lotsman/core');
      const remote = new RemoteBackend(
        again,
        { command: OPENCODE_COMMAND, events: second.events },
        {
          attach: 'ses_fixture_link_2',
        },
      );
      const view = asChatBackend(remote);
      expect(await until(() => second.asked.length === 1)).toBe(true);
      expect(view.permissionWaiting).toBe(true);
      // A third viewer that opens the live record by id joins it instead of starting a second agent.
      const third = viewer();
      const joiner = remoteBackends(again)({ command: OPENCODE_COMMAND, events: third.events });
      joiner.bind({ id: 'ses_fixture_link_2', cwd: '/fixture' });
      expect(await until(() => third.asked.length === 1)).toBe(true);
      expect(service.all.length).toBe(1);
      expect(service.find('ses_fixture_link_2')?.viewers).toBe(2);
      second.answer('reject');
      expect(await until(() => agent.permissionOutcomes.length === 1)).toBe(true);
      await view.shutdown();
      expect(view.turnRunning).toBe(false);
      expect(service.find('ses_fixture_link_2')).not.toBe(undefined);
      again.link.close();
      await service.close(0);
      await server.close();
    });
  });

  await describe('local-link — a new window over a running host', async () => {
    await it("lists the host's live sessions, and a card nobody shows becomes a question", async () => {
      const agent = new FixtureAgent({ permissionOptions: OPTIONS });
      const { service, server, caller } = await hostAndWindow(agent);
      let book: Question[] = [];
      const questions = { read: () => book, write: (next: Question[]) => void (book = next) };
      const cards = new UnwatchedCards({
        sessions: () => service.all,
        publish: (view, id) => new WindowQuestions({ questions, pollMs: 5 }).publish(view, id),
      });
      const first = viewer();
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: first.events });
      backend.bind({ id: 'ses_fixture_link_live', cwd: '/fixture' });
      void backend.prompt('do a thing').catch(() => undefined);
      expect(await until(() => first.asked.length === 1)).toBe(true);
      cards.reconcile();
      expect(book.length).toBe(0); // a viewer shows it
      caller.link.close();
      expect(await until(() => service.find('ses_fixture_link_live')?.viewers === 0)).toBe(true);
      cards.reconcile();
      expect(book.map((q) => [q.id, q.status, q.sessionId])).toStrictEqual([
        ['W1', 'open', 'ses_fixture_link_live'],
      ]);

      // A new window: it reads the live list before it opens anything.
      const fresh = new LinkCaller(await connectLink(server.address));
      const live = parseLiveEntries(await fresh.call('list'));
      expect(live.map((entry) => [entry.id, entry.status, entry.viewers])).toStrictEqual([
        ['ses_fixture_link_live', 'waiting', 0],
      ]);
      expect(liveActivity(live).get('ses_fixture_link_live')).toBe('waiting');

      // Answered on another device: the card gets allow_once and the turn goes on.
      book = book.map((q) => ({ ...q, status: 'answered' as const, answer: 'yes' as const }));
      expect(await until(() => agent.permissionOutcomes.length === 1)).toBe(true);
      expect(agent.permissionOutcomes[0]?.outcome).toStrictEqual({ outcome: 'selected', optionId: 'allow' });
      cards.close();
      fresh.link.close();
      await service.close(0);
      await server.close();
    });
  });
};
