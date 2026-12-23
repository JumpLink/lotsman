// A way on for a chat whose folder is gone (ADR 0045): the folder made again, or another one, and what the
// agent is told about it. The agent is the fixture one, over the real client.
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  boundSession,
  conversationRecord,
  loadsElsewhere,
  undelivered,
  waitingToGoOn,
} from '@lotsman/core';
import { type SessionRecord, type TranscriptEntry, withFolder } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_folder';
const START = Date.parse('2026-10-01T12:00:00.000Z');
const GONE = '/fixture/tree';

function chat(options: FixtureAgentOptions & { agentId?: string } = {}) {
  const agent = new FixtureAgent({ sessionId: ID, ...options });
  const there = new Set<string>(['/fixture/other']);
  const made: string[] = [];
  const turns: TranscriptEntry[] = [];
  const fail: { make?: Error } = {};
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
      saveFolder: (_id, cwd, news) => void (record = withFolder(record, cwd, news)),
      open: async (o) => {
        opened += 1;
        const client = new AcpClient({ transport: agent.transport, gate: o.gate });
        await client.initialize();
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
      const odd = {
        ...record(),
        folderNews: { how: 'allow', permissions: 'all' },
      } as unknown as SessionRecord;
      expect(boundSession(odd).folderNews).toBe(undefined);
      expect('folderNews' in withFolder(odd, GONE, null)).toBe(false);
    });
  });
};
