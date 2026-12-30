// A chat that goes on with another account of its agent (ADR 0056): the agent ends first, the record changes
// last, and whatever fails leaves the chat where it was. The agent is the fixture one, over the real client.
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  accountChoices,
  accountEntry,
  accountToGoOnWith,
  boundSession,
  composerMenu,
  composerSettings,
  conversationRecord,
  emptyConfigRow,
  endTasksQuestion,
  limitNotice,
  noticeOnRecord,
  NO_MCP_TOGGLES,
  onAccountRef,
  quotaFromRefusal,
  quotaView,
  turnFailureEntry,
  type NewChatAgent,
} from '@lotsman/core';
import { agentRefOf, withAccount, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_account';
const START = Date.parse('2026-10-01T12:00:00.000Z');
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

/** One chat, with what happened to its processes, files and record in the order it happened. */
function chat(options: { second?: FixtureAgentOptions; first?: FixtureAgentOptions } = {}) {
  const agents = {
    first: new FixtureAgent({ sessionId: ID, ...options.first }),
    work: new FixtureAgent({ sessionId: ID, ...options.second }),
  };
  const log: string[] = [];
  /** Which session each agent was started for, and whose its temporary folder became. */
  const folders: string[] = [];
  const turns: TranscriptEntry[] = [];
  const fail: { move?: Error; save?: Error } = {};
  /** What the copy of the files waits for, with what may call it off. */
  const copy: { until?: (signal: AbortSignal) => Promise<void> } = {};
  let tick = 0;
  let gone = false;
  let listed = true;
  let record: SessionRecord = conversationRecord({
    id: ID,
    agent: 'claude',
    agentSource: 'host',
    cwd: '/fixture/tree',
    prompt: 'first',
    at: at(0),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
  const session = new AgentSession({
    command: { id: 'claude', title: 'Agent', program: 'agent', args: [] },
    now: () => at(++tick),
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onAccount: (_id, account) => void log.push(`told ${account}`),
    },
    append: (_id, entries) => void turns.push(...entries),
    create: () => {},
    history: { read: () => turns, cut: () => {} },
    folderGone: () => gone,
    resolveAgent: async (id, source, account) =>
      account !== undefined && !listed
        ? { problem: `no account ${account}` }
        : {
            agent: {
              command: {
                id,
                title: 'Agent',
                program: 'agent',
                args: [],
                ...(account === undefined ? {} : { account, env: { FOLDER: account } }),
              },
              source: source ?? 'host',
              version: null,
              isolation: null,
            },
          },
    toAccount: async ({ agent }, account, signal) => {
      log.push(`move ${agent.account ?? null} to ${account}`);
      await copy.until?.(signal);
      if (fail.move) throw fail.move;
      return {
        label: `Agent ${account ?? 'own'}`,
        note: null,
        settle: () => void log.push('settle'),
        undo: () => void log.push('undo'),
      };
    },
    saveAccount: (_id, account) => {
      if (fail.save) throw fail.save;
      log.push(`save ${account}`);
      record = withAccount(record, account);
    },
    open: async (o) => {
      const name = o.command.account === 'work' ? 'work' : 'first';
      log.push(`open ${name}`);
      folders.push(`${name} for ${o.session}`);
      const client = new AcpClient({ transport: agents[name].transport, gate: o.gate });
      await client.initialize();
      return {
        client,
        logLines: [],
        agentInfo: 'FixtureAgent 0.1.0',
        keepTmpFor: (id) => void folders.push(`${name} keeps for ${id}`),
        close: async () => void log.push(`close ${name}`),
      };
    },
  });
  session.bind(boundSession(record));
  return {
    agents,
    log,
    folders,
    turns,
    fail,
    copy,
    session,
    record: () => record,
    loseFolder: () => void (gone = true),
    unlist: () => void (listed = false),
  };
}

const refusal = async (what: Promise<unknown>): Promise<string> =>
  what.then(
    () => 'nothing',
    (error: Error) => error.message,
  );

const HOST = { source: 'host' as const };
const AGENTS: NewChatAgent[] = [
  { id: 'claude', ...HOST, label: 'Claude Code' },
  { id: 'claude', ...HOST, label: 'Claude Code · Work', account: 'work' },
  { id: 'pi', ...HOST, label: 'Pi' },
];

export default async () => {
  await describe('change-account — the way there', async () => {
    await it('ends the agent, moves the files, loads there, and only then changes the record', async () => {
      const h = chat();
      await h.session.prompt('one');
      await h.session.changeAccount('work');
      expect(h.log).toStrictEqual([
        'open first',
        'close first',
        'move null to work',
        'open work',
        'save work',
        'settle',
        'told work',
      ]);
      expect(h.agents.work.calls('session/load').length).toBe(1);
      expect(h.agents.work.prompts.length).toBe(0);
      expect(h.record().agentAccount).toBe('work');
      expect(h.turns.at(-1)?.notice?.account).toBe('work');
      await h.session.prompt('two');
      expect([h.agents.first.prompts.length, h.agents.work.prompts.length]).toStrictEqual([1, 1]);
    });

    await it('starts the new agent for the same session, so its temporary folder comes along', async () => {
      const h = chat();
      await h.session.prompt('one');
      await h.session.changeAccount('work');
      expect(h.folders).toStrictEqual([
        `first for ${ID}`,
        `first keeps for ${ID}`,
        `work for ${ID}`,
        `work keeps for ${ID}`,
      ]);
    });

    await it('goes back to the agent’s own login later, and does nothing for the account it is on', async () => {
      const h = chat();
      await h.session.changeAccount('work');
      await h.session.changeAccount(null);
      expect('agentAccount' in h.record()).toBe(false);
      const before = h.log.length;
      await h.session.changeAccount(null);
      expect(h.log.length).toBe(before);
    });

    await it('a message sent meanwhile waits, and goes to the new account', async () => {
      const h = chat({ second: { holdLoad: true } });
      const moving = h.session.changeAccount('work');
      expect(h.session.snapshot.changingAccount).toBe(true);
      const sent = h.session.prompt('meanwhile');
      expect(await h.session.restartAgent()).toBe(false);
      while (h.agents.work.calls('session/load').length === 0) await new Promise((r) => setTimeout(r, 1));
      expect(h.agents.work.prompts.length).toBe(0);
      h.agents.work.releaseLoad();
      await moving;
      await sent;
      expect(h.session.snapshot.changingAccount).toBe(undefined);
      expect([h.agents.first.prompts.length, h.agents.work.prompts.length]).toStrictEqual([0, 1]);
    });
  });

  await describe('change-account — nothing is lost', async () => {
    await it('an agent that cannot load it there is ended before the files go back', async () => {
      const h = chat({ second: { loadError: { code: -32002, message: 'Resource not found' } } });
      const why = await refusal(h.session.changeAccount('work'));
      expect(why).toContain('Resource not found');
      expect(why).toContain('Agent work');
      expect(h.log).toStrictEqual(['move null to work', 'open work', 'close work', 'undo']);
      expect('agentAccount' in h.record()).toBe(false);
      expect(h.turns.length).toBe(0);
      await h.session.prompt('still here');
      expect(h.agents.first.prompts.length).toBe(1);
    });

    await it('a record that cannot be written leaves it on the old account', async () => {
      const h = chat();
      h.fail.save = new Error('disk full');
      expect(await refusal(h.session.changeAccount('work'))).toContain('disk full');
      expect(h.log.slice(-2)).toStrictEqual(['close work', 'undo']);
      await h.session.prompt('still here');
      expect(h.agents.first.prompts.length).toBe(1);
    });

    await it('files that cannot be moved start nothing', async () => {
      const h = chat();
      h.fail.move = new Error('no session file');
      expect(await refusal(h.session.changeAccount('work'))).toBe('no session file');
      expect(h.log).toStrictEqual(['move null to work']);
    });

    await it('another chat opened meanwhile leaves this one where it was', async () => {
      const h = chat({ second: { holdLoad: true } });
      const moving = refusal(h.session.changeAccount('work'));
      while (h.agents.work.calls('session/load').length === 0) await new Promise((r) => setTimeout(r, 1));
      h.session.bind(null);
      h.agents.work.releaseLoad();
      expect(await moving).not.toBe('nothing');
      expect(h.log.slice(-2)).toStrictEqual(['close work', 'undo']);
      expect('agentAccount' in h.record()).toBe(false);
      expect(h.session.snapshot.sessionId).toBe(null);
    });
  });

  await describe('change-account — while the files are copied', async () => {
    /** A copy that goes on until it is called off or `end` is called. */
    const held = (h: ReturnType<typeof chat>) => {
      let end = (): void => {};
      const begun = new Promise<void>((begins) => {
        h.copy.until = (signal) =>
          new Promise<void>((done, stop) => {
            end = done;
            signal.addEventListener('abort', () => stop(new Error('called off')));
            begins();
          });
      });
      return { begun, end: () => end() };
    };

    await it('a message waits, and nothing else may start the old agent or move the chat again', async () => {
      const h = chat();
      const copy = held(h);
      const moving = h.session.changeAccount('work');
      await copy.begun;
      expect(h.session.snapshot.changingAccount).toBe(true);
      expect(await refusal(h.session.changeAccount('work'))).not.toBe('nothing');
      expect(await refusal(h.session.rewind('any'))).not.toBe('nothing');
      expect(await h.session.restartAgent({ reattach: true })).toBe(false);
      const sent = h.session.prompt('meanwhile');
      await new Promise((r) => setTimeout(r, 5));
      expect(h.log).toStrictEqual(['move null to work']);
      copy.end();
      await moving;
      await sent;
      expect([h.agents.first.prompts.length, h.agents.work.prompts.length]).toStrictEqual([0, 1]);
    });

    await it('opening another chat calls it off, and no agent is started', async () => {
      const h = chat();
      const copy = held(h);
      const moving = refusal(h.session.changeAccount('work'));
      await copy.begun;
      h.session.bind(null);
      expect(await moving).toContain('Another chat');
      expect(h.log).toStrictEqual(['move null to work']);
      expect('agentAccount' in h.record()).toBe(false);
    });

    await it('closing the chat calls it off, also when the copy is there by then', async () => {
      for (const listens of [true, false]) {
        const h = chat();
        const copy = held(h);
        if (!listens) h.copy.until = async () => h.session.shutdown();
        const moving = refusal(h.session.changeAccount('work'));
        if (listens) {
          await copy.begun;
          await h.session.shutdown();
        }
        expect(await moving).toContain('closed');
        expect(h.log).toStrictEqual(['move null to work', ...(listens ? [] : ['undo'])]);
        expect('agentAccount' in h.record()).toBe(false);
      }
    });
  });

  await describe('change-account — an account taken off the list', async () => {
    await it('gets no more messages, not even from the agent that still runs on it', async () => {
      const it = chat();
      await it.session.changeAccount('work');
      await it.session.prompt('one');
      const sent = it.agents.work.prompts.length;
      expect(sent).toBe(1);
      it.unlist();
      await it.session.prompt('two');
      expect(it.agents.work.prompts.length).toBe(sent);
      expect(it.agents.first.prompts.length).toBe(0);
      expect(it.turns.at(-1)?.delivery?.state).toBe('missed');
    });
  });

  await describe('change-account — refused', async () => {
    await it('while a turn runs, which goes on', async () => {
      const h = chat({ first: { holdTurn: true } });
      const turn = h.session.prompt('long');
      while (h.agents.first.prompts.length === 0) await new Promise((r) => setTimeout(r, 1));
      expect(await refusal(h.session.changeAccount('work'))).not.toBe('nothing');
      expect(h.log).toStrictEqual(['open first']);
      h.agents.first.releaseTurn();
      await turn;
    });

    await it('while a script runs in the background, unless the person lets it end', async () => {
      const h = chat();
      await h.session.prompt('start it');
      const script = { sessionUpdate: 'async_task_spawned', asyncTaskId: 's', taskType: 'shell' };
      h.agents.first.pushUpdate(ID, { ...script, name: 'long tests' });
      while (!h.session.tasksRunning) await new Promise((r) => setTimeout(r, 1));
      expect(await refusal(h.session.changeAccount('work'))).toContain('background');
      expect(h.session.tasksRunning).toBe(true);
      expect(h.log).toStrictEqual(['open first']);

      await h.session.changeAccount('work', true);
      expect(h.record().agentAccount).toBe('work');
      expect(h.session.tasksRunning).toBe(false);
      await h.session.prompt('and now');
      await h.session.prompt('and then');
      const [first, second] = h.agents.work.prompts.map((prompt) => JSON.stringify(prompt));
      expect(first).toContain('long tests');
      expect(first).toContain('and now');
      expect(second).not.toContain('long tests');
    });

    await it('a move that fails after that keeps the account, and the agent still hears of the script', async () => {
      const h = chat();
      await h.session.prompt('start it');
      const script = { sessionUpdate: 'async_task_spawned', asyncTaskId: 's', taskType: 'shell' };
      h.agents.first.pushUpdate(ID, { ...script, name: 'long tests' });
      while (!h.session.tasksRunning) await new Promise((r) => setTimeout(r, 1));
      h.fail.move = new Error('disk full');
      expect(await refusal(h.session.changeAccount('work', true))).toContain('disk full');
      expect('agentAccount' in h.record()).toBe(false);
      await h.session.prompt('and now');
      expect(JSON.stringify(h.agents.first.prompts.at(-1))).toContain('long tests');
    });

    await it('the question names three of what runs and counts the rest', () => {
      const { body } = endTasksQuestion(['a', 'b', 'c', 'd', 'e']);
      expect(body).toContain('“c”');
      expect(body).not.toContain('“d”');
      expect(body).toContain('and 2 more');
      expect(endTasksQuestion(['a']).body).not.toContain('more');
    });

    await it('without its folder, and where no account can be changed', async () => {
      const h = chat();
      h.loseFolder();
      expect(await refusal(h.session.changeAccount('work'))).toContain('/fixture/tree');
      h.session.bind(null);
      expect(await refusal(h.session.changeAccount('work'))).not.toBe('nothing');
      expect(h.log.length).toBe(0);
    });
  });

  await describe('change-account — what is offered', async () => {
    const views = (...agents: string[]) =>
      quotaView(
        agents.map((agent) => quotaFromRefusal(agent, null, 7200, START)),
        START + 1000,
      );

    await it('the accounts of the session’s own agent, each with what is known', () => {
      const choices = accountChoices(AGENTS, { id: 'claude' }, 'opus', views('claude'));
      expect(choices.map(({ account, current, allowance }) => [account, current, allowance])).toStrictEqual([
        [null, true, 'used-up'],
        ['work', false, 'unknown'],
      ]);
      expect(choices[0]?.until).toBe(START + 7200_000);
      expect(accountToGoOnWith(choices)?.account).toBe('work');
      expect(
        accountToGoOnWith(accountChoices(AGENTS, { id: 'claude' }, null, views('claude', 'claude@work'))),
      ).toBe(null);
    });

    await it('nothing for one account, and for a bundled copy', () => {
      expect(accountChoices(AGENTS, { id: 'pi' }, null, []).length).toBe(0);
      expect(accountChoices(AGENTS, { id: 'claude', source: 'bundled' }, null, []).length).toBe(0);
    });

    await it('is a row beside model and effort only when there is a choice', () => {
      const choices = accountChoices(AGENTS, { id: 'claude', account: 'work' }, null, []);
      const pages = (menu: ReturnType<typeof composerMenu>) =>
        composerSettings(menu, null).rows.map(({ page, value }) => [page, value]);
      expect(pages(composerMenu(emptyConfigRow(), NO_MCP_TOGGLES, choices))).toStrictEqual([
        ['account', 'Claude Code · Work'],
      ]);
      expect(composerMenu(emptyConfigRow(), NO_MCP_TOGGLES).visible).toBe(false);
    });

    await it('names an account by the reference a record keeps', () => {
      const ref = onAccountRef({ id: 'claude', source: 'host' }, 'work');
      expect(ref).toStrictEqual({ id: 'claude', source: 'host', account: 'work' });
      expect(onAccountRef(ref, null)).toStrictEqual({ id: 'claude', source: 'host' });
      expect(agentRefOf(withAccount(chat().record(), 'work')).account).toBe('work');
    });
  });

  await describe('change-account — the used-up limit', async () => {
    const asked: TranscriptEntry = { kind: 'user', text: 'do it', at: at(1), sessionId: ID, prompt: true };
    const refused = turnFailureEntry(at(2), { kind: 'usage-limit', until: at(9000) }, ID);

    await it('the banner of the account before does not come back after the move', () => {
      expect(noticeOnRecord([asked, refused], START)?.usage).toBe(true);
      const moved = accountEntry(at(3), ID, 'work', 'Claude Code · Work', null);
      expect(noticeOnRecord([asked, refused, moved], START)).toBe(null);
      const again = turnFailureEntry(at(5), { kind: 'usage-limit', until: at(9000) }, ID);
      expect(noticeOnRecord([asked, refused, moved, { ...asked, at: at(4) }, again], START)?.usage).toBe(
        true,
      );
      expect(limitNotice('rate-limit', '', at(1), 30).usage).toBe(undefined);
    });
  });
};
