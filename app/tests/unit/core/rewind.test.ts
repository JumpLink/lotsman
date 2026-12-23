import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import { REWIND_METHODS, type UserMessage } from '@lotsman/acp/cursors';
import {
  AgentSession,
  RewindInProgressError,
  RewindRefusedError,
  SENT_AGAIN_LINE,
  STEER_UNREAD_LINE,
  rewindPoints,
  transcriptHistory,
  type RewindResult,
} from '@lotsman/core';
import {
  createSessionStore,
  createTurnWriter,
  newSession,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const AT = '2026-12-22T10:00:00.000Z';
const ID = 'ses_fixture_rewind';
const OTHER = 'ses_fixture_other';
const STRONG = 'openrouter/openai/gpt-6.1-sol';
const WEAK = 'github-copilot/gpt-5.5-codex';

const asked = (text: string, at = AT): TranscriptEntry => ({ kind: 'user', text, at, prompt: true });
const answered = (text: string, cursor?: string, model?: string): TranscriptEntry => ({
  kind: 'agent',
  text,
  at: AT,
  ...(cursor ? { promptRef: { cursor, ...(model ? { model } : {}) } } : {}),
});
const known = (text: string, cursorId: string | null, rewindable = cursorId !== null): UserMessage => ({
  text,
  cursorId,
  rewindable,
});
const found = (turns: TranscriptEntry[], messages: UserMessage[]): [string, number][] =>
  rewindPoints(turns, messages).map((point) => [point.cursorId, point.index]);

interface Harness {
  readonly session: AgentSession;
  readonly agent: FixtureAgent;
  readonly store: SessionStore;
  readonly dir: string;
  readonly rewound: RewindResult[];
  texts(): string[];
  /** The next start of the agent fails. */
  readonly faults: { start: boolean };
}

/** A chat over a real store, with two earlier turns lotsman recorded before it knew cursors. */
async function withChat(options: FixtureAgentOptions, run: (h: Harness) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-rewind-'));
  const agent = new FixtureAgent({ rewind: 'both', history: ['one', 'two'], ...options });
  const store = createSessionStore(join(dir, 'sessions.json'));
  for (const id of [ID, OTHER]) {
    store.create(newSession({ id, agent: 'fixture', cwd: '/fixture', at: AT }));
    store.append(id, [asked('one'), answered('1'), asked('two'), answered('2')]);
  }
  const writer = createTurnWriter(store);
  const rewound: RewindResult[] = [];
  const faults = { start: false };
  let clock = 0;
  let peer = agent;
  const session = new AgentSession({
    command: { id: 'fixture', title: 'Fixture', program: 'fixture', args: [] },
    now: () => new Date(Date.parse(AT) + ++clock).toISOString(),
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onRewound: (_id, result) => rewound.push(result),
      // A person who has not answered yet.
      onPermission: () => new Promise(() => {}),
    },
    append: (id, entries) => writer.append(id, entries),
    history: transcriptHistory(store, writer),
    open: async (open) => {
      if (faults.start) throw new Error('no such program');
      // The next process, after the first one died.
      if (peer.closed) peer = new FixtureAgent({ rewind: 'both', history: ['one', 'two'], ...options });
      const client = new AcpClient({
        transport: peer.transport,
        gate: open.gate,
        airExtensions: open.airExtensions === true,
      });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
    },
  });
  session.bind({ id: ID, cwd: '/fixture' });
  try {
    const texts = (): string[] => {
      writer.flush();
      return (store.get(ID)?.turns ?? []).map((turn) => turn.text);
    };
    await run({ session, agent, store, dir, rewound, texts, faults });
  } finally {
    writer.flush();
    await session.shutdown(0);
    rmSync(dir, { recursive: true, force: true });
  }
}

async function refusal(run: Promise<unknown>): Promise<RewindRefusedError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof RewindRefusedError) return error;
    throw error;
  }
  throw new Error('the rewind was not refused');
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

export default async () => {
  await describe('rewindPoints — which line a cursor belongs to', async () => {
    await it('goes by the recorded cursor, whatever the texts say', async () => {
      const turns = [asked('go on'), answered('1'), asked('go on'), answered('2', 'c2', STRONG)];
      const [point, ...rest] = rewindPoints(turns, [known('with context', null), known('else', 'c2')]);
      expect(rest.length).toBe(0);
      expect(point).toStrictEqual({
        cursorId: 'c2',
        index: 2,
        text: 'go on',
        at: AT,
        model: STRONG,
        prompts: 1,
      });
    });

    await it('matches older lines by order and text, also behind context put in front', async () => {
      const turns = [asked('one'), answered('1'), asked('two'), answered('2'), asked('three')];
      const messages = [known('one', null), known('Spoken aloud.\n\ntwo', 'c2'), known('three', 'c3')];
      expect(found(turns, messages)).toStrictEqual([
        ['c2', 2],
        ['c3', 4],
      ]);
    });

    await it('knows messages written without the prompt mark: the CLI, and a window before it existed', async () => {
      const turns = [asked('one'), answered('1'), asked('two')].map(({ prompt: _prompt, ...rest }) => rest);
      expect(found(turns, [known('one', null), known('two', 'c2')])).toStrictEqual([['c2', 2]]);
    });

    await it('tells repeated messages apart when both sides have all of them', async () => {
      const turns = [asked('go on'), asked('go on'), asked('go on')];
      expect(found(turns, [known('go on', null), known('go on', 'c2'), known('go on', 'c3')])).toStrictEqual([
        ['c2', 1],
        ['c3', 2],
      ]);
    });

    await it('offers no point where two lines could be meant: a wrong cut deletes the wrong messages', async () => {
      const turns = [asked('one'), asked('go on'), asked('go on'), asked('last')];
      expect(found(turns, [known('one', null), known('go on', 'c2'), known('last', 'c3')])).toStrictEqual([
        ['c3', 3],
      ]);
    });

    await it('skips lines the agent does not know, and cursors it does not let go back to', async () => {
      const turns = [asked('one'), asked('/compact'), asked('two'), asked('three')];
      const messages = [known('one', null), known('two', 'c2', false), known('three', 'c3')];
      expect(found(turns, messages)).toStrictEqual([['c3', 3]]);
      expect(found(turns, [])).toStrictEqual([]);
      expect(found([], messages)).toStrictEqual([]);
    });

    const added = (text: string): TranscriptEntry => ({ ...asked(text), steered: true });
    const noted = (text: string): TranscriptEntry => ({ kind: 'system', text, at: AT });

    await it('gives a turn’s cursor to the message that started it, not to one added to it', async () => {
      const turns = [asked('one'), answered('1'), asked('two'), added('and this'), answered('2', 'c2')];
      expect(found(turns, [known('one', null), known('two', 'c2')])).toStrictEqual([['c2', 2]]);
    });

    await it('takes no line for messages that were sent again together: a cut would split them', async () => {
      const turns = [
        asked('first'),
        added('one'),
        added('two'),
        answered('1', 'c1'),
        noted(STEER_UNREAD_LINE),
        noted(SENT_AGAIN_LINE),
        answered('2', 'c2'),
        asked('last'),
        answered('3', 'c3'),
      ];
      const messages = [known('first', 'c1'), known('one\n\ntwo', 'c2'), known('last', 'c3')];
      expect(found(turns, messages)).toStrictEqual([
        ['c1', 0],
        ['c3', 7],
      ]);
    });
  });

  await describe('AgentSession.rewind', async () => {
    await it('offers nothing before the agent runs, and loads the session on request', async () => {
      await withChat({}, async ({ session, agent }) => {
        expect(session.rewindPoints()).toStrictEqual([]);
        expect((await session.prepareRewind()).map((point) => point.text)).toStrictEqual(['two']);
        expect(agent.prompts.length).toBe(0);
      });
    });

    await it('tells a menu what is reachable without starting the agent, and starts it when asked', async () => {
      await withChat({}, async ({ session, agent }) => {
        expect(await session.rewindTargets()).toStrictEqual({ loaded: false, offered: false, points: [] });
        expect(session.agentRunning).toBe(false);
        const { loaded, offered, points } = await session.rewindTargets(true);
        expect([loaded, offered]).toStrictEqual([true, true]);
        expect(points.map((point) => point.text)).toStrictEqual(['two']);
        expect(agent.prompts.length).toBe(0);
      });
    });

    await it('an agent that died between turns is not loaded: it is started again and reset', async () => {
      await withChat({}, async ({ session, agent, texts }) => {
        await session.prompt('three');
        expect((await session.rewindTargets()).loaded).toBe(true);
        agent.vanish('the agent process ended with code 1');
        expect((await session.rewindTargets()).loaded).toBe(false);
        expect(session.snapshot.attachment.status).toBe('none');
        const { points } = await session.rewindTargets(true);
        await session.rewind(points.find((point) => point.text === 'two')!.cursorId);
        expect(texts()).toStrictEqual(['one', '1']);
      });
    });

    await it('one that died over background work can be reset as well', async () => {
      await withChat({}, async ({ session, agent, texts }) => {
        await session.prompt('three');
        agent.pushUpdate(ID, {
          sessionUpdate: 'async_task_spawned',
          asyncTaskId: 't1',
          name: 'run the suite',
          taskType: 'bash',
        });
        await settle();
        expect(session.tasksRunning).toBe(true);
        agent.vanish('the agent process ended with code 1');
        expect(session.snapshot.attachment.status).toBe('gone');
        expect((await session.rewindTargets()).loaded).toBe(false);
        const { points } = await session.rewindTargets(true);
        await session.rewind(points.find((point) => point.text === 'two')!.cursorId);
        expect(texts()).toStrictEqual(['one', '1']);
        expect(session.snapshot.attachment.status).toBe('attached');
      });
    });

    await it('and the next message goes to a new one', async () => {
      await withChat({}, async ({ session, agent, texts }) => {
        await session.prompt('three');
        agent.vanish('the agent process ended with code 1');
        await session.prompt('four');
        expect(texts().slice(-2)).toStrictEqual(['four', 'answer']);
      });
    });

    await it('says why the agent did not start, and leaves the chat as it was', async () => {
      await withChat({}, async ({ session, faults }) => {
        faults.start = true;
        let said = '';
        await session.rewindTargets(true).catch((error: unknown) => (said = String(error)));
        expect(said).toContain('no such program');
        expect(session.snapshot.attachment.status).toBe('none');
        faults.start = false;
        expect((await session.rewindTargets(true)).points.map((point) => point.text)).toStrictEqual(['two']);
      });
    });

    await it('cuts the agent and the record at the same message, and goes on from there', async () => {
      await withChat({}, async ({ session, agent, store, dir, rewound, texts }) => {
        const file = (id: string): string => readFileSync(join(dir, 'sessions.d', `${id}.jsonl`), 'utf8');
        const other = file(OTHER);
        await session.prompt('three');
        await session.prompt('four');
        const point = session.rewindPoints().find((candidate) => candidate.text === 'three')!;
        expect(point.prompts).toBe(2);
        await session.rewind(point.cursorId);
        expect(agent.remembered).toStrictEqual(['one', 'two']);
        expect(texts()).toStrictEqual(['one', '1', 'two', '2']);
        expect(rewound.length).toBe(1);
        await session.prompt('instead');
        expect(texts().slice(4)).toStrictEqual(['instead', 'answer']);
        expect(agent.remembered).toStrictEqual(['one', 'two', 'instead']);
        // Another session of the person's is not touched, byte for byte.
        expect(file(OTHER)).toBe(other);
        expect(store.get(OTHER)?.turns.length).toBe(4);
      });
    });

    await it('records the cursor and the model on the first line of the turn', async () => {
      await withChat({}, async ({ session, store, texts }) => {
        await session.prompt('three');
        texts();
        const turns = store.get(ID)!.turns;
        expect(turns[4]?.promptRef).toBe(undefined);
        expect(turns[5]?.promptRef).toStrictEqual({ cursor: 'before:m3', model: STRONG });
      });
    });

    await it('stops a running turn as part of it', async () => {
      await withChat({ holdTurn: true }, async ({ session, agent, texts }) => {
        await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        expect(session.turnRunning).toBe(true);
        await session.rewind(session.rewindPoints()[0]!.cursorId);
        await turn;
        expect(session.turnRunning).toBe(false);
        expect(agent.remembered).toStrictEqual(['one']);
        expect(texts()).toStrictEqual(['one', '1']);
      });
    });

    await it('says what runs when the agent only has the method that refuses, and changes nothing', async () => {
      await withChat({ rewind: 'air', backgroundWork: true }, async ({ session, agent, rewound, texts }) => {
        const [point] = await session.prepareRewind();
        agent.pushUpdate(ID, {
          sessionUpdate: 'async_task_spawned',
          asyncTaskId: 't1',
          name: 'Sleep a while',
        });
        const error = await refusal(session.rewind(point!.cursorId));
        expect(error.reason).toBe('backgroundWork');
        expect(error.running).toStrictEqual(['Sleep a while']);
        expect(error.message.includes('Sleep a while')).toBe(true);
        expect(texts().length).toBe(4);
        expect(agent.remembered.length).toBe(2);
        expect(rewound.length).toBe(0);
      });
    });

    await it('leaves a running turn running when that agent refuses', async () => {
      await withChat({ rewind: 'air', holdTurn: true }, async ({ session, agent }) => {
        const [point] = await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        expect((await refusal(session.rewind(point!.cursorId))).reason).toBe('busy');
        expect(session.turnRunning).toBe(true);
        agent.releaseTurn();
        await turn;
      });
    });

    await it('refuses a message the agent cannot go back to without asking it', async () => {
      await withChat({}, async ({ session, agent }) => {
        await session.prepareRewind();
        expect((await refusal(session.rewind('before:m1'))).reason).toBe('unavailable');
        expect(agent.calls(REWIND_METHODS.standard).length).toBe(0);
      });
    });

    /** A turn in which the agent moves to `to` on its own, as a safeguard fallback does. */
    const fallBack = async ({ session, agent }: Harness, text: string, to: string): Promise<void> => {
      const turn = session.prompt(text);
      await settle();
      agent.pushConfigOptionUpdate(ID, 'model', to);
      agent.releaseTurn();
      await turn;
    };
    const plainTurn = async ({ session, agent }: Harness, text: string): Promise<void> => {
      const turn = session.prompt(text);
      await settle();
      agent.releaseTurn();
      await turn;
    };
    const goBackTo = async ({ session }: Harness, text: string): Promise<RewindResult> =>
      session.rewind(session.rewindPoints().find((candidate) => candidate.text === text)!.cursorId);

    await it('takes back a fallback: the adapter keeps the substitute across a rewind', async () => {
      await withChat({ holdTurn: true }, async (h) => {
        await h.session.prepareRewind();
        await fallBack(h, 'three', WEAK);
        const result = await goBackTo(h, 'three');
        expect([result.model, result.modelNotRestored]).toStrictEqual([STRONG, false]);
        expect(h.agent.configSets.map((set) => set.value)).toStrictEqual([STRONG]);
      });
    });

    await it('sets the picked effort again on the model it went back to (ADR 0049)', async () => {
      const effortsByModel = { [STRONG]: ['low', 'high'] };
      await withChat({ holdTurn: true, effortsByModel }, async (h) => {
        await h.session.prepareRewind();
        await h.session.setConfigOption('effort', 'high');
        await fallBack(h, 'three', WEAK);
        await goBackTo(h, 'three');
        expect(h.agent.configSets.map((set) => set.value)).toStrictEqual(['high', STRONG, 'high']);
      });
    });

    await it('leaves the substitute when the person picked it as it was', async () => {
      await withChat({ holdTurn: true }, async (h) => {
        await h.session.prepareRewind();
        await fallBack(h, 'three', WEAK);
        await h.session.setConfigOption('model', WEAK);
        expect((await goBackTo(h, 'three')).model).toBe(WEAK);
        expect(h.agent.configSets.length).toBe(0);
      });
    });

    await it('says so when the agent refuses that model', async () => {
      await withChat({ holdTurn: true, refuseConfigOptions: ['model'] }, async (h) => {
        await h.session.prepareRewind();
        await fallBack(h, 'three', WEAK);
        const result = await goBackTo(h, 'three');
        expect([result.model, result.modelNotRestored]).toStrictEqual([WEAK, true]);
      });
    });

    await it('keeps a message sent after the fallback on the model it was sent to', async () => {
      await withChat({ holdTurn: true }, async (h) => {
        await h.session.prepareRewind();
        await fallBack(h, 'three', WEAK);
        await plainTurn(h, 'four');
        expect((await goBackTo(h, 'four')).model).toBe(WEAK);
        expect(h.agent.configSets.length).toBe(0);
      });
    });

    await it('leaves a model nobody saw the agent fall back to: the person may have picked it', async () => {
      // As after a restart, or a pick in another window: the message says one model, the agent is on
      // another, and nothing says why.
      await withChat({}, async (h) => {
        await h.session.prompt('three');
        h.agent.pushConfigOptionUpdate(ID, 'model', WEAK);
        const result = await goBackTo(h, 'three');
        expect([result.model, result.modelNotRestored]).toStrictEqual([WEAK, false]);
        expect(h.agent.configSets.length).toBe(0);
      });
    });

    await it('leaves a model the person picked, here or with /model, also after a fallback', async () => {
      await withChat({ holdTurn: true }, async (h) => {
        await h.session.prepareRewind();
        await fallBack(h, 'three', WEAK);
        await h.session.setConfigOption('model', STRONG);
        await h.session.setConfigOption('model', WEAK);
        expect((await goBackTo(h, 'three')).model).toBe(WEAK);
      });
      await withChat({ holdTurn: true }, async (h) => {
        await h.session.prepareRewind();
        await plainTurn(h, 'three');
        await fallBack(h, '/model codex', WEAK);
        expect((await goBackTo(h, 'three')).model).toBe(WEAK);
      });
    });

    await it('closes a confirmation the dropped turns asked for, and a refused rewind leaves it open', async () => {
      const action = { kind: 'run-command', summary: 'Run a command', details: [] };
      await withChat({}, async ({ session }) => {
        const [point] = await session.prepareRewind();
        let ran = 0;
        const done = session.confirm(action, () => ++ran);
        const { id } = session.confirmations.pendingIn('window')!;
        await session.rewind(point!.cursorId);
        expect(session.confirmations.get(id)?.status).toBe('expired');
        session.confirmations.answer(id, true);
        expect((await done).type).toBe('not-run');
        expect(ran).toBe(0);
      });
      await withChat({ rewind: 'air', backgroundWork: true }, async ({ session }) => {
        const [point] = await session.prepareRewind();
        void session.confirm(action, () => {});
        const { id } = session.confirmations.pendingIn('window')!;
        await refusal(session.rewind(point!.cursorId));
        expect(session.confirmations.get(id)?.status).toBe('pending');
        session.confirmations.answer(id, false);
      });
    });

    await it('refuses every message sent meanwhile, for this session and for one opened meanwhile', async () => {
      await withChat({}, async ({ session, agent, store, texts }) => {
        const [point] = await session.prepareRewind();
        const rewind = session.rewind(point!.cursorId);
        expect(session.snapshot.rewinding).toBe(true);
        const sent = [session.prompt('next'), session.prompt('and this')];
        while (agent.calls(REWIND_METHODS.standard).length === 0) await Promise.resolve();
        const restarted = session.restartAgent();
        session.bind({ id: OTHER, cwd: '/fixture' });
        sent.push(session.prompt('for the other one'));
        for (const each of await Promise.allSettled(sent))
          expect(each.status === 'rejected' && each.reason instanceof RewindInProgressError).toBe(true);
        expect(await restarted).toBe(false);
        await rewind;
        expect('rewinding' in session.snapshot).toBe(false);
        expect(texts()).toStrictEqual(['one', '1']);
        expect(store.get(OTHER)?.turns.length).toBe(4);
        expect(agent.prompts.length).toBe(0);
        session.bind({ id: ID, cwd: '/fixture' });
        await session.prompt('next');
        expect(texts()).toStrictEqual(['one', '1', 'next', 'answer']);
      });
    });

    const ADDS: FixtureAgentOptions = { steering: true, holdTurn: true };

    await it('forgets what was added to a turn it cut: not offered again, and a claim to repeat it is none', async () => {
      await withChat(ADDS, async ({ session, agent, texts }) => {
        await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        agent.pushUpdate(ID, {
          sessionUpdate: 'tool_call',
          toolCallId: 'a',
          status: 'pending',
          title: 'sleep',
        });
        expect(await session.steer('and this', [], null, 'x')).toBe('injected');
        session.stop();
        await turn;
        expect(session.snapshot.steerWait).toStrictEqual({ for: 'lost', unread: ['x'] });
        await session.rewind(session.rewindPoints().find((point) => point.text === 'three')!.cursorId);
        expect(session.snapshot.steerWait).toBe(null);
        expect(texts()).toStrictEqual(['one', '1', 'two', '2']);
        const again = session.prompt('and this', [], null, ['x']);
        await settle();
        agent.releaseTurn();
        await again;
        expect(texts()[4]).toBe('and this');
        expect(texts().includes(SENT_AGAIN_LINE)).toBe(false);
      });
    });

    await it('keeps what was added to an earlier turn, which is still in the record', async () => {
      await withChat(ADDS, async ({ session, agent, texts }) => {
        await session.prepareRewind();
        for (const text of ['three', 'four']) {
          const turn = session.prompt(text);
          await settle();
          agent.pushUpdate(ID, {
            sessionUpdate: 'tool_call',
            toolCallId: text,
            status: 'pending',
            title: 'sleep',
          });
          if (text === 'three') await session.steer('and this', [], null, 'x');
          session.stop();
          await turn;
        }
        await session.rewind(session.rewindPoints().find((point) => point.text === 'four')!.cursorId);
        const again = session.prompt('and this', [], null, ['x']);
        await settle();
        agent.releaseTurn();
        await again;
        expect(texts().filter((text) => text === 'and this').length).toBe(1);
        expect(texts().includes(SENT_AGAIN_LINE)).toBe(true);
      });
    });

    await it('a message on its way into the turn goes with it, whenever the agent answers', async () => {
      for (const late of [false, true]) {
        await withChat({ ...ADDS, holdSteer: true }, async ({ session, agent, texts }) => {
          await session.prepareRewind();
          const turn = session.prompt('three');
          await settle();
          const steered = session.steer('and this', [], null, 'x');
          await settle();
          const rewind = session.rewind(session.rewindPoints()[0]!.cursorId);
          expect(session.snapshot.canSteer).toBe(false);
          expect(await session.steer('too late')).toBe('promptRequired');
          if (!late) agent.answerSteer('injected');
          await rewind;
          await turn;
          if (late) agent.answerSteer('injected');
          expect(await steered).toBe(late ? 'promptRequired' : 'injected');
          expect(texts()).toStrictEqual(['one', '1']);
          expect(session.snapshot.steerWait).toBe(null);
          expect(agent.steers.length).toBe(1);
        });
      }
    });

    await it('a refused rewind leaves what was added to the running turn where it is', async () => {
      await withChat({ ...ADDS, rewind: 'air' }, async ({ session, agent, texts }) => {
        const [point] = await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        agent.pushUpdate(ID, {
          sessionUpdate: 'tool_call',
          toolCallId: 'a',
          status: 'pending',
          title: 'sleep',
        });
        await session.steer('and this', [], null, 'x');
        await refusal(session.rewind(point!.cursorId));
        expect(session.snapshot.canSteer).toBe(true);
        expect(session.snapshot.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep', unread: ['x'] });
        expect(texts().includes('and this')).toBe(true);
        agent.releaseTurn();
        await turn;
      });
    });

    await it('takes messages again after a refused rewind', async () => {
      await withChat({ rewind: 'air', backgroundWork: true }, async ({ session, texts }) => {
        const [point] = await session.prepareRewind();
        await refusal(session.rewind(point!.cursorId));
        expect('rewinding' in session.snapshot).toBe(false);
        await session.prompt('next');
        expect(texts().slice(4)).toStrictEqual(['next', 'answer']);
      });
    });

    const PERMISSION = [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    ];

    await it('leaves an open permission question alone when the agent refuses instead of stopping', async () => {
      await withChat({ rewind: 'air', permissionOptions: PERMISSION }, async ({ session, agent }) => {
        const [point] = await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        expect(session.permissionWaiting).toBe(true);
        expect((await refusal(session.rewind(point!.cursorId))).reason).toBe('busy');
        expect(session.permissionWaiting).toBe(true);
        expect(agent.permissionOutcomes.length).toBe(0);
        session.stop();
        await turn;
      });
    });

    await it('closes that question when the agent stops the work, asking for the method without a session', async () => {
      await withChat({ permissionOptions: PERMISSION }, async ({ session, agent, texts }) => {
        const [point] = await session.prepareRewind();
        const turn = session.prompt('three');
        await settle();
        expect(session.permissionWaiting).toBe(true);
        await session.rewind(point!.cursorId);
        await turn;
        expect(agent.permissionOutcomes.map((o) => o?.outcome.outcome)).toStrictEqual(['cancelled']);
        expect(agent.calls(REWIND_METHODS.standard).map((call) => call.params)).toStrictEqual([
          {},
          { sessionId: ID, cursorId: point!.cursorId },
        ]);
        expect(texts()).toStrictEqual(['one', '1']);
      });
    });

    await it('loads the session again when the agent closed it over a failed rewind', async () => {
      await withChat({ rewindClosesSession: true }, async ({ session, agent, texts }) => {
        const [point] = await session.prepareRewind();
        const loads = agent.calls('session/load').length;
        expect((await refusal(session.rewind(point!.cursorId))).reason).toBe('refused');
        expect(agent.calls('session/load').length).toBe(loads + 1);
        expect(texts().length).toBe(4);
        await session.prompt('next');
        expect(texts().slice(4)).toStrictEqual(['next', 'answer']);
        expect(agent.remembered).toStrictEqual(['one', 'two', 'next']);
      });
    });
  });
};
