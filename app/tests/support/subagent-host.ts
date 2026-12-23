/**
 * A host as `listen` runs one, with a chat whose agent has subagents (ADR 0051), and ways in for a window and a
 * phone. A real store, a real link on loopback, a fixture agent; synthetic only.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

import { FixtureAgent, type FixtureAgentOptions } from './fixture-agent.ts';

export const ROOT = 'ses_fixture_root';
export const CHILD = 'ses_fixture_child_1';
export const NAME = 'Count the colours';
export const TASK = 'Read colours.txt and count the lines.';
export const OPTIONS = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];

export const until = async (done: () => boolean, ms = 4000): Promise<boolean> => {
  for (let i = 0; i < ms && !done(); i += 5) await new Promise((r) => setTimeout(r, 5));
  return done();
};
export const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

export function viewer() {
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

export const words = (entries: readonly TranscriptEntry[]): string[] =>
  entries.map((entry) => `${entry.kind}: ${parseOrigin(entry.text)?.body ?? entry.text}`);

/** A host on a store of its own, as `listen` runs one, with the parent's session open and at rest. */
export async function host(
  fixture: FixtureAgentOptions = {},
  dir = mkdtempSync(join(tmpdir(), 'lotsman-sub-')),
  /** `closed`: the chat is only on record, as after a restart. */
  chat: 'open' | 'closed' | 'supervised' = 'open',
  options: Partial<Omit<AgentSessionOptions, 'events' | 'command'>> = {},
) {
  // One process per connection; `agents.at(-1)` is the one that runs.
  const agents: FixtureAgent[] = [];
  const store = createSessionStore(join(dir, 'sessions.json'));
  const writer = createTurnWriter(store);
  if (!store.get(ROOT))
    store.create(
      newSession({ id: ROOT, agent: 'opencode', cwd: '/fixture', at: '2026-12-01T10:00:00.000Z' }),
    );
  const service: SessionService = new SessionService({
    subagent: storedSubagent(store, writer, boundSession),
    resume: (id) => {
      const record = store.get(id);
      if (!record) return null;
      return { options: optionsFor({ command: OPENCODE_COMMAND }), session: boundSession(record) };
    },
    build: (options) =>
      new AgentSession({
        ...options,
        open: async (o) => {
          const agent = new FixtureAgent({
            capabilities: { loadSession: true, sessionCapabilities: { close: {}, resume: {} } },
            ...fixture,
          });
          agents.push(agent);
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
    ...options,
  });
  const parent = viewer();
  const made = service.host({ ...optionsFor({ command: OPENCODE_COMMAND }), events: parent.events });
  if (chat !== 'closed') {
    made.view.bind({
      id: ROOT,
      cwd: '/fixture',
      agent: { id: 'opencode' },
      ...(chat === 'supervised' ? { supervised: true as const } : {}),
    });
    await made.view.prompt('delegate it');
  } else await service.release(made.hosted);
  const tell = async (event: Record<string, unknown>, child = CHILD) => {
    agents.at(-1)!.pushNotification(CHILD_UPDATE_METHOD, {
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
    agents.at(-1)!.pushUpdate(ROOT, {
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
    const outcome = agents.at(-1)!.requestPermission({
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
    get agent() {
      return agents.at(-1)!;
    },
    agents,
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
export const openAsWindow = async (h: Awaited<ReturnType<typeof host>>, id = CHILD) => {
  const { caller, seen } = await h.join();
  const raw = new RemoteBackend(caller, { command: OPENCODE_COMMAND, events: seen.events });
  const backend: ChatBackend = asChatBackend(raw);
  backend.bind(boundSession(h.store.get(id)!));
  await until(() => backend.snapshot.subagent !== undefined);
  return { caller, seen, backend };
};

export const refusal = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => '',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
