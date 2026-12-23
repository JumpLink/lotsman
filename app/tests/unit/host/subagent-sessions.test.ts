/**
 * A subagent as a session of its own (ADR 0051 step 2): its record, its page over the host link, the stop and
 * the question on two surfaces. A real store, a real link on loopback, a fixture agent; synthetic only.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import { CHILD_UPDATE_METHOD } from '@lotsman/acp/child-sessions';
import {
  AgentSession,
  LinkCaller,
  OPENCODE_COMMAND,
  RemoteBackend,
  SessionService,
  UnwatchedCards,
  asChatBackend,
  boundSession,
  callHost,
  connectLink,
  listenLink,
  parseOrigin,
  serveHostLink,
  storedSubagent,
  type AgentSessionOptions,
  type AgentSnapshot,
  type ChatBackend,
  type PermissionQuestion,
  type Principal,
  transcriptHistory,
} from '@lotsman/core';
import {
  createSessionStore,
  createTurnWriter,
  newSession,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ROOT = 'ses_fixture_root';
const CHILD = 'ses_fixture_child_1';
const NAME = 'Count the colours';
const TASK = 'Read colours.txt and count the lines.';
const OPTIONS = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];

const until = async (done: () => boolean, ms = 4000): Promise<boolean> => {
  for (let i = 0; i < ms && !done(); i += 5) await new Promise((r) => setTimeout(r, 5));
  return done();
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

function viewer() {
  const snapshots: AgentSnapshot[] = [];
  const entries: TranscriptEntry[] = [];
  const asked: PermissionQuestion[] = [];
  const settled: (string | null)[] = [];
  let answer: (option: string | null) => void = () => undefined;
  return {
    snapshots,
    entries,
    asked,
    settled,
    answer: (option: string | null) => answer(option),
    events: {
      onSnapshot: (snapshot: AgentSnapshot) => void snapshots.push(snapshot),
      onEntries: (batch: TranscriptEntry[]) => void entries.push(...batch),
      onPermissionSettled: (_id: string, option: string | null) => void settled.push(option),
      onPermission: (question: PermissionQuestion) =>
        new Promise<string | null>((resolve) => {
          asked.push(question);
          answer = resolve;
        }),
    },
  };
}

const words = (entries: readonly TranscriptEntry[]): string[] =>
  entries.map((entry) => `${entry.kind}: ${parseOrigin(entry.text)?.body ?? entry.text}`);

/** A host on a store of its own, as `listen` runs one, with the parent's session open and at rest. */
async function host(fixture: FixtureAgentOptions = {}, dir = mkdtempSync(join(tmpdir(), 'lotsman-sub-'))) {
  const agent = new FixtureAgent({
    capabilities: { sessionCapabilities: { close: {}, resume: {} } },
    ...fixture,
  });
  const store = createSessionStore(join(dir, 'sessions.json'));
  const writer = createTurnWriter(store);
  if (!store.get(ROOT))
    store.create(
      newSession({ id: ROOT, agent: 'opencode', cwd: '/fixture', at: '2026-12-01T10:00:00.000Z' }),
    );
  const service: SessionService = new SessionService({
    subagent: storedSubagent(store, writer, boundSession),
    build: (options) =>
      new AgentSession({
        ...options,
        open: async (o) => {
          const client = new AcpClient({ transport: agent.transport, gate: o.gate });
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
        },
      }),
  });
  const optionsFor = (spec: { command: AgentSessionOptions['command'] }) => ({
    ...spec,
    inlinePermissions: true,
    permissionMode: 'auto' as const,
    append: (id: string, entries: TranscriptEntry[]) => writer.append(id, entries),
    create: (record: Parameters<SessionStore['create']>[0]) => {
      writer.flush();
      store.create(record);
    },
    history: transcriptHistory(store, writer),
  });
  const parent = viewer();
  const made = service.host({ ...optionsFor({ command: OPENCODE_COMMAND }), events: parent.events });
  made.view.bind({ id: ROOT, cwd: '/fixture', agent: { id: 'opencode' } });
  await made.view.prompt('delegate it');
  const tell = async (event: Record<string, unknown>, child = CHILD) => {
    agent.pushNotification(CHILD_UPDATE_METHOD, {
      rootSessionId: ROOT,
      childSessionId: child,
      parentSessionId: ROOT,
      depth: 1,
      title: NAME,
      ...event,
    });
    await tick();
  };
  const start = async (child = CHILD) => {
    agent.pushUpdate(ROOT, {
      sessionUpdate: 'tool_call',
      toolCallId: `call_${child}`,
      title: 'subagent',
      kind: 'think',
      status: 'in_progress',
      rawInput: { agent: 'general', description: NAME, prompt: TASK },
    });
    await tick();
    await tell({ type: 'status', status: 'created' }, child);
    await tell({ type: 'status', status: 'running' }, child);
  };
  const says = (text: string, child = CHILD) =>
    tell(
      { type: 'update', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
      child,
    );
  const ask = async (title = `${NAME}: write note.txt`, child = CHILD) => {
    const outcome = agent.requestPermission({
      sessionId: ROOT,
      toolCall: { toolCallId: `${child}:call_9`, title, kind: 'edit', status: 'pending', rawInput: {} },
      options: OPTIONS,
    });
    await tick();
    return outcome;
  };
  let principal: Principal = { kind: 'person' };
  const server = await listenLink((link) =>
    serveHostLink(link, {
      service,
      optionsFor,
      principal: () => principal,
      // As the app's: only what this host's own record says.
      resume: () => null,
    }),
  );
  /** Another process: a window or, with `as`, a phone. */
  const join_ = async (as: Principal = { kind: 'person' }) => {
    principal = as;
    const caller = new LinkCaller(await connectLink(server.address));
    const seen = viewer();
    return { caller, seen };
  };
  return {
    agent,
    dir,
    store,
    writer,
    service,
    parent,
    chat: made,
    tell,
    start,
    says,
    ask,
    join: join_,
    end: (status = 'completed', child = CHILD) => tell({ type: 'status', status }, child),
    turns: (id = CHILD) => (writer.flush(), store.get(id)?.turns ?? []),
    close: async (keep = false) => {
      await service.close(0);
      writer.flush();
      await server.close();
      if (!keep) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A window's way in: a chat of its own first, then the session it opens. */
const openAsWindow = async (h: Awaited<ReturnType<typeof host>>, id = CHILD) => {
  const { caller, seen } = await h.join();
  const raw = new RemoteBackend(caller, { command: OPENCODE_COMMAND, events: seen.events });
  const backend: ChatBackend = asChatBackend(raw);
  backend.bind(boundSession(h.store.get(id)!));
  await until(() => backend.snapshot.subagent !== undefined);
  return { caller, seen, backend };
};

const refusal = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => '',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

export default async function run(): Promise<void> {
  await describe('subagent sessions — the record', async () => {
    await it('is written by the parent’s host: the task first, what it did, and its end', async () => {
      const h = await host();
      await h.start();
      await h.says('One, two. ');
      await h.says('Three lines.');
      const record = h.store.get(CHILD)!;
      expect([record.parent, record.agentChild, record.agent, record.cwd, record.agentTitle]).toStrictEqual([
        ROOT,
        true,
        'opencode',
        '/fixture',
        NAME,
      ]);
      // An agent wrote the task, not the person.
      expect(parseOrigin(h.turns()[0]!.text)?.from.session).toBe(OPENCODE_COMMAND.title ?? 'opencode');
      await h.end();
      expect(words(h.turns()).slice(0, 3)).toStrictEqual([
        `user: ${TASK}`,
        'agent: One, two. ',
        'agent: Three lines.',
      ]);
      expect((h.turns().at(-1)?.task as { state?: string } | undefined)?.state).toBe('completed');
      // Nobody reads it, so it costs no slot.
      await tick();
      expect(h.service.find(CHILD)).toBe(undefined);
      expect(h.service.status(ROOT)).toBe('idle');
      await h.close();
    });

    await it('one that runs again goes on in the same record, and says its task once', async () => {
      const h = await host();
      await h.start();
      await h.end();
      await h.tell({ type: 'status', status: 'running' });
      await h.says('Again.');
      expect(h.service.status(CHILD)).toBe('running');
      await h.end('interrupted');
      const turns = h.turns();
      expect(turns.filter((entry) => entry.kind === 'user').length).toBe(1);
      expect(
        turns
          .filter((entry) => entry.task)
          .map((entry) => (entry.task as { state?: string } | undefined)?.state),
      ).toStrictEqual(['completed', 'stopped']);
      expect(h.store.all().length).toBe(2);
      await h.close();
    });

    await it('Claude’s later run of the same one is the same session, and a replayed one is none', async () => {
      const h = await host();
      const id = 'a0fixture';
      const spawn = (run: string, prompt?: string) =>
        h.agent.pushUpdate(ROOT, {
          sessionUpdate: 'subagent_spawned',
          subagentSessionId: run,
          name: NAME,
          task: TASK,
          ...(prompt ? { prompt } : {}),
          capabilities: {},
        });
      const over = (run: string) =>
        h.agent.pushUpdate(ROOT, {
          sessionUpdate: 'subagent_state_update',
          subagentSessionId: run,
          state: 'completed',
        });
      const say = (run: string, text: string) =>
        h.agent.pushUpdate(run, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
      spawn(id, TASK);
      say(id, 'First.');
      over(id);
      await tick();
      spawn(`${id}:generation:2`, 'And the blue ones?');
      say(`${id}:generation:2`, 'Second.');
      over(`${id}:generation:2`);
      await tick();
      expect(words(h.turns(id)).filter((line) => !line.startsWith('system'))).toStrictEqual([
        `user: ${TASK}`,
        'agent: First.',
        'user: And the blue ones?',
        'agent: Second.',
      ]);
      expect(h.store.all().length).toBe(2);
      await h.close();
    });

    await it('an id that another conversation has is never written to', async () => {
      const h = await host();
      const at = '2026-12-01T09:00:00.000Z';
      const other = (id: string, more: object) =>
        h.store.create({ ...newSession({ id, agent: 'opencode', cwd: '/fixture', at }), ...more });
      other('ses_other', {});
      other('ses_others_child', { parent: 'ses_other', agentChild: true });
      other('ses_other_agent', { parent: ROOT, agentChild: true, agent: 'claude' });
      for (const id of ['ses_other', 'ses_others_child', 'ses_other_agent']) {
        await h.start(id);
        await h.says('not yours', id);
        expect(h.turns(id).length).toBe(0);
        expect(h.service.find(id)).toBeUndefined();
      }
      // Nor does its question stand on that one's page, which somebody may be reading.
      const page = h.service.join('ses_others_child')!;
      page.attach(viewer().events);
      await h.start('ses_others_child');
      void h.ask('write note.txt', 'ses_others_child');
      expect(await until(() => h.parent.asked.length === 1)).toBe(true);
      expect(h.parent.asked[0]?.view.childSession).toBeUndefined();
      expect(page.controller.permissionWaiting).toBe(false);
      expect(page.controller.turnRunning).toBe(false);
      h.parent.answer(null);
      // Its own conversation is not its subagent either.
      const before = h.turns(ROOT).length;
      await h.start(ROOT);
      await h.says('not a child', ROOT);
      expect(h.turns(ROOT).some((entry) => entry.text.includes('not a child'))).toBe(false);
      expect(h.store.get(ROOT)?.agentChild).toBeUndefined();
      expect(before > 0).toBe(true);
      await h.end();
    });

    await it('one cut off with its host is marked as stopped when it is opened, once', async () => {
      const first = await host();
      await first.start();
      await first.says('Half');
      first.writer.flush();
      const file = first.store.get(CHILD)!;
      await first.close(true);
      // As a crash leaves it: without the line of its end.
      first.store.remove(CHILD);
      first.store.create({ ...file });
      const h = await host({}, first.dir);
      expect(h.service.status(CHILD)).toBe(null);
      const { seen, caller, backend } = await openAsWindow(h);
      expect(await until(() => seen.entries.length === 1)).toBe(true);
      expect((seen.entries[0]?.task as { state?: string } | undefined)?.state).toBe('stopped');
      expect(h.store.get(CHILD)?.updatedAt).toBe(file.updatedAt);
      expect(backend.turnRunning).toBe(false);
      caller.link.close();
      expect(await until(() => h.service.find(CHILD) === undefined)).toBe(true);
      const again = await openAsWindow(h);
      await tick();
      expect(again.seen.entries).toStrictEqual([]);
      again.caller.link.close();
      await h.close();
    });

    await it('goes with its parent, and the list never reads its transcript', async () => {
      const h = await host();
      await h.start();
      await h.says('Three lines.');
      await h.end();
      h.writer.flush();
      expect(h.store.all().find(({ id }) => id === CHILD)?.turns).toStrictEqual([]);
      expect(h.turns().length > 1).toBe(true);
      h.store.create({
        ...newSession({ id: 'ses_own', agent: 'pi', cwd: '/fixture', at: '2026-12-01T10:00:00.000Z' }),
        parent: ROOT,
      });
      expect(h.store.remove(ROOT)).toBe(true);
      // A session the person's agent started through Lotsman is one of its own and stays.
      expect(h.store.all().map(({ id }) => id)).toStrictEqual(['ses_own']);
      expect(h.store.get(CHILD)).toBe(undefined);
      await h.close();
    });
  });

  await describe('subagent sessions — another process looks at one', async () => {
    await it('it follows the stream, cannot write, and leaving changes nothing', async () => {
      const h = await host();
      await h.start();
      const { caller, seen, backend } = await openAsWindow(h);
      expect(backend.turnRunning).toBe(true);
      expect(backend.snapshot.subagent).toStrictEqual({ canStop: true });
      await h.says('Three lines.');
      expect(await until(() => words(seen.entries).includes('agent: Three lines.'))).toBe(true);
      const prompts = h.agent.prompts.length;
      expect((await refusal(backend.prompt('Hello?'))).length > 0).toBe(true);
      const direct = await callHost(h.service, { kind: 'person' }, 'prompt', { id: CHILD, text: 'Hello?' });
      expect(direct.ok).toBe(false);
      expect(h.agent.prompts.length).toBe(prompts);
      caller.link.close();
      await tick();
      expect(h.service.status(CHILD)).toBe('running');
      await h.close();
    });

    await it('Stop ends the subagent, not its parent', async () => {
      const h = await host();
      await h.start();
      const { caller, backend } = await openAsWindow(h);
      backend.stop();
      expect(await until(() => h.agent.closedSessions.length === 1)).toBe(true);
      expect(h.agent.closedSessions).toStrictEqual([CHILD]);
      await h.end('interrupted');
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(h.service.find(ROOT)).toBe(h.chat.hosted);
      expect(backend.snapshot.subagent).toStrictEqual({ canStop: false });
      caller.link.close();
      await h.close();
    });

    await it('an agent that offers no stop is not asked, and the call says why', async () => {
      const h = await host({ capabilities: { sessionCapabilities: { resume: {} } } });
      await h.start();
      const { caller, backend } = await openAsWindow(h);
      expect(backend.snapshot.subagent).toStrictEqual({ canStop: false });
      for (const op of ['cancel', 'stop'] as const)
        expect((await callHost(h.service, { kind: 'person' }, op, { id: CHILD })).ok).toBe(false);
      backend.stop();
      await tick();
      expect(h.agent.closedSessions).toStrictEqual([]);
      expect(h.service.status(CHILD)).toBe('running');
      caller.link.close();
      await h.close();
    });

    await it('Claude’s is cancelled by the id of its present run, once Lotsman’s lines say they are there', async () => {
      for (const stopSubagent of [true, false]) {
        const h = await host({ stopSubagent });
        for (const run of ['a0', 'a0:generation:2']) {
          h.agent.pushUpdate(ROOT, {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: run,
            name: NAME,
            capabilities: {},
          });
          if (run === 'a0')
            h.agent.pushUpdate(ROOT, {
              sessionUpdate: 'subagent_state_update',
              subagentSessionId: run,
              state: 'completed',
            });
        }
        await tick();
        expect(h.service.find('a0')?.controller.snapshot.subagent).toStrictEqual({ canStop: stopSubagent });
        h.service.find('a0')?.controller.stop();
        await tick();
        expect(h.agent.cancels).toStrictEqual(stopSubagent ? ['a0:generation:2'] : []);
        await h.close();
      }
    });

    await it('a refused stop is taken back and said in the parent’s chat', async () => {
      const h = await host({ refuseClose: true });
      await h.start();
      h.service.find(CHILD)?.controller.stop();
      expect(await until(() => h.service.find(CHILD)?.controller.snapshot.subagent?.canStop === false)).toBe(
        true,
      );
      expect(h.service.status(CHILD)).toBe('running');
      await h.close();
    });

    await it('a question stands in both places, in Auto too; the first answer takes both cards', async () => {
      for (const where of ['page', 'parent'] as const) {
        const h = await host();
        await h.start();
        const { caller, seen } = await openAsWindow(h);
        const outcome = h.ask();
        expect(await until(() => seen.asked.length === 1 && h.parent.asked.length === 1)).toBe(true);
        expect([h.service.status(CHILD), h.service.status(ROOT)]).toStrictEqual(['waiting', 'waiting']);
        (where === 'page' ? seen : h.parent).answer('once');
        expect(await outcome).toStrictEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
        const other = where === 'page' ? h.parent : seen;
        expect(await until(() => other.settled.length === 1)).toBe(true);
        expect(h.service.find(CHILD)?.openCards).toStrictEqual([]);
        expect(h.chat.hosted.openCards).toStrictEqual([]);
        // On record in both, once each.
        for (const id of [ROOT, CHILD])
          expect(h.turns(id).filter((entry) => entry.text.startsWith('allowed once')).length).toBe(1);
        caller.link.close();
        await h.close();
      }
    });

    await it('Stop on the page answers its open question with a no', async () => {
      const h = await host();
      await h.start();
      const { caller, seen, backend } = await openAsWindow(h);
      const outcome = h.ask();
      await until(() => seen.asked.length === 1);
      backend.stop();
      expect(await outcome).toStrictEqual({ outcome: { outcome: 'cancelled' } });
      expect(h.chat.hosted.openCards).toStrictEqual([]);
      caller.link.close();
      await h.close();
    });

    await it('a question nobody is shown is published once', async () => {
      const h = await host();
      await h.start();
      h.chat.view.detach();
      const published: string[] = [];
      const cards = new UnwatchedCards({
        sessions: () => h.service.all,
        publish: (_view, id) => {
          published.push(id);
          return { id: 'W1', watch: () => () => undefined, settle: () => undefined } as never;
        },
      });
      void h.ask();
      await until(() => h.service.status(CHILD) === 'waiting');
      cards.reconcile();
      expect(published).toStrictEqual([ROOT]);
      cards.close();
      await h.close();
    });

    await it('a phone reads one that has ended with the right to view, and stops none without its right', async () => {
      const h = await host();
      await h.start();
      const view: Principal = { kind: 'device', id: 'phone', rights: ['view'] };
      const live = await h.join(view);
      const follow = asChatBackend(
        new RemoteBackend(
          live.caller,
          { command: OPENCODE_COMMAND, events: live.seen.events },
          { resume: CHILD },
        ),
      );
      expect(await until(() => follow.turnRunning)).toBe(true);
      follow.stop();
      await tick();
      expect(h.agent.closedSessions).toStrictEqual([]);
      await h.end();
      live.caller.link.close();
      await until(() => h.service.find(CHILD) === undefined);
      const later = await h.join(view);
      const read = asChatBackend(
        new RemoteBackend(
          later.caller,
          { command: OPENCODE_COMMAND, events: later.seen.events },
          { resume: CHILD },
        ),
      );
      expect(await until(() => read.snapshot.sessionId === CHILD)).toBe(true);
      expect(read.snapshot.subagent).toStrictEqual({ canStop: false });
      later.caller.link.close();
      await h.close();
    });
  });
}
