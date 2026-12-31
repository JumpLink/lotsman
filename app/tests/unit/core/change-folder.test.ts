// A chat that goes on in another folder while its own is there (ADR 0068): the agent ends first, the record changes
// last, and whatever fails leaves the chat where it was. The agent is the fixture one, over the real client.
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  boundSession,
  conversationRecord,
  folderNote,
  newsOfChange,
  type SavedFolderHost,
} from '@lotsman/core';
import { withFolder, type FolderNews, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { folderChoices } from '../../../src/core/folder-choices.ts';
import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_folder';
const HERE = '/fixture/game';
const THERE = '/fixture/books';
const START = Date.parse('2026-10-01T12:00:00.000Z');

/** One chat, with what happened to its processes and its record in the order it happened. */
function chat(
  options: {
    readonly agentId?: string;
    readonly news?: FolderNews;
    readonly own?: boolean;
    readonly graceMs?: number;
    readonly agent?: FixtureAgentOptions;
    /** What the agent there answers, when it is not the first one. */
    readonly there?: FixtureAgentOptions;
  } = {},
) {
  const log: string[] = [];
  const turns: TranscriptEntry[] = [];
  const agents: FixtureAgent[] = [];
  const fail: { save?: Error } = {};
  let asked = 0;
  let tick = 0;
  let record: SessionRecord = {
    ...conversationRecord({
      id: ID,
      agent: options.agentId ?? 'claude',
      agentSource: 'host',
      cwd: HERE,
      prompt: 'first',
      at: new Date(START).toISOString(),
      supportsLoadSession: true,
      supportsResumeSession: false,
    }),
    ...(options.news ? { folderNews: options.news } : {}),
  };
  const session = new AgentSession({
    command: { id: 'claude', title: 'Agent', program: 'agent', args: [] },
    now: () => new Date(START + ++tick * 1000).toISOString(),
    inlinePermissions: true,
    closeGraceMs: options.graceMs ?? 5_000,
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onFolder: (_id, cwd) => void log.push(`told ${cwd}`),
      onPermission: async () => ((asked += 1), 'always'),
    },
    append: (_id, entries) => void turns.push(...entries),
    create: () => {},
    folderGone: (path) => path !== HERE && path !== THERE,
    saveFolder: (_id, cwd, news) => {
      if (fail.save) throw fail.save;
      if (cwd !== record.cwd) log.push(`save ${cwd}`);
      record = withFolder(record, cwd, news);
    },
    savedFolder: {
      look: () => null,
      isLost: () => false,
      isOwn: () => options.own === true,
    } as unknown as SavedFolderHost,
    open: async (o) => {
      const agent = new FixtureAgent({
        sessionId: ID,
        ...options.agent,
        ...(agents.length > 0 ? options.there : {}),
      });
      agents.push(agent);
      log.push('open');
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return {
        client,
        logLines: [],
        agentInfo: 'FixtureAgent 0.1.0',
        keepTmpFor: () => {},
        close: async () => void log.push('close'),
      };
    },
  });
  session.bind(boundSession(record));
  const sent = (): string => JSON.stringify(agents.at(-1)?.prompts.at(-1));
  return { log, turns, agents, fail, session, sent, asked: () => asked, record: () => record };
}

const refusal = async (what: Promise<unknown>): Promise<string> =>
  what.then(
    () => 'nothing',
    (error: Error) => error.message,
  );

const cwdOf = ({ params }: { readonly params: unknown }): string => (params as { cwd: string }).cwd;

const until = async (is: () => boolean): Promise<void> => {
  while (!is()) await new Promise((r) => setTimeout(r, 1));
};

export default async () => {
  await describe('change-folder — the way there', async () => {
    await it('ends the agent, loads there, and only then changes the record', async () => {
      const h = chat();
      await h.session.prompt('one');
      await h.session.changeFolder(THERE);
      expect(h.log).toStrictEqual(['open', 'close', 'open', `save ${THERE}`, `told ${THERE}`]);
      expect(h.agents[1]!.calls('session/load').map(cwdOf)).toStrictEqual([THERE]);
      expect(h.agents[1]!.prompts.length).toBe(0);
      expect(h.record().folderNews).toStrictEqual({ how: 'changed', from: HERE });
      expect(h.turns.at(-1)?.text).toContain(THERE);
      expect(h.session.snapshot.changingFolder).toBe(undefined);
    });

    await it('the agent hears it once, with the next message, and that nothing is lost', async () => {
      const h = chat();
      await h.session.changeFolder(THERE);
      await h.session.prompt('two');
      expect(h.sent()).toContain(HERE);
      expect(h.sent()).toContain('nothing is lost');
      expect(h.sent()).not.toContain('is gone');
      expect(h.record().folderNews).toBe(undefined);
      await h.session.prompt('three');
      expect(h.sent()).not.toContain(HERE);
    });

    await it('a message sent meanwhile waits, and goes to the agent in the new folder', async () => {
      const h = chat();
      await h.session.prompt('one');
      const moving = h.session.changeFolder(THERE);
      expect(h.session.snapshot.changingFolder).toBe(true);
      const sending = h.session.prompt('two');
      expect(await refusal(h.session.changeFolder(HERE))).not.toBe('nothing');
      await Promise.all([moving, sending]);
      expect(h.agents.map((agent) => agent.prompts.length)).toStrictEqual([1, 1]);
    });

    await it('an "always" of the old folder counts for nothing in the new one', async () => {
      const permissionOptions = [
        { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
        { optionId: 'once', name: 'Once', kind: 'allow_once' as const },
        { optionId: 'no', name: 'No', kind: 'reject_once' as const },
      ];
      const h = chat({ agent: { permissionOptions } });
      await h.session.prompt('one');
      await h.session.prompt('two');
      const before = h.asked();
      await h.session.changeFolder(THERE);
      await h.session.prompt('three');
      expect([before, h.asked()]).toStrictEqual([1, 2]);
    });
  });

  await describe('change-folder — nothing is lost', async () => {
    await it('an agent that cannot load it there leaves everything as it was', async () => {
      const h = chat({ there: { loadError: { code: -32002, message: 'Resource not found' } } });
      await h.session.prompt('one');
      const said = h.turns.length;
      const before = JSON.stringify(h.record());
      expect(await refusal(h.session.changeFolder(THERE))).toContain('Resource not found');
      expect(h.log).toStrictEqual(['open', 'close', 'open', 'close']);
      expect(JSON.stringify(h.record())).toBe(before);
      expect(h.turns.length).toBe(said);
      expect(h.session.snapshot.missingFolder).toBe(null);
    });

    await it('a record that cannot be written leaves it in the old folder, where it goes on', async () => {
      const h = chat();
      await h.session.prompt('one');
      h.fail.save = new Error('disk full');
      expect(await refusal(h.session.changeFolder(THERE))).toContain('disk full');
      delete h.fail.save;
      await h.session.prompt('two');
      const last = cwdOf(h.agents.at(-1)!.calls('session/load').at(-1)!);
      expect([last, h.record().cwd]).toStrictEqual([HERE, HERE]);
      expect(h.sent()).not.toContain(THERE);
    });

    await it('another chat opened meanwhile leaves this one where it was', async () => {
      const h = chat();
      await h.session.prompt('one');
      const moving = refusal(h.session.changeFolder(THERE));
      h.session.bind(boundSession({ ...h.record(), id: 'ses_other' }));
      expect(await moving).not.toBe('nothing');
      expect([h.record().cwd, h.session.snapshot.sessionId]).toStrictEqual([HERE, 'ses_other']);
    });

    await it('a chat that is closed meanwhile starts no agent any more', async () => {
      const h = chat();
      await h.session.prompt('one');
      const moving = refusal(h.session.changeFolder(THERE));
      await h.session.shutdown();
      expect(await moving).not.toBe('nothing');
      expect([h.log.filter((line) => line === 'open').length, h.record().cwd]).toStrictEqual([1, HERE]);
    });
  });

  await describe('change-folder — refused', async () => {
    await it('while a turn runs, which goes on', async () => {
      const h = chat({ agent: { holdTurn: true } });
      const turn = h.session.prompt('long');
      await until(() => h.agents[0] !== undefined && h.agents[0].prompts.length > 0);
      expect(await refusal(h.session.changeFolder(THERE))).toContain('working');
      expect(h.log).toStrictEqual(['open']);
      h.agents[0]!.releaseTurn();
      await turn;
    });

    await it('unless the turn may end for it: what waited goes to the agent in the new folder', async () => {
      const h = chat({ agent: { holdTurn: true }, there: { holdTurn: false }, graceMs: 20 });
      const turn = h.session.prompt('this belongs elsewhere');
      await until(() => h.agents[0] !== undefined && h.agents[0].prompts.length > 0);
      const moving = h.session.changeFolder(THERE, false, true);
      const waiting = h.session.prompt('and one more thing');
      await Promise.all([turn, moving, waiting]);
      expect(h.log).toStrictEqual(['open', 'close', 'open', `save ${THERE}`, `told ${THERE}`]);
      expect(h.agents.map((agent) => agent.prompts.length)).toStrictEqual([1, 1]);
      expect(h.sent()).toContain('and one more thing');
      expect(JSON.stringify(h.turns)).not.toContain('exited');
    });

    await it('a turn that ends by itself is not stopped', async () => {
      const h = chat({ agent: { holdTurn: true } });
      const turn = h.session.prompt('this belongs elsewhere');
      await until(() => h.agents[0] !== undefined && h.agents[0].prompts.length > 0);
      const moving = h.session.changeFolder(THERE, false, true);
      h.agents[0]!.releaseTurn();
      await Promise.all([turn, moving]);
      expect(h.agents[0]!.calls('session/cancel').length).toBe(0);
      expect(h.record().cwd).toBe(THERE);
    });

    await it('while a script runs in the background, unless the person lets it end', async () => {
      const h = chat();
      await h.session.prompt('start it');
      const script = { sessionUpdate: 'async_task_spawned', asyncTaskId: 's', taskType: 'shell' };
      h.agents[0]!.pushUpdate(ID, { ...script, name: 'long tests' });
      await until(() => h.session.tasksRunning);
      expect(await refusal(h.session.changeFolder(THERE))).toContain('background');
      expect(h.session.tasksRunning).toBe(true);
      await h.session.changeFolder(THERE, true);
      await h.session.prompt('and now');
      expect(h.sent()).toContain('long tests');
    });

    await it('for an agent that cannot, a worktree of its own, and a folder that is not there', async () => {
      const refused = [chat({ agentId: 'pi' }), chat({ agentId: 'opencode' }), chat({ own: true })];
      for (const h of refused)
        expect(await refusal(h.session.changeFolder(THERE))).toContain('Start a new chat');
      const h = chat();
      expect(await refusal(h.session.changeFolder('/fixture/nowhere'))).toContain('/fixture/nowhere');
      expect(await refusal(h.session.changeFolder('books'))).not.toBe('nothing');
      expect(await refusal(h.session.changeFolder(HERE))).toBe('nothing');
      for (const one of [...refused, h]) expect([one.log, one.record().cwd]).toStrictEqual([[], HERE]);
    });
  });

  await describe('change-folder — what the agent has to hear', async () => {
    await it('two changes in a row are one, and back again is none', () => {
      const once = newsOfChange(null, '/a', '/b');
      expect(once).toStrictEqual({ how: 'changed', from: '/a' });
      expect(newsOfChange(once, '/b', '/c')).toStrictEqual({ how: 'changed', from: '/a' });
      expect(newsOfChange(once, '/b', '/a')).toBe(null);
    });

    await it('files that are gone stay the news', () => {
      expect(newsOfChange({ how: 'moved', from: '/gone' }, '/b', '/c')).toStrictEqual({
        how: 'moved',
        from: '/gone',
      });
      const made = newsOfChange({ how: 'made' }, '/a', '/b')!;
      expect(folderNote('/b', made)).toContain('/a, is gone');
    });

    await it('is still told after a restart in between', async () => {
      const h = chat({ news: { how: 'changed', from: '/fixture/first' } });
      await h.session.prompt('go on');
      expect(h.sent()).toContain('no longer /fixture/first');
    });
  });

  await describe('change-folder — the folders to choose from', async () => {
    const choose = (chosen: string[], used: string[], gone: string[] = []) =>
      folderChoices({ now: '/now', chosen, used, isUsable: (path) => !gone.includes(path) });

    await it('the chosen ones first, each once, without the one it is in and those that are gone', () => {
      expect(choose(['/a', '/now', '/b'], ['/c', '/a', '/d'], ['/b'])).toStrictEqual(['/a', '/c', '/d']);
    });

    await it('stops at eight, and does not look at hundreds that are gone', () => {
      const many = Array.from({ length: 500 }, (_v, i) => `/f${i}`);
      expect(choose([], many).length).toBe(8);
      let looked = 0;
      const none = folderChoices({
        now: '/n',
        chosen: [],
        used: many,
        isUsable: () => ((looked += 1), false),
      });
      expect([none.length, looked]).toStrictEqual([0, 40]);
    });
  });
};
