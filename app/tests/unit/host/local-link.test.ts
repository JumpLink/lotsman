import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  LinkCaller,
  OPENCODE_COMMAND,
  CHAT_BACKEND_METHODS,
  OwnFolderError,
  RemoteBackend,
  SessionService,
  asChatBackend,
  connectLink,
  listenLink,
  parseFolderAnswer,
  readHostFile,
  remoteBackends,
  serveHostLink,
  UnwatchedCards,
  WindowQuestions,
  liveActivity,
  parseLeftTurns,
  parseLiveEntries,
  writeHostFile,
  type DeviceRight,
  type Question,
  type AgentSessionOptions,
  type AgentSnapshot,
  type Frame,
  type FrameLink,
  type HostFolderOffer,
  type OwnFolderProblem,
  type Principal,
  type PermissionQuestion,
} from '@lotsman/core';

import { proofOf } from '../../../src/core/control-inbox.ts';
import { vouchedOf, vouchFor, withMainToken, withSessionToken } from '../../../src/core/main-session.ts';
import { OWN_MCP_NAME } from '../../../src/core/own-mcp.ts';
import { FixtureAgent } from '../../support/fixture-agent.ts';

const OPTIONS = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
];

const until = async (done: () => boolean, ms = 4000): Promise<boolean> => {
  for (let i = 0; i < ms && !done(); i += 5) await new Promise((r) => setTimeout(r, 5));
  return done();
};

const MODELS = {
  type: 'select' as const,
  id: 'model',
  name: 'Model',
  category: 'model',
  currentValue: 'large',
  options: [
    { value: 'large', name: 'Large' },
    { value: 'small', name: 'Small' },
  ],
};

/** A host process and a window process, in one: a service behind a link, and a caller in front. */
async function hostAndWindow(agent: FixtureAgent, extra: Partial<Parameters<typeof serveHostLink>[1]> = {}) {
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
      ...extra,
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
  await describe('a chat in the host, as its surface reads it', async () => {
    await it('has the model row, before anything came and after', async () => {
      const { service, server, caller } = await hostAndWindow(new FixtureAgent({ configOptions: [MODELS] }));
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: viewer().events });
      expect(backend.configRow.controls).toStrictEqual([]);
      backend.startConversation('/fixture');
      await backend.prompt('hello');
      const there = service.all[0]!.controller.configRow;
      expect(there.controls.length).toBe(1);
      expect(await until(() => backend.configRow.controls.length === 1)).toBe(true);
      expect(backend.configRow).toStrictEqual(JSON.parse(JSON.stringify(there)) as typeof there);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('sends the message also when the surface fails at its context', async () => {
      const { service, server, caller, stored } = await hostAndWindow(new FixtureAgent());
      const backend = remoteBackends(caller)({
        command: OPENCODE_COMMAND,
        events: viewer().events,
        turnContext: () => {
          throw new Error('synthetic');
        },
      });
      backend.startConversation('/fixture');
      await backend.prompt('hello');
      expect(stored.some((entry) => entry.kind === 'user')).toBe(true);
      caller.link.close();
      await service.close(0);
      await server.close();
    });
  });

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
    await it('the host can end when a window left in the middle of an answer', async () => {
      const links: FrameLink[] = [];
      const server = await listenLink((link) => void links.push(link));
      const socket = connect({ host: '127.0.0.1', port: server.address.port });
      // It never reads, so the answer is still on its way when it goes.
      socket.pause();
      socket.on('error', () => undefined);
      socket.write(`${JSON.stringify({ hello: server.address.token })}\n`);
      expect(await until(() => links.length === 1)).toBe(true);
      for (let i = 0; i < 4; i++) links[0]!.send({ text: 'x'.repeat(4 * 1024 * 1024) });
      // Its goodbye first, then the reset: the write fails after the host has read the end.
      socket.end();
      await new Promise((resolve) => setTimeout(resolve, 50));
      socket.destroy();
      expect(await until(() => links[0]!.closed)).toBe(true);
      let ended = false;
      void server.close().then(() => (ended = true));
      expect(await until(() => ended, 1500)).toBe(true);
    });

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

    await it('a turn runs from the moment its prompt goes out, also when the host refuses it', async () => {
      const { service, server, caller } = await hostAndWindow(new FixtureAgent());
      const v = viewer();
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: v.events });
      backend.bind({ id: 'ses_fixture_link_2', cwd: '/fixture' });
      const sent = backend.prompt('do a thing');
      // A window puts a hidden chat at rest away, and this one's message has not even left yet.
      expect(backend.turnRunning).toBe(true);
      await sent;
      expect(await until(() => !backend.turnRunning)).toBe(true);
      const seen = v.snapshots.length;
      const refused = backend.prompt(' ');
      expect(backend.turnRunning).toBe(true);
      await refused.catch(() => undefined);
      expect(backend.turnRunning).toBe(false);
      // Whoever draws it hears that it is over.
      expect(v.snapshots.length).toBe(seen + 1);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    /** A host that makes worktrees for new chats (ADR 0060), and what became of each. */
    const maker = () => {
      const log: string[] = [];
      let release: () => void = () => undefined;
      const makeOwnFolder: AgentSessionOptions['makeOwnFolder'] = async (cwd, { branch }, signal) => {
        log.push(`asked for ${branch} from ${cwd}`);
        if (branch === 'taken') throw new OwnFolderError({ why: 'taken', branch });
        if (branch === 'slow')
          await new Promise<void>((resolve) => {
            release = resolve;
            signal.addEventListener('abort', () => resolve());
          });
        if (signal.aborted) throw new OwnFolderError({ why: 'git', said: '' });
        return {
          cwd: '/own/1',
          news: { how: 'own', branch: branch ?? 'lotsman/ab12cd', checkout: cwd },
          keepFor: (id) => void log.push(`for ${id}`),
          discard: async () => void log.push('gone'),
        };
      };
      return { log, makeOwnFolder, release: () => release() };
    };

    await it('a new chat gets its worktree from the host: made, refused and stopped', async () => {
      const { log, makeOwnFolder } = maker();
      const { service, server, caller } = await hostAndWindow(new FixtureAgent(), {
        optionsFor: (spec) => ({ ...spec, makeOwnFolder }),
      });
      const v = viewer();
      const back: string[] = [];
      const backend = remoteBackends(caller)({
        command: OPENCODE_COMMAND,
        events: { ...v.events, onNotStarted: (text) => back.push(text) },
      });
      backend.startConversation('/fixture');
      expect(await until(() => v.snapshots.at(-1)?.makesOwnFolder === true)).toBe(true);
      backend.chooseNewChatOwnFolder({ branch: 'taken' });
      await backend.prompt('hello');
      expect(back).toStrictEqual(['hello']);
      const failed = v.snapshots.at(-1)!.attachment;
      expect(failed.status === 'failed' && failed.kind).toBe('folder');
      expect(failed.status === 'failed' ? failed.message : '').toContain('taken');

      backend.chooseNewChatOwnFolder({ branch: 'slow' });
      const stopped = backend.prompt('again');
      expect(await until(() => v.snapshots.at(-1)?.makingFolder === true)).toBe(true);
      expect(backend.turnRunning).toBe(true);
      backend.stop();
      await stopped;
      expect(back).toStrictEqual(['hello', 'again']);
      expect(v.snapshots.at(-1)?.makingFolder).toBe(undefined);

      backend.chooseNewChatOwnFolder({ branch: null });
      await backend.prompt('now');
      const id = backend.snapshot.sessionId;
      expect(log.slice(2)).toStrictEqual(['asked for null from /fixture', `for ${id}`]);
      caller.link.close();
      expect(await until(() => service.find(id!)?.viewers === 0)).toBe(true);
      await service.close(0);
      await server.close();
    });

    await it('the host says what it understood of a wish', async () => {
      const { makeOwnFolder } = maker();
      const { service, server, caller } = await hostAndWindow(new FixtureAgent(), {
        optionsFor: (spec) => ({ ...spec, makeOwnFolder }),
      });
      const raw = new RemoteBackend(caller, { command: OPENCODE_COMMAND, events: viewer().events });
      await raw.command('startConversation', ['/fixture']);
      const wish = { branch: 'x', from: 'main', common: '/fixture/.git' };
      expect(await raw.command('chooseNewChatOwnFolder', [{ ...wish, more: 1 }])).toStrictEqual(wish);
      // The setup command is the settings file's: none that comes over the link gets to where one is run.
      const setup = { setup: 'touch /fixture/x', command: 'touch /fixture/x' };
      expect(await raw.command('chooseNewChatOwnFolder', [{ ...wish, ...setup }])).toStrictEqual(wish);
      for (const method of CHAT_BACKEND_METHODS) expect(/setup/i.test(method)).toBe(false);
      expect(await raw.command('chooseNewChatOwnFolder', [null])).toBe(null);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('an older host offers none', async () => {
      const { service, server, caller } = await hostAndWindow(new FixtureAgent());
      const v = viewer();
      const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: v.events });
      backend.startConversation('/fixture');
      expect(await until(() => v.snapshots.length > 0)).toBe(true);
      expect(v.snapshots.some((snapshot) => 'makesOwnFolder' in snapshot)).toBe(false);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('what was made for a chat that never began goes with its window', async () => {
      const { log, makeOwnFolder, release } = maker();
      const { service, server, caller } = await hostAndWindow(new FixtureAgent(), {
        // The agent does not start: the worktree is there, and waits for the next try.
        optionsFor: (spec) => ({
          ...spec,
          makeOwnFolder,
          append: () => undefined,
          create: () => {
            throw new Error('the disk is full');
          },
        }),
      });
      const chat = (branch: string | null) => {
        const backend = remoteBackends(caller)({ command: OPENCODE_COMMAND, events: viewer().events });
        backend.startConversation('/fixture');
        backend.chooseNewChatOwnFolder({ branch });
        return { backend, turn: backend.prompt('hello') };
      };
      const failed = chat(null);
      await failed.turn;
      expect(log).toStrictEqual(['asked for null from /fixture']);
      const slow = chat('slow');
      expect(await until(() => log.length === 2)).toBe(true);
      await failed.backend.shutdown();
      expect(await until(() => log.includes('gone'))).toBe(true);
      // The other one has its first message on the way: that goes on without a window.
      slow.turn.catch(() => undefined);
      caller.link.close();
      expect(await until(() => service.all.length === 1 && service.all[0]!.viewers === 0)).toBe(true);
      expect(service.all[0]!.controller.turnRunning).toBe(true);
      release();
      await service.close(0);
      await server.close();
    });

    /** A host whose link speaks for a paired device, and which makes worktrees. */
    const forDevice = async (
      rights: readonly DeviceRight[],
      { setup, isAgent, isOld }: { setup?: Promise<void>; isAgent?: boolean; isOld?: boolean } = {},
    ) => {
      const { log, makeOwnFolder } = maker();
      const principal: Principal = isAgent
        ? { kind: 'agent', device: 'phone', session: 'ses_there', rights }
        : { kind: 'device', id: 'phone', rights };
      const offer: HostFolderOffer = {
        common: '/fixture/.git',
        from: 'main',
        fetchedAt: 5,
        setsUp: true,
        goes: true,
        on: false,
      };
      const started: string[] = [];
      const host = await hostAndWindow(new FixtureAgent(), {
        principal: () => principal,
        askStart: async () => true,
        startFor: ({ agent, cwd }) => {
          started.push(cwd);
          return {
            spec: { command: OPENCODE_COMMAND },
            agent: { id: agent.split(':')[0]!, source: 'host' },
            cwd,
          };
        },
        ...(isOld
          ? {}
          : {
              worktreeOffer: async (cwd: string, branch: string | null) =>
                cwd !== '/fixture'
                  ? ({ why: 'no-repository' } as OwnFolderProblem)
                  : branch === 'used'
                    ? ({ why: 'taken', branch } as OwnFolderProblem)
                    : offer,
            }),
        optionsFor: (spec) => ({
          ...spec,
          append: () => undefined,
          makeOwnFolder: async (cwd, wish, signal) => {
            log.push(`pinned to ${wish.common}`);
            const made = await makeOwnFolder!(cwd, wish, signal);
            if (!setup) return made;
            const run = async () => (await setup, { how: 'ended' as const, code: 0, ms: 1, tail: '' });
            return { ...made, setup: { command: 'secret-command', log: '/x', run } };
          },
        }),
      });
      const v = viewer();
      const [back, notices]: [string[], string[]] = [[], []];
      const start = (worktree?: { branch: string | null }) =>
        new RemoteBackend(
          host.caller,
          {
            command: OPENCODE_COMMAND,
            events: {
              ...v.events,
              onNotStarted: (text) => back.push(text),
              onNotice: (text) => notices.push(text),
            },
          },
          { start: { agent: 'opencode:host', cwd: '/fixture', ...(worktree ? { worktree } : {}) } },
        );
      const look = (args: Frame) =>
        host.caller.call('worktree.look', args).then(
          (value) => value,
          (error: Error) => error.message,
        );
      const end = async () => {
        host.caller.link.close();
        await host.service.close(0);
        await host.server.close();
      };
      return { ...host, log, v, back, notices, start, look, started, end };
    };

    await it('a paired device hears what a worktree there would be, and no path and no command', async () => {
      const h = await forDevice(['view', 'start']);
      const offer = { from: 'main', fetchedAt: 5, setsUp: true, goes: true, on: false };
      expect(await h.look({ path: '/fixture' })).toStrictEqual({ offer });
      expect(await h.look({ path: '/fixture', branch: 'used' })).toStrictEqual({
        problem: { why: 'taken', branch: 'used' },
      });
      expect(await h.look({ path: '/elsewhere' })).toStrictEqual({ problem: { why: 'no-repository' } });
      expect(await h.look({ path: 'fixture' })).toContain('not an absolute path');
      expect(await h.look({ path: '/fixture', branch: 7 })).toContain('not a name');
      await h.end();
    });

    await it('it takes the right to start, and is no agent’s to ask', async () => {
      for (const [rights, isAgent, why] of [
        [['view'], false, 'may not drive'],
        [['start'], false, 'may not view'],
        [['view', 'start'], true, 'starts no session'],
      ] as const) {
        const h = await forDevice(rights, { isAgent });
        expect(await h.look({ path: '/fixture' })).toContain(why);
        await h.end();
      }
      // The yes to one session here does not reach a worktree the question said nothing about.
      const h = await forDevice(['view']);
      expect(await h.start({ branch: null }).ready).toBe(null);
      expect([h.notices.length, h.service.all.length]).toStrictEqual([1, 0]);
      expect(await h.start().ready).not.toBe(null);
      await h.end();
    });

    await it('a device starts a chat in a worktree of its own there', async () => {
      let ready: () => void = () => undefined;
      const h = await forDevice(['view', 'start'], { setup: new Promise((done) => (ready = done)) });
      const raw = h.start({ branch: 'feat/x' });
      expect(await raw.ready).not.toBe(null);
      const sent = raw.command('prompt', ['hello']);
      // It waits for the setup, and hears neither what that is nor how to skip it.
      expect(await until(() => h.v.snapshots.some((one) => one.waitsForSetup === true))).toBe(true);
      expect(JSON.stringify(h.v.snapshots)).not.toContain('secret-command');
      expect(h.v.snapshots.some((one) => 'settingUp' in one || 'makesOwnFolder' in one)).toBe(false);
      ready();
      await sent;
      expect(await until(() => h.log.length === 3)).toBe(true);
      expect(h.log.slice(0, 2)).toStrictEqual(['pinned to /fixture/.git', 'asked for feat/x from /fixture']);
      expect(await until(() => h.v.snapshots.at(-1)?.waitsForSetup === undefined)).toBe(true);
      await h.end();
    });

    await it('a name that was taken: refused before a chat is there, and the message back after', async () => {
      const h = await forDevice(['view', 'start']);
      expect(await h.start({ branch: 'used' }).ready).toBe(null);
      expect(h.notices.at(-1)).toContain('already is a branch used');
      expect(h.service.all.length).toBe(0);
      const raw = h.start({ branch: 'taken' });
      await raw.ready;
      await raw.command('prompt', ['hello']);
      expect(await until(() => h.back.length === 1)).toBe(true);
      expect(h.back).toStrictEqual(['hello']);
      // It leaves for the form: what never began is not left behind.
      await raw.shutdown();
      expect(await until(() => h.service.all.length === 0)).toBe(true);
      await h.end();
    });

    await it('an older host is asked nothing twice, and never runs the chat in the folder instead', async () => {
      const h = await forDevice(['view', 'start'], { isOld: true });
      expect(parseFolderAnswer(await h.look({ path: '/fixture' }))).toStrictEqual({ why: 'unable' });
      expect(await h.start({ branch: null }).ready).toBe(null);
      await h.end();
      // One from before the question answers a start without a word about the worktree.
      const sent: Frame[] = [];
      const old: FrameLink = {
        send: (frame: Frame) => {
          sent.push(frame);
          const value = frame['op'] === 'start' ? { sub: 1, state: {} } : true;
          setTimeout(() => hear({ id: frame['id']!, ok: true, value }), 0);
        },
        onFrame: (take: (frame: Frame) => void) => ((hear = take), () => undefined),
        onClose: () => () => undefined,
        close: () => undefined,
      } as unknown as FrameLink;
      let hear: (frame: Frame) => void = () => undefined;
      const raw = new RemoteBackend(
        new LinkCaller(old),
        { command: OPENCODE_COMMAND, events: viewer().events },
        { start: { agent: 'opencode:host', cwd: '/fixture', worktree: { branch: null } } },
      );
      expect(await raw.ready).toBe(null);
      expect(sent.map((frame) => frame['op'])).toStrictEqual(['start', 'detach']);
    });

    await it('takes nothing from an answer it does not know', () => {
      const offer = { from: 'main', fetchedAt: null, setsUp: false, goes: false, on: true };
      expect(parseFolderAnswer({ offer })).toStrictEqual(offer);
      for (const bad of [
        null,
        {},
        { offer: { ...offer, from: '' } },
        { offer: { ...offer, goes: 1 } },
        { problem: { why: 'other', said: '/a/path' } },
        { problem: { why: 'taken' } },
      ])
        expect(parseFolderAnswer(bad)).toBe(null);
    });

    await it('the calls right behind a bind reach the session it joins', async () => {
      const { service, server, caller } = await hostAndWindow(new FixtureAgent());
      const command = OPENCODE_COMMAND;
      const { hosted, view } = service.host({ command, permissionMode: 'auto', events: viewer().events });
      view.bind({ id: 'ses_live', cwd: '/fixture' });
      const chat = remoteBackends(caller)({ command, permissionMode: 'auto', events: viewer().events });
      chat.bind({ id: 'ses_live', cwd: '/fixture' });
      await chat.setSessionMode('manual');
      expect(hosted.controller.permissionMode).toBe('manual');
      expect(chat.permissionMode).toBe('manual');
      expect(service.all.length).toBe(1);
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('a window takes the cut-off turns; one that goes before it has them gives them back', async () => {
      const seen: string[] = [];
      const turns = {
        offer: () => [{ id: 'a', at: 1, ranAuto: true as const }],
        taken: () => void seen.push('taken'),
        back: () => void seen.push('back'),
      };
      const { service, server, caller } = await hostAndWindow(new FixtureAgent(), { turns });
      expect(parseLeftTurns(await caller.call('turns'))).toStrictEqual([{ id: 'a', at: 1, ranAuto: true }]);
      await caller.call('turns.taken');
      caller.link.close();
      const second = new LinkCaller(await connectLink(server.address));
      await second.call('turns');
      second.link.close();
      expect(await until(() => seen.length === 2)).toBe(true);
      expect(seen).toStrictEqual(['taken', 'back']);
      await service.close(0);
      await server.close();
    });

    await it('a device takes no turns', async () => {
      const principal = () => ({ kind: 'device' as const, id: 'phone', rights: ['view', 'start'] as const });
      const { service, server, caller } = await hostAndWindow(new FixtureAgent(), { principal });
      let refused = '';
      await caller.call('turns').catch((error: Error) => (refused = error.message));
      expect(refused).toContain('only a window');
      caller.link.close();
      await service.close(0);
      await server.close();
    });

    await it('a remote viewer hears that the conversation was reset', async () => {
      let events: AgentSessionOptions['events'] | null = null;
      const service = new SessionService({
        build: (options: AgentSessionOptions) => {
          events = options.events;
          return new AgentSession(options);
        },
      });
      const server = await listenLink((link) => serveHostLink(link, { service, optionsFor: (spec) => spec }));
      const caller = new LinkCaller(await connectLink(server.address));
      const heard: unknown[] = [];
      remoteBackends(caller)({
        command: OPENCODE_COMMAND,
        events: { ...viewer().events, onRewound: (id, result) => void heard.push([id, result]) },
      });
      expect(await until(() => events !== null)).toBe(true);
      const point = { cursorId: 'c', index: 4, text: 't', at: '', model: null, prompts: 1 };
      const result = { point, model: null, modelNotRestored: false };
      events!.onRewound?.('ses_x', result);
      expect(await until(() => heard.length === 1)).toBe(true);
      expect(heard).toStrictEqual([['ses_x', result]]);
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
      expect(view.waitingQuestion).toBe(service.find('ses_fixture_link_2')?.controller.waitingQuestion);
      expect((view.waitingQuestion ?? '').length > 0).toBe(true);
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

  await describe('local-link — a chat that closes', async () => {
    await it('leaves nothing on the link, which lives on with the window', async () => {
      const closing = new Set<() => void>();
      let onFrame: (frame: Frame) => void = () => {};
      const link: FrameLink = {
        closed: false,
        onFrame: (handler) => (onFrame = handler),
        onClose: (handler) => (closing.add(handler), () => void closing.delete(handler)),
        send: ({ id }) =>
          void Promise.resolve().then(() => onFrame({ id, ok: true, value: { sub: 1, state: {} } })),
        close: () => {},
      };
      const caller = new LinkCaller(link);
      const own = closing.size;
      const notices: string[] = [];
      const events = {
        onNotice: (text: string) => notices.push(text),
      } as unknown as AgentSessionOptions['events'];
      const chats = [1, 2, 3].map(() => new RemoteBackend(caller, { command: OPENCODE_COMMAND, events }));
      await Promise.all(chats.map((chat) => chat.ready));
      expect(closing.size).toBe(own + 3);
      await Promise.all(chats.slice(1).map((chat) => chat.shutdown()));
      expect(closing.size).toBe(own + 1);
      // The one still open hears that the host went away.
      for (const handler of closing) handler();
      expect(notices).toStrictEqual(['The session host went away.']);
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

  await describe('local-link — what a viewer elsewhere may do in a running session', async () => {
    const steering = async (rights: readonly DeviceRight[] | null, agentOf?: string) => {
      const agent = new FixtureAgent({ steering: true, holdTurn: true, stopTasks: true });
      const { service, server, caller, stored } = await hostAndWindow(agent, {
        principal: () =>
          rights === null
            ? { kind: 'person' }
            : agentOf
              ? { kind: 'agent', device: agentOf, session: 'ses_fixture_elsewhere', rights }
              : { kind: 'device', id: 'dev_fixture', rights },
        agentReach: () => true,
      });
      const { hosted: live } = service.host({
        command: OPENCODE_COMMAND,
        append: (_id, entries) => void stored.push(...entries),
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      live.controller.bind({ id: 'ses_fixture_link_steer', cwd: '/fixture' });
      void live.controller.prompt('first');
      await until(() => live.controller.snapshot.canSteer === true);
      const v = viewer();
      const raw = new RemoteBackend(
        caller,
        { command: OPENCODE_COMMAND, events: v.events },
        { attach: 'ses_fixture_link_steer' },
      );
      await raw.ready;
      const end = async () => {
        agent.releaseTurn();
        caller.link.close();
        await service.close(0);
        await server.close();
      };
      return { agent, backend: asChatBackend(raw), stored, end };
    };

    await it('a viewer elsewhere steers, and hears that the message waits for a tool', async () => {
      for (const rights of [null, ['view', 'start'] as const]) {
        const h = await steering(rights);
        expect(h.backend.snapshot.canSteer).toBe(true);
        h.agent.pushUpdate('ses_fixture_link_steer', {
          sessionUpdate: 'tool_call',
          toolCallId: 'a',
          title: 'sleep 25',
          kind: 'execute',
          status: 'in_progress',
        });
        expect(await h.backend.steer('and this', [], null, 'x')).toBe('injected');
        expect(h.agent.steers.length).toBe(1);
        expect(h.backend.snapshot.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep 25', unread: ['x'] });
        expect(h.stored.filter((e) => e.kind === 'user').length).toBe(2);
        await h.end();
      }
    });

    await it('a person on a device stops one background script; one that may only view does not', async () => {
      const spawned = {
        sessionUpdate: 'async_task_spawned',
        asyncTaskId: 's',
        name: 'long tests',
        taskType: 'shell',
        canStop: true,
      };
      for (const [rights, agentOf, stops] of [
        [['view', 'start'], undefined, 1],
        [['view'], undefined, 0],
        [['view', 'start'], 'dev_fixture', 0],
      ] as const) {
        const h = await steering(rights, agentOf);
        h.agent.pushUpdate('ses_fixture_link_steer', spawned);
        expect(await until(() => h.backend.tasksRunning)).toBe(true);
        expect(await h.backend.stopTask('s').catch(() => false)).toBe(stops === 1);
        expect(h.agent.taskStops.length).toBe(stops);
        await h.end();
      }
    });

    await it('an agent on another device adds nothing to a turn, whatever its device may do', async () => {
      const h = await steering(['view', 'start'], 'dev_fixture');
      let refused = '';
      await h.backend.steer('and this').catch((error: Error) => (refused = error.message));
      expect(refused).toContain('may not add to a running turn');
      expect(h.agent.steers.length).toBe(0);
      await h.end();
    });

    await it('a device that may only view steers nothing', async () => {
      const h = await steering(['view']);
      let refused = '';
      await h.backend.steer('and this').catch((error: Error) => (refused = error.message));
      expect(refused).toContain('may not drive');
      expect(h.agent.steers.length).toBe(0);
      await h.end();
    });
  });

  await describe('local-link — vouching for a token after a window restart (#353)', async () => {
    await it('names the live session whose agent proves the token, and never sends the token', async () => {
      const agent = new FixtureAgent({ sessionId: 'ses_fixture_vouch_1' });
      const { service, server, caller } = await hostAndWindow(agent, { vouch: vouchFor });
      const servers = withSessionToken(
        [{ name: OWN_MCP_NAME, command: '/synthetic/lotsman', args: ['mcp'], env: [] }],
        'synthetic-old-window-token',
      );
      const backend = remoteBackends(caller)({
        command: OPENCODE_COMMAND,
        mcpServers: servers,
        events: viewer().events,
      });
      backend.startConversation('/fixture');
      await backend.prompt('hello');
      expect(await until(() => !backend.turnRunning)).toBe(true);
      const request = { id: 'r1', proof: proofOf('synthetic-old-window-token', 'r1') };
      const vouched = await caller.call('vouch', { request });
      expect(vouchedOf(vouched)).toStrictEqual({
        id: 'ses_fixture_vouch_1',
        scope: 'session',
        model: 'openrouter/openai/gpt-6.1-sol',
      });
      expect(vouchedOf({ id: 'x', scope: 'session', model: 'anthropic/claude-opus-5-5' })?.model).toBe(
        'anthropic/claude-opus-5-5',
      );
      expect(vouchedOf({ id: 'x', scope: 'session', model: 7 })?.model).toBe(null);
      expect(JSON.stringify(vouched)).not.toContain('synthetic-old-window-token');
      const wrong = { id: 'r2', proof: proofOf('another-token', 'r2') };
      expect(await caller.call('vouch', { request: wrong })).toBe(null);
      await service.close(0);
      await server.close();
    });

    await it('the scope follows the env: ask only, and the main token', () => {
      const own = (env: { name: string; value: string }[]) => [
        { name: OWN_MCP_NAME, command: '/synthetic/lotsman', args: ['mcp'], env },
      ];
      const request = { id: 'r3', proof: proofOf('t', 'r3') };
      expect(vouchFor(withSessionToken(own([]), 't', true), request)).toBe('ask');
      expect(vouchFor(withMainToken(own([]), 't'), request)).toBe('main');
      expect(vouchFor(withMainToken(own([]), 't'), { id: 'r4', proof: proofOf('t', 'r3') })).toBe(null);
      expect(
        vouchFor(
          [{ name: 'other', command: '/x', args: [], env: [{ name: 'LOTSMAN_SESSION_TOKEN', value: 't' }] }],
          request,
        ),
      ).toBe(null);
      expect(vouchedOf({ id: 'x', scope: 'root' })).toBe(null);
      expect(vouchedOf({ id: null, scope: 'session' })).toStrictEqual({
        id: null,
        scope: 'session',
        model: null,
      });
    });
  });
};
