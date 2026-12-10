/**
 * The five session tools (ADR 0021 stage 2): the inbox kinds and the token proof, the tool list, the
 * desk's rules (start policy, roots, child limit, memory, reach, data tier, notices), and the whole path
 * from a tool call through the inbox to a child on another launcher. Synthetic sessions and folders only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import type { AgentCommand, AgentHandle, NewSessionSpec, OpenAgentOptions } from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';

import {
  CONTROL_KINDS,
  controlInbox,
  proofOf,
  SESSION_KINDS,
  type ControlInbox,
  type ControlRequest,
} from '../../../src/core/control-inbox.ts';
import { handleControl, type ControlDeps } from '../../../src/core/self-control.ts';
import {
  capTail,
  DEFAULT_MAX_CHILDREN,
  DEFAULT_MAX_DEPTH,
  insideRoots,
  isBypassMode,
  latestAnswer,
  mainSessionLimits,
  memAvailableFrom,
  MIN_MEM_AVAILABLE_KIB,
  noticeFor,
  SessionDesk,
  startAsksPerson,
  type MainSessionLimits,
} from '../../../src/core/session-desk.ts';
import { parseSettings } from '../../../src/core/settings.ts';
import type { ListenPaths } from '../../../src/core/paths.ts';
import {
  lotsmanTools,
  TOOL_SESSION_READ,
  TOOL_SESSION_SEND,
  TOOL_SESSION_START,
  TOOL_SESSION_STOP,
  TOOL_SESSIONS_LIST,
} from '../../../src/frontends/cli/tools.ts';
import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';
import { TestSessionHost, type TestSessionHostOptions } from '../../support/session-host.ts';

const TOKEN = 'synthetic-main-token-0001';
const ROOT = '/synthetic/root';
const ALPHA: AgentCommand = { id: 'alpha', title: 'Alpha', program: '/synthetic/alpha', args: [] };
const BETA: AgentCommand = { id: 'beta', title: 'Beta', program: '/synthetic/beta', args: ['acp'] };
const AT = '2026-12-01T10:00:00.000Z';
/** The tool names ADR 0014 forbids: a tool that approves, presses or answers anything. */
const SELF_APPROVAL = /key|press|click|type_|action|approve|allow|answer|widget|activate/;

/** One of the person's own sessions, with an answer in it. Synthetic. */
function ownSession(id: string, answer: string): SessionRecord {
  const record = newSession({ id, agent: 'alpha', cwd: '/synthetic/own', title: `Own ${id}`, at: AT });
  record.turns.push(
    { kind: 'user', text: 'question', at: AT, prompt: true },
    { kind: 'agent', text: answer, at: AT },
  );
  return record;
}

function temp<T>(body: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-desk-'));
  return Promise.resolve(body(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** Each child gets its own in-process agent with its own session id: `ses_<launcher>_<n>`. */
function fixtureOpen(agents: FixtureAgent[], options: FixtureAgentOptions = {}) {
  return (command: AgentCommand, index: number) => {
    const agent = new FixtureAgent({ ...options, sessionId: `ses_${command.id}_${index + 1}` });
    agents.push(agent);
    return async (open: OpenAgentOptions): Promise<AgentHandle> => {
      const client = new AcpClient({ transport: agent.transport, gate: open.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
    };
  };
}

interface Rig {
  readonly host: TestSessionHost;
  readonly desk: SessionDesk;
  readonly agents: FixtureAgent[];
  /** A request as the main session's `lotsman mcp` files it, with the proof of `token`. */
  call(
    kind: ControlRequest['kind'],
    args?: Record<string, unknown>,
    token?: string,
  ): ReturnType<SessionDesk['handle']>;
  notices(): number;
}

function rig(
  options: Partial<TestSessionHostOptions> & {
    readonly limits?: Partial<MainSessionLimits>;
    readonly token?: string | null;
    readonly fixture?: FixtureAgentOptions;
  } = {},
): Rig {
  const agents: FixtureAgent[] = [];
  const host = new TestSessionHost({
    launchers: { alpha: ALPHA, beta: BETA },
    open: fixtureOpen(agents, options.fixture),
    defaultCwd: ROOT,
    ...options,
  });
  let noticed = 0;
  let minted = 0;
  const desk = new SessionDesk({
    host,
    token: options.token === undefined ? TOKEN : options.token,
    mint: () => `synthetic-session-token-${++minted}`,
    limits: { roots: [ROOT], maxChildren: DEFAULT_MAX_CHILDREN, ...options.limits },
    realpath: (path) => path,
    // A start that asks nobody answers as soon as it has an id; the 20 s bound never runs out here.
    sleep: () => new Promise(() => {}),
    onNotice: () => void noticed++,
  });
  host.desk = desk;
  let n = 0;
  return {
    host,
    desk,
    agents,
    call: (kind, args, token = TOKEN) => {
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
      return desk.handle({ id, kind, at: 0, ...(args ? { args } : {}), proof: proofOf(token, id) });
    },
    notices: () => noticed,
  };
}

const START = {
  settings: { agent: 'beta', cwd: `${ROOT}/repo`, mode: 'manual' },
  prompt: 'Count the files.',
};

export default async () => {
  await describe('session tools: the inbox', async () => {
    await it('carries the five kinds with their arguments and a proof, never the token', async () => {
      await temp(async (dir) => {
        expect([...SESSION_KINDS]).toStrictEqual([
          'session_start',
          'session_send',
          'session_read',
          'sessions_list',
          'session_stop',
        ]);
        for (const kind of SESSION_KINDS) expect(CONTROL_KINDS).toContain(kind);
        const inbox = controlInbox(dir);
        const id = inbox.submit('session_read', { args: { id: 'ses_x' }, token: TOKEN });
        const files = readdirSync(join(dir, 'control-requests'));
        const text = readFileSync(join(dir, 'control-requests', files[0]!), 'utf8');
        expect(text).not.toContain(TOKEN);
        const [request] = inbox.take();
        expect(request).toStrictEqual({
          id,
          kind: 'session_read',
          at: request!.at,
          args: { id: 'ses_x' },
          proof: proofOf(TOKEN, id),
        });
      });
    });

    await it('drops a screenshot or restart that carries arguments or a proof', async () => {
      await temp(async (dir) => {
        const inbox = controlInbox(dir);
        inbox.submit('screenshot', { args: { x: 1 } });
        inbox.submit('restart', { token: TOKEN });
        expect(inbox.take()).toStrictEqual([]);
      });
    });

    await it('a window with no session desk refuses every session kind, and one with a desk hands them over', async () => {
      const responses: { ok: boolean; text: string }[] = [];
      const deps: ControlDeps = {
        profile: 'default',
        version: 'v',
        screenshot: () => 'UE5H',
        restart: () => 'ok',
        confirm: async () => ({ type: 'not-run', outcome: { type: 'declined' } }),
        respond: (_id, response) => void responses.push(response),
      };
      for (const kind of SESSION_KINDS) await handleControl({ id: kind, kind, at: 0 }, deps);
      expect(responses.every((response) => !response.ok && response.text.startsWith('Refused'))).toBe(true);
      const r = rig();
      await handleControl(
        { id: 'r1', kind: 'sessions_list', at: 0, proof: proofOf(TOKEN, 'r1') },
        { ...deps, sessions: (request) => r.desk.handle(request) },
      );
      expect(responses.at(-1)).toStrictEqual({ ok: true, text: 'No sessions.', data: { sessions: [] } });
    });
  });

  await describe('session tools: the list', async () => {
    const listen = (dir: string): ListenPaths => ({
      stateDir: join(dir, 'state'),
      usersFile: join(dir, 'u.json'),
      profilesFile: join(dir, 'p.json'),
      tasksFile: join(dir, 't.json'),
      tasksDir: join(dir, 'tasks'),
    });

    await it('lists the five only for a main session, and none of them can approve anything', async () => {
      await temp(async (dir) => {
        const control = controlInbox(join(dir, 'state'));
        const plain = lotsmanTools(listen(dir), undefined, control).map((tool) => tool.name);
        const main = lotsmanTools(listen(dir), undefined, control, {}, TOKEN).map((tool) => tool.name);
        expect(main.filter((name) => !plain.includes(name))).toStrictEqual([
          TOOL_SESSION_START,
          TOOL_SESSION_SEND,
          TOOL_SESSION_READ,
          TOOL_SESSIONS_LIST,
          TOOL_SESSION_STOP,
        ]);
        for (const name of main) expect(SELF_APPROVAL.test(name)).toBe(false);
        expect(lotsmanTools(listen(dir), undefined, undefined, {}, TOKEN).map((t) => t.name)).toStrictEqual(
          lotsmanTools(listen(dir)).map((t) => t.name),
        );
      });
    });
  });

  await describe('session tools: the rules', async () => {
    await it('starts without asking only inside a root, in manual mode, on a known non-bypass agent mode', async () => {
      const spec = (mode: 'manual' | 'auto', cwd: string): NewSessionSpec => ({
        agent: { id: 'beta' },
        mode,
        cwd,
      });
      const facts = (agentMode: string | null) => ({ roots: [ROOT], agentMode, realpath: (p: string) => p });
      expect(startAsksPerson(spec('manual', `${ROOT}/repo`), facts('build'))).toBe(false);
      expect(startAsksPerson(spec('manual', ROOT), facts('build'))).toBe(false);
      expect(startAsksPerson(spec('auto', `${ROOT}/repo`), facts('build'))).toBe(true);
      expect(startAsksPerson(spec('manual', '/synthetic/elsewhere'), facts('build'))).toBe(true);
      expect(startAsksPerson(spec('manual', `${ROOT}-sibling`), facts('build'))).toBe(true);
      expect(startAsksPerson(spec('manual', `${ROOT}/repo`), facts(null))).toBe(true);
      expect(startAsksPerson(spec('manual', `${ROOT}/repo`), facts('bypassPermissions'))).toBe(true);
      for (const mode of ['yolo', 'dangerously-skip-permissions', 'full-access', 'acceptAll'])
        expect(isBypassMode(mode)).toBe(true);
      for (const mode of ['build', 'plan', 'default', 'ask']) expect(isBypassMode(mode)).toBe(false);
    });

    await it('follows a symlink before it decides a folder is inside a root', async () => {
      const links: Record<string, string> = { '/synthetic/link': '/synthetic/outside', [ROOT]: ROOT };
      const realpath = (path: string) => links[path] ?? path;
      expect(insideRoots('/synthetic/link', [ROOT], realpath)).toBe(false);
      expect(insideRoots(`${ROOT}/a`, ['/synthetic/link'], realpath)).toBe(false);
      expect(insideRoots('/synthetic/outside/a', ['/synthetic/link'], realpath)).toBe(true);
    });

    await it('reads MemAvailable, and the limits from the settings', async () => {
      expect(memAvailableFrom('MemTotal: 8000 kB\nMemAvailable:    2048000 kB\n')).toBe(2048000);
      expect(memAvailableFrom('MemTotal: 8000 kB\n')).toBe(null);
      expect(mainSessionLimits(undefined)).toStrictEqual({
        roots: [],
        maxChildren: DEFAULT_MAX_CHILDREN,
        maxDepth: DEFAULT_MAX_DEPTH,
      });
      expect(mainSessionLimits({ roots: [ROOT], maxChildren: 4, maxDepth: 3 })).toStrictEqual({
        roots: [ROOT],
        maxChildren: 4,
        maxDepth: 3,
      });
    });

    await it('keeps the tail of a long answer, cut at a character boundary', async () => {
      expect(capTail('short', 16)).toStrictEqual({ text: 'short', truncated: false });
      const cut = capTail(`${'a'.repeat(20)}ééé`, 10);
      expect(cut.truncated).toBe(true);
      expect(cut.text).toBe('…aééé');
      expect(new TextEncoder().encode(cut.text).length <= 10).toBe(true);
    });

    await it('reads the latest answer: the agent lines after the last prompt', async () => {
      const record = ownSession('ses_own_1', 'old answer');
      record.turns.push(
        { kind: 'user', text: 'again', at: AT, prompt: true },
        { kind: 'agent', text: 'new ', at: AT },
        { kind: 'agent', text: 'answer', at: AT },
        { kind: 'tool', text: 'read a file', at: AT },
        { kind: 'agent', text: 'done', at: AT },
      );
      expect(latestAnswer(record)).toBe('new answer\n\ndone');
    });

    await it('a notice is a finish, a wait for the person, or a failure', async () => {
      expect(noticeFor('running', { status: 'idle' })).toStrictEqual({ type: 'finished' });
      expect(noticeFor('running', { status: 'waiting' })).toStrictEqual({ type: 'waiting' });
      expect(noticeFor('running', { status: 'failed', failure: 'auth' })).toStrictEqual({
        type: 'failed',
        kind: 'auth',
      });
      expect(noticeFor('idle', { status: 'idle' })).toBe(null);
      expect(noticeFor('idle', { status: 'running' })).toBe(null);
    });

    await it('settings take mainSession per profile, strictly', async () => {
      const parsed = parseSettings(
        JSON.stringify({
          version: 1,
          agent: null,
          mainSession: { default: { roots: [ROOT], maxChildren: 3 } },
        }),
      );
      expect('settings' in parsed && parsed.settings.mainSession).toStrictEqual({
        default: { roots: [ROOT], maxChildren: 3 },
      });
      for (const bad of [
        { default: { roots: ['relative'] } },
        { default: { maxChildren: -1 } },
        { default: { grants: true } },
        { default: { maxDepth: 0 } },
      ])
        expect(
          'problem' in parseSettings(JSON.stringify({ version: 1, agent: null, mainSession: bad })),
        ).toBe(true);
    });

    await it('settings take maxDepth and the sessionTools scope (ADR 0023)', async () => {
      const parsed = parseSettings(
        JSON.stringify({
          version: 1,
          agent: null,
          sessionTools: 'main',
          mainSession: { default: { maxDepth: 3 } },
        }),
      );
      expect('settings' in parsed && parsed.settings.sessionTools).toBe('main');
      expect('settings' in parsed && parsed.settings.mainSession?.['default']?.maxDepth).toBe(3);
      expect(
        'problem' in parseSettings(JSON.stringify({ version: 1, agent: null, sessionTools: 'some' })),
      ).toBe(true);
    });
  });

  await describe('session tools: the desk', async () => {
    await it('refuses everything without a token, and a request with a wrong proof', async () => {
      const none = rig({ token: null });
      expect((await none.call('sessions_list')).ok).toBe(false);
      const r = rig();
      expect((await r.call('sessions_list', {}, 'another-token')).ok).toBe(false);
      expect((await r.desk.handle({ id: 'x', kind: 'sessions_list', at: 0 })).ok).toBe(false);
      expect((await r.call('sessions_list')).ok).toBe(true);
    });

    await it("reads the person's sessions but never sends to or stops them, and is never woken by them", async () => {
      const r = rig({ records: [ownSession('ses_own_1', 'the answer')], mainModel: 'paid-model' });
      const read = await r.call('session_read', { id: 'ses_own_1' });
      expect(read.ok).toBe(true);
      expect(read.text).toContain('the answer');
      expect((await r.call('session_send', { id: 'ses_own_1', message: 'hi' })).ok).toBe(false);
      expect((await r.call('session_stop', { id: 'ses_own_1' })).ok).toBe(false);
      expect((await r.call('session_stop', { id: 'ses_own_1', end: true })).ok).toBe(false);
      r.desk.observe('ses_own_1');
      expect(r.desk.takeNotices()).toBe(null);
      expect(r.notices()).toBe(0);
    });

    await it('withholds the text from a free or unknown model unless the session is public', async () => {
      const records = [ownSession('ses_own_1', 'private words')];
      for (const mainModel of [undefined, 'opencode/big-pickle']) {
        const read = await rig({ records, ...(mainModel ? { mainModel } : {}) }).call('session_read', {
          id: 'ses_own_1',
        });
        expect(read.ok).toBe(true);
        expect(read.text).not.toContain('private words');
        expect(read.data?.['withheld']).toBe(true);
      }
      const open = await rig({ records, dataTier: () => 'public' }).call('session_read', { id: 'ses_own_1' });
      expect(open.text).toContain('private words');
    });

    await it('asks the person outside the roots and starts nothing until they do', async () => {
      const r = rig();
      const answer = await r.call('session_start', {
        ...START,
        settings: { ...START.settings, cwd: '/synthetic/elsewhere' },
      });
      expect(answer.ok).toBe(true);
      expect(answer.data?.['status']).toBe('pending');
      expect(r.host.asked.length).toBe(1);
      expect(r.host.opened.length).toBe(0);
      expect(r.host.asked[0]!.prompt).toBe('Count the files.');
      r.host.asked[0]!.decline();
      await Promise.resolve();
      expect(r.desk.holds('ses_beta_1')).toBe(false);
    });

    await it('refuses bad settings, unknown arguments, a full limit and low memory', async () => {
      const r = rig({ limits: { maxChildren: 1 } });
      expect((await r.call('session_start', { ...START, settings: { agent: 'gamma' } })).ok).toBe(false);
      expect((await r.call('session_start', { ...START, extra: 1 })).ok).toBe(false);
      expect((await r.call('session_start', { settings: START.settings, prompt: ' ' })).ok).toBe(false);
      r.host.memAvailable = MIN_MEM_AVAILABLE_KIB - 1;
      expect((await r.call('session_start', START)).text).toContain('memory');
      r.host.memAvailable = null;
      expect((await r.call('session_start', START)).ok).toBe(false);
      r.host.memAvailable = MIN_MEM_AVAILABLE_KIB;
      // An asked start counts against the limit while the card waits.
      expect(
        (await r.call('session_start', { ...START, settings: { ...START.settings, mode: 'auto' } })).ok,
      ).toBe(true);
      expect((await r.call('session_start', START)).text).toContain('limit');
      expect(r.host.opened.length).toBe(0);
    });
  });

  await describe('session tools: every session, as a tree (ADR 0023)', async () => {
    await it('a child starts its own child, is its parent, and the tree stops at the depth limit', async () => {
      const r = rig({ mainModel: 'paid-model' });
      const child = await r.call('session_start', START);
      expect(child.data?.['id']).toBe('ses_beta_1');
      expect(r.host.parents.get('ses_beta_1')).toBe(null);
      const childToken = r.desk.issue(() => 'ses_beta_1');
      const grandchild = await r.call('session_start', START, childToken);
      expect(grandchild.data?.['id']).toBe('ses_beta_2');
      expect(r.host.parents.get('ses_beta_2')).toBe('ses_beta_1');
      expect(r.desk.holds('ses_beta_2', 'ses_beta_1')).toBe(true);
      expect(r.desk.holds('ses_beta_2')).toBe(false);
      expect(r.desk.holderOf('ses_beta_2')).toBe('ses_beta_1');
      const deepToken = r.desk.issue(() => 'ses_beta_2');
      const deep = await r.call('session_start', START, deepToken);
      expect(deep.ok).toBe(false);
      expect(deep.text).toContain('2 deep');
      expect(r.host.opened.length).toBe(2);
    });

    await it('a session reaches only its own subtree; the main session reaches all of its tree', async () => {
      const r = rig({ records: [ownSession('ses_own_1', 'the answer')], mainModel: 'paid-model' });
      await r.call('session_start', START);
      const childToken = r.desk.issue(() => 'ses_beta_1');
      await r.call('session_start', START, childToken);
      await r.host.settle('ses_beta_1');
      await r.host.settle('ses_beta_2');

      const listed = await r.call('sessions_list', {}, childToken);
      expect(listed.text).toContain('ses_beta_2');
      expect(listed.text).not.toContain('ses_beta_1 ');
      expect(listed.text).not.toContain('ses_own_1');
      expect((await r.call('session_read', { id: 'ses_own_1' }, childToken)).ok).toBe(false);
      expect((await r.call('session_send', { id: 'ses_beta_1', message: 'hi' }, childToken)).ok).toBe(false);
      expect((await r.call('session_send', { id: 'ses_beta_2', message: 'hi' }, childToken)).ok).toBe(true);

      // The main session: its child's child is in its tree, the person's session is read-only.
      expect((await r.call('session_send', { id: 'ses_beta_2', message: 'and you?' })).ok).toBe(true);
      expect((await r.call('session_read', { id: 'ses_own_1' })).ok).toBe(true);
      const all = await r.call('sessions_list');
      expect(all.text).toContain('under ses_beta_1');
    });

    await it("a child's notice goes to its parent, not to the main session", async () => {
      const r = rig({ mainModel: 'paid-model' });
      await r.call('session_start', START);
      await r.host.settle('ses_beta_1');
      r.desk.takeNotices();
      const childToken = r.desk.issue(() => 'ses_beta_1');
      await r.call('session_start', START, childToken);
      await r.host.settle('ses_beta_2');
      expect(r.desk.noticeHolders()).toStrictEqual(['ses_beta_1']);
      expect(r.desk.takeNotices()).toBe(null);
      expect(r.desk.takeNotices('ses_beta_1')).toBe('Session Count the files.: finished.');
      expect(r.desk.noticesPending).toBe(false);
    });

    await it('refuses a revoked token, and one whose chat has no session yet', async () => {
      const r = rig();
      const early = r.desk.issue(() => null);
      expect((await r.call('sessions_list', {}, early)).text).toContain('no id yet');
      const gone = r.desk.issue(() => 'ses_x');
      r.desk.revoke(gone);
      expect((await r.call('sessions_list', {}, gone)).ok).toBe(false);
      // No main token: a session token alone still serves.
      const solo = rig({ token: null });
      const own = solo.desk.issue(() => 'ses_solo');
      expect((await solo.call('sessions_list', {}, own)).ok).toBe(true);
    });
  });

  await describe('session tools: a child on another launcher, end to end', async () => {
    await it('starts on beta through the inbox, notices the finish, reads, sends, stops', async () => {
      await temp(async (dir) => {
        const r = rig({
          mainModel: 'paid-model',
          dataTier: () => 'public',
          fixture: { chunks: ['Forty-two ', 'files.'] },
        });
        const inbox: ControlInbox = controlInbox(dir);
        // The window's side: every poll of the tool serves what is in the inbox, like `serveSelfControl`.
        const pump = async () => {
          for (const request of inbox.take()) inbox.respond(request.id, await r.desk.handle(request));
        };
        const tools = lotsmanTools(
          { stateDir: dir, usersFile: '', profilesFile: '', tasksFile: '', tasksDir: join(dir, 'tasks') },
          undefined,
          inbox,
          { maxPolls: 50, sleep: pump },
          TOKEN,
        );
        const tool = (name: string) => tools.find((candidate) => candidate.name === name)!;

        const started = await tool(TOOL_SESSION_START).run(START);
        expect(started.data?.['status']).toBe('started');
        const id = started.data?.['id'] as string;
        expect(id).toBe('ses_beta_1');
        expect(r.host.opened).toStrictEqual([BETA]);
        expect(r.desk.holds(id)).toBe(true);

        await r.host.settle(id);
        expect(r.desk.takeNotices()).toBe('Session Count the files.: finished.');
        expect(r.desk.takeNotices()).toBe(null);

        const listed = await tool(TOOL_SESSIONS_LIST).run({});
        expect(listed.text).toContain(`${id}  idle  beta  held`);

        const read = await tool(TOOL_SESSION_READ).run({ id });
        expect(read.text).toContain('Latest answer:\nForty-two files.');

        const sent = await tool(TOOL_SESSION_SEND).run({ id, message: 'And the folders?' });
        expect(sent.data?.['status']).toBe('sent');
        await r.host.settle(id);
        expect(r.agents[0]!.sent.filter((entry) => entry.method === 'session/prompt').length).toBe(2);
        expect(r.desk.takeNotices()).toBe('Session Count the files.: finished.');

        const ended = await tool(TOOL_SESSION_STOP).run({ id, end: true });
        expect(ended.data?.['status']).toBe('ended');
        await expect(tool(TOOL_SESSION_SEND).run({ id, message: 'more' })).rejects.toThrow();
        expect((await tool(TOOL_SESSION_READ).run({ id })).text).toContain(': ended.');
        expect(r.desk.takeNotices()).toBe(null);
      });
    });

    await it('stop cancels the running turn of a held child, and the end of that turn is its notice', async () => {
      const r = rig({ fixture: { holdTurn: true }, mainModel: 'paid-model' });
      const started = await r.call('session_start', START);
      const id = started.data?.['id'] as string;
      expect(r.host.live(id)?.status).toBe('running');
      const stopped = await r.call('session_stop', { id });
      expect(stopped.data?.['status']).toBe('cancelled');
      await r.host.settle(id);
      expect(r.desk.takeNotices()).toBe('Session Count the files.: finished.');
    });
  });
};
