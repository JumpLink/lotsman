// A way on for a chat whose folder is gone (ADR 0045): the folder made again, or another one, and what the
// agent is told about it. The agent is the fixture one, over the real client.
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  boundSession,
  conversationRecord,
  loadsElsewhere,
  missingFolderBody,
  NotRemadeError,
  NotRestoredError,
  undelivered,
  waitingToGoOn,
} from '@lotsman/core';
import { cleanFolderNews, type SessionRecord, type TranscriptEntry, withFolder } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_folder';
const START = Date.parse('2026-10-01T12:00:00.000Z');
const GONE = '/fixture/tree';

type Saved = { at: number; commits: number; files: number; branch: string | null };
const SAVED: Saved = { at: START, commits: 2, files: 1, branch: 'feat/a' };

function chat(
  options: FixtureAgentOptions & {
    agentId?: string;
    saved?: Saved;
    hold?: boolean;
    setup?: string;
    lost?: boolean;
    /** Its agent is a process that goes on after a turn. */
    runs?: boolean;
  } = {},
) {
  const agent = new FixtureAgent({ sessionId: ID, ...options });
  const there = new Set<string>(['/fixture/other']);
  const made: string[] = [];
  const turns: TranscriptEntry[] = [];
  const fail: { make?: Error; back?: Error; again?: Error } = {};
  /** The chat's own worktree, saved; `asked` are the repositories the way back was given. */
  const saved = {
    view: (options.saved ?? null) as Saved | null,
    asked: [] as (string | null)[],
    runs: 0,
    again: 0,
  };
  let release: () => void = () => {};
  const held = options.hold ? new Promise<void>((done) => (release = done)) : Promise.resolve();
  let tick = 0;
  const now = () => new Date(START + ++tick * 1000).toISOString();
  let record: SessionRecord = conversationRecord({
    id: ID,
    agent: options.agentId ?? 'claude',
    agentSource: 'host',
    cwd: GONE,
    prompt: 'first',
    at: new Date(START).toISOString(),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
  let opened = 0;
  const open = () => {
    const session = new AgentSession({
      command: { id: options.agentId ?? 'claude', title: 'Agent', program: 'agent', args: [] },
      now,
      events: { onSnapshot: () => {}, onEntries: () => {} },
      append: (_id, entries) => void turns.push(...entries),
      create: () => {},
      history: { read: () => turns, cut: () => {} },
      folderGone: (path) => !there.has(path),
      makeFolder: (path) => {
        if (fail.make) throw fail.make;
        made.push(path);
        there.add(path);
      },
      savedFolder: {
        look: () => saved.view,
        isLost: (cwd) => options.lost === true && !there.has(cwd),
        remake: async (cwd) => {
          saved.again += 1;
          await held;
          if (fail.again) throw fail.again;
          there.add(cwd);
          return { news: { how: 'again', branch: 'feat/a', checkout: '/fixture/main' } };
        },
        restore: async (cwd, repository) => {
          saved.asked.push(repository);
          await held;
          if (fail.back) throw fail.back;
          there.add(cwd);
          return {
            news: { how: 'back', branch: 'feat/a-restored', before: 'feat/a', checkout: '/fixture/main' },
            lines: [{ title: 'one file came along' }],
            ...(options.setup === undefined
              ? {}
              : {
                  setup: {
                    command: options.setup,
                    log: '/fixture/log',
                    run: async () => ((saved.runs += 1), { how: 'ended' as const, code: 0, ms: 5, tail: '' }),
                  },
                }),
          };
        },
      },
      saveFolder: (_id, cwd, news) => void (record = withFolder(record, cwd, news)),
      open: async (o) => {
        opened += 1;
        const client = new AcpClient({ transport: agent.transport, gate: o.gate });
        await client.initialize();
        if (options.runs) o.onSpawn?.(() => client.close());
        return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
      },
    });
    session.bind(boundSession(record));
    return session;
  };
  const heard = () =>
    agent.prompts.map((blocks) => (blocks as { text?: string }[]).map((one) => one.text ?? '').join(''));
  return {
    agent,
    there,
    made,
    turns,
    fail,
    saved,
    release,
    open,
    heard,
    record: () => record,
    opened: () => opened,
  };
}

const refusal = async (what: Promise<unknown>): Promise<string> =>
  what.then(
    () => 'nothing',
    (error: Error) => error.message,
  );

export default async () => {
  await describe('restore-folder — what a surface is told', async () => {
    await it('a stored chat says that its folder is gone before anybody writes, and starts nothing', () => {
      const h = chat();
      const session = h.open();
      expect(session.snapshot.missingFolder).toStrictEqual({ cwd: GONE, elsewhere: true });
      expect(h.opened()).toBe(0);
      session.bind(null);
      expect(session.snapshot.missingFolder).toBe(null);
    });

    await it('one that went away later is noticed with the next message', async () => {
      const h = chat();
      h.there.add(GONE);
      const session = h.open();
      expect(session.snapshot.missingFolder).toBe(null);
      h.there.delete(GONE);
      await session.prompt('one');
      expect(session.snapshot.missingFolder?.cwd).toBe(GONE);
      // Put back by hand: the next message goes out, and nothing is said about a folder any more.
      h.there.add(GONE);
      await session.prompt('two');
      expect(session.snapshot.missingFolder).toBe(null);
      expect(h.heard()).toStrictEqual(['two']);
    });

    await it('another folder is offered only for an agent measured to load a session there', () => {
      expect(['claude', 'opencode', 'pi', 'something'].map(loadsElsewhere)).toStrictEqual([
        true,
        false,
        false,
        false,
      ]);
      expect(chat({ agentId: 'pi' }).open().snapshot.missingFolder?.elsewhere).toBe(false);
    });
  });

  await describe('restore-folder — made again', async () => {
    await it('makes it, starts nothing by itself, and tells the agent with the next message only', async () => {
      const h = chat();
      const session = h.open();
      await session.restoreFolder();
      expect(h.made).toStrictEqual([GONE]);
      expect(h.opened()).toBe(0);
      expect(session.snapshot.missingFolder).toBe(null);
      expect(h.turns.map((one) => one.kind)).toStrictEqual(['system']);
      await session.prompt('go on');
      const [first] = h.heard();
      expect(first!.endsWith('\n\ngo on')).toBe(true);
      for (const part of [GONE, 'empty', 'git worktree list']) expect(first).toContain(part);
      await session.prompt('and now');
      expect(h.heard().at(-1)).toBe('and now');
      // What the person wrote is on record as they wrote it.
      expect(h.turns.filter((one) => one.kind === 'user').map((one) => one.text)).toStrictEqual([
        'go on',
        'and now',
      ]);
    });

    await it('the agent is still told after a restart in between', async () => {
      const h = chat();
      await h.open().restoreFolder();
      expect(h.record().folderNews).toStrictEqual({ how: 'made' });
      const later = h.open();
      expect(later.snapshot.missingFolder).toBe(null);
      await later.prompt('go on');
      expect(h.heard()[0]).toContain('empty');
      expect(h.record().folderNews).toBe(undefined);
    });

    await it('a message the agent refused has told it nothing: the next one does', async () => {
      const h = chat({ promptError: { code: -32603, message: 'no' }, promptErrorOnce: true });
      const session = h.open();
      await session.restoreFolder();
      await session.prompt('one');
      expect(h.record().folderNews).toStrictEqual({ how: 'made' });
      await session.prompt('two');
      expect(h.agent.calls('session/prompt').length).toBe(2);
      expect(JSON.stringify(h.agent.calls('session/prompt')[1])).toContain('git worktree list');
      expect(h.record().folderNews).toBe(undefined);
    });

    await it('a slash command stays one, and the message after it brings the news', async () => {
      const h = chat();
      const session = h.open();
      await session.restoreFolder();
      await session.prompt('/compact');
      expect(h.heard()).toStrictEqual(['/compact']);
      await session.prompt('go on');
      expect(h.heard()[1]).toContain('empty');
    });

    await it('messages that never reached the agent can still go out after it', async () => {
      const h = chat();
      const session = h.open();
      await session.prompt('one');
      await session.prompt('two');
      await session.restoreFolder();
      const waiting = waitingToGoOn(undelivered(h.turns));
      expect(waiting.map((one) => one.text)).toStrictEqual(['one', 'two']);
      await session.prompt(
        '',
        [],
        null,
        [],
        waiting.map((one) => one.at),
      );
      expect(h.heard().length).toBe(1);
      expect(h.heard()[0]!.endsWith('\n\none\n\ntwo')).toBe(true);
    });

    await it('says why it could not be made, and nothing is recorded or told', async () => {
      const h = chat();
      h.fail.make = new Error('EACCES: permission denied');
      const session = h.open();
      expect(await refusal(session.restoreFolder())).toContain('EACCES');
      expect(session.snapshot.missingFolder?.cwd).toBe(GONE);
      expect([h.turns.length, h.record().folderNews]).toStrictEqual([0, undefined]);
    });

    await it('one that is back by itself is not called empty', async () => {
      const h = chat();
      const session = h.open();
      h.there.add(GONE);
      await session.restoreFolder();
      expect([h.made.length, h.turns.length]).toStrictEqual([0, 0]);
      expect(session.snapshot.missingFolder).toBe(null);
      await session.prompt('go on');
      expect(h.heard()).toStrictEqual(['go on']);
    });
  });

  await describe('restore-folder — its own worktree, removed by somebody', async () => {
    await it('a message does not bring it back, and the card says that nothing was saved', async () => {
      const h = chat({ lost: true });
      const session = h.open();
      expect(session.snapshot.missingFolder).toStrictEqual({ cwd: GONE, elsewhere: true, lost: {} });
      const body = missingFolderBody(session.snapshot.missingFolder!);
      expect(body).toContain('Nothing was saved');
      await session.prompt('go on');
      expect([h.opened(), h.saved.again, h.made, undelivered(h.turns).length]).toStrictEqual([0, 0, [], 1]);
    });

    await it('is made again when the person says so, and the agent hears what is gone', async () => {
      const h = chat({ lost: true, hold: true });
      const session = h.open();
      const making = session.restoreFolder(null, 'again');
      expect(session.snapshot.missingFolder?.lost).toStrictEqual({ coming: true });
      h.release();
      await making;
      expect([h.saved.again, h.made, session.snapshot.missingFolder]).toStrictEqual([1, [], null]);
      expect(h.turns[0]!.text).toContain('feat/a');
      expect(h.record().folderNews?.how).toBe('again');
      await h.open().prompt('go on');
      for (const part of ['removed by somebody', 'saved nothing', 'the branch feat/a', 'git status'])
        expect(h.heard()[0]).toContain(part);
    });

    await it('says why it could not be, and the other ways are still there', async () => {
      const h = chat({ lost: true });
      h.fail.again = new NotRemadeError({ why: 'branch' });
      const session = h.open();
      expect(await refusal(session.restoreFolder(null, 'again'))).toContain('branch is not there');
      expect(session.snapshot.missingFolder?.lost).toStrictEqual({ stuck: true });
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder?.lost).toStrictEqual({ stuck: true });
      await session.restoreFolder(null, 'without');
      expect([h.made, session.snapshot.missingFolder]).toStrictEqual([[GONE], null]);
    });

    await it('an open chat notices it, and one whose folder is no worktree is never made again', async () => {
      const h = chat({ lost: true });
      h.there.add(GONE);
      const session = h.open();
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder).toBe(null);
      h.there.delete(GONE);
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder?.lost).toStrictEqual({});
      const plain = chat();
      await refusal(plain.open().restoreFolder(null, 'again'));
      expect([plain.saved.again, plain.made]).toStrictEqual([0, []]);
    });
  });

  await describe('restore-folder — its own worktree, removed while its agent rests', async () => {
    await it('is noticed, no message goes to that agent, and it ends before the folder is made', async () => {
      const h = chat({ lost: true, runs: true });
      h.there.add(GONE);
      const session = h.open();
      await session.prompt('one');
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder).toBe(null);
      h.there.delete(GONE);
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder?.lost).toStrictEqual({});
      expect(session.snapshot.attachment.status).toBe('attached');
      await session.prompt('two');
      expect(h.heard()).toStrictEqual(['one']);
      await session.restoreFolder(null, 'again');
      expect([session.snapshot.attachment.status, session.snapshot.missingFolder]).toStrictEqual([
        'none',
        null,
      ]);
    });

    await it('with a folder that no worktree was, a running agent goes on as before', async () => {
      const h = chat({ runs: true });
      h.there.add(GONE);
      const session = h.open();
      await session.prompt('one');
      h.there.delete(GONE);
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder).toBe(null);
      await session.prompt('two');
      expect(h.heard()).toStrictEqual(['one', 'two']);
    });
  });

  await describe('restore-folder — its own worktree, saved', async () => {
    await it('comes back as it was, and the agent hears what is different', async () => {
      const h = chat({ saved: SAVED, setup: 'make ready' });
      const session = h.open();
      expect(session.snapshot.missingFolder).toStrictEqual({ cwd: GONE, elsewhere: true, saved: SAVED });
      await session.restoreFolder();
      expect([h.made, h.saved.asked, session.snapshot.missingFolder]).toStrictEqual([[], [null], null]);
      expect(h.turns.map((one) => one.text)).toStrictEqual([h.turns[0]!.text, 'one file came along']);
      expect(h.turns[0]!.text).toContain('feat/a-restored');
      // The setup command runs for the message that needs it, and once.
      expect(h.saved.runs).toBe(0);
      await session.prompt('go on');
      for (const part of [
        'put away and is back',
        'feat/a-restored',
        'feat/a ',
        'ignores are gone',
        'make ready',
      ])
        expect(h.heard()[0]).toContain(part);
      expect(h.heard()[0]).not.toContain('empty');
      expect(h.heard()[0]!.endsWith('\n\ngo on')).toBe(true);
      await session.prompt('and now');
      expect([h.heard().at(-1), h.saved.runs, h.record().folderNews]).toStrictEqual([
        'and now',
        1,
        undefined,
      ]);
    });

    await it('an open chat is told when it is put away, and when it is back', () => {
      const h = chat();
      h.there.add(GONE);
      const session = h.open();
      session.lookAtOwnFolder();
      h.there.delete(GONE);
      // Nothing is saved, so it is no folder of Lotsman's: that comes up with the next message.
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder).toBe(null);
      h.saved.view = SAVED;
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder?.saved).toStrictEqual(SAVED);
      h.there.add(GONE);
      session.lookAtOwnFolder();
      expect([session.snapshot.missingFolder, h.turns.length]).toStrictEqual([null, 0]);
    });

    await it('the agent is still told after a restart in between', async () => {
      const h = chat({ saved: SAVED });
      await h.open().restoreFolder();
      expect(h.record().folderNews?.how).toBe('back');
      const later = h.open();
      await later.prompt('go on');
      expect(h.heard()[0]).toContain('put away and is back');
    });

    await it('a message brings it back by itself, before any agent is started', async () => {
      const h = chat({ saved: SAVED, hold: true });
      const session = h.open();
      const sent = session.prompt('go on');
      await new Promise((done) => setTimeout(done, 5));
      expect([h.saved.asked, h.opened(), session.snapshot.missingFolder?.saved?.coming]).toStrictEqual([
        [null],
        0,
        true,
      ]);
      h.release();
      await sent;
      expect([h.opened(), h.heard().length, h.made, session.snapshot.missingFolder]).toStrictEqual([
        1,
        1,
        [],
        null,
      ]);
      expect(h.heard()[0]).toContain('put away and is back');
      expect(h.heard()[0]!.endsWith('\n\ngo on')).toBe(true);
      await session.prompt('and now');
      expect([h.saved.asked.length, h.heard().at(-1)]).toStrictEqual([1, 'and now']);
    });

    await it('when it cannot come back the message stays, with the reason, and goes out later once', async () => {
      const h = chat({ saved: SAVED });
      h.fail.back = new NotRestoredError({ why: 'repository' });
      const session = h.open();
      await session.prompt('go on');
      expect([h.opened(), h.heard().length, h.made]).toStrictEqual([0, 0, []]);
      expect(session.snapshot.missingFolder?.saved?.stuck).toBe('repository');
      const waiting = waitingToGoOn(undelivered(h.turns));
      expect(waiting.map((one) => one.text)).toStrictEqual(['go on']);
      delete h.fail.back;
      await session.prompt(
        '',
        [],
        null,
        [],
        waiting.map((one) => one.at),
      );
      expect([h.heard().length, h.heard()[0]!.endsWith('\n\ngo on')]).toStrictEqual([1, true]);
      expect(session.snapshot.missingFolder).toBe(null);
    });

    await it('Stop while it comes back sends nothing', async () => {
      const h = chat({ saved: SAVED, hold: true });
      const session = h.open();
      const sent = session.prompt('go on');
      await new Promise((done) => setTimeout(done, 5));
      session.stop();
      h.release();
      await sent;
      expect([h.opened(), h.heard().length]).toStrictEqual([0, 0]);
    });

    await it('a message written meanwhile waits for it', async () => {
      const h = chat({ saved: SAVED, hold: true });
      const session = h.open();
      const back = session.restoreFolder();
      expect(session.snapshot.missingFolder?.saved).toStrictEqual({ ...SAVED, coming: true });
      const sent = session.prompt('go on');
      expect(await refusal(session.restoreFolder())).not.toBe('nothing');
      expect(h.heard().length).toBe(0);
      h.release();
      await Promise.all([back, sent]);
      expect([h.heard().length, h.made.length, h.saved.asked.length]).toStrictEqual([1, 0, 1]);
    });

    await it('says why not, takes the place of the repository, or goes on without the files', async () => {
      const h = chat({ saved: SAVED });
      h.fail.back = new NotRestoredError({ why: 'repository' });
      const session = h.open();
      expect(await refusal(session.restoreFolder())).toContain('still there');
      expect(session.snapshot.missingFolder?.saved?.stuck).toBe('repository');
      expect([h.made, h.turns.length, h.record().folderNews]).toStrictEqual([[], 0, undefined]);
      h.fail.back = new NotRestoredError({ why: 'place' });
      await refusal(session.restoreFolder('/fixture/other', 'repository'));
      expect([session.snapshot.missingFolder?.saved?.stuck, h.saved.asked]).toStrictEqual([
        'other',
        [null, '/fixture/other'],
      ]);
      await session.restoreFolder(null, 'without');
      expect([h.made, h.record().folderNews]).toStrictEqual([[GONE], { how: 'made' }]);
      // What was saved is still there: with that folder moved away, the chat offers it again.
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder).toBe(null);
      h.there.delete(GONE);
      session.lookAtOwnFolder();
      expect(session.snapshot.missingFolder?.saved).toStrictEqual(SAVED);
      delete h.fail.back;
      await session.restoreFolder();
      expect(session.snapshot.missingFolder).toBe(null);
    });
  });

  await describe('restore-folder — another folder', async () => {
    await it('is stored once the agent has loaded the session there, and the agent is told', async () => {
      const h = chat();
      const session = h.open();
      await session.restoreFolder('/fixture/other');
      expect(
        h.agent.calls('session/load').map(({ params }) => (params as { cwd?: string }).cwd),
      ).toStrictEqual(['/fixture/other']);
      expect([h.record().cwd, h.record().folderNews]).toStrictEqual([
        '/fixture/other',
        { how: 'moved', from: GONE },
      ]);
      expect(h.made.length).toBe(0);
      await session.prompt('go on');
      for (const part of [GONE, '/fixture/other']) expect(h.heard()[0]).toContain(part);
      expect(h.record().folderNews).toBe(undefined);
      expect(h.record().cwd).toBe('/fixture/other');
    });

    await it('an agent that does not find the session there leaves everything as it was', async () => {
      const h = chat({ loadError: { code: -32002, message: 'Resource not found' } });
      const session = h.open();
      expect(await refusal(session.restoreFolder('/fixture/other'))).toContain('Resource not found');
      expect(h.record().cwd).toBe(GONE);
      expect(session.snapshot.missingFolder?.cwd).toBe(GONE);
      expect(h.turns.length).toBe(0);
    });

    await it('is refused for an agent that cannot, and for a folder that is not there', async () => {
      const pi = chat({ agentId: 'pi' });
      expect(await refusal(pi.open().restoreFolder('/fixture/other'))).not.toBe('nothing');
      const h = chat();
      expect(await refusal(h.open().restoreFolder('/fixture/nowhere'))).toContain('/fixture/nowhere');
      expect(await refusal(h.open().restoreFolder('other'))).not.toBe('nothing');
      expect([h.opened(), pi.opened(), h.record().cwd]).toStrictEqual([0, 0, GONE]);
    });
  });

  await describe('restore-folder — the record', async () => {
    await it('takes only what it knows', () => {
      const { record } = chat();
      expect(withFolder(record(), '/a', { how: 'moved', from: GONE }).folderNews).toStrictEqual({
        how: 'moved',
        from: GONE,
      });
      const back = { how: 'back', branch: null, checkout: '/a', missing: ['b'], setup: 'c' } as const;
      expect(withFolder(record(), '/a', back).folderNews).toStrictEqual(back);
      expect(cleanFolderNews({ ...back, allow: true })).toStrictEqual(back);
      expect([
        cleanFolderNews({ ...back, checkout: 'a' }),
        cleanFolderNews({ how: 'back', checkout: '/a' }),
      ]).toStrictEqual([null, null]);
      const odd = {
        ...record(),
        folderNews: { how: 'allow', permissions: 'all' },
      } as unknown as SessionRecord;
      expect(boundSession(odd).folderNews).toBe(undefined);
      expect('folderNews' in withFolder(odd, GONE, null)).toBe(false);
    });
  });
};
