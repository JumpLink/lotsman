import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import { REWIND_METHODS, type UserMessage } from '@lotsman/acp/cursors';
import {
  AgentSession,
  RewindRefusedError,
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
  const session = new AgentSession({
    command: { id: 'fixture', title: 'Fixture', program: 'fixture', args: [] },
    now: () => AT,
    events: { onSnapshot: () => {}, onEntries: () => {}, onRewound: (_id, result) => rewound.push(result) },
    append: (id, entries) => writer.append(id, entries),
    history: transcriptHistory(store, writer),
    open: async (open) => {
      const client = new AcpClient({
        transport: agent.transport,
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
    await run({ session, agent, store, dir, rewound, texts });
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
  });

  await describe('AgentSession.rewind', async () => {
    await it('offers nothing before the agent runs, and loads the session on request', async () => {
      await withChat({}, async ({ session, agent }) => {
        expect(session.rewindPoints()).toStrictEqual([]);
        expect((await session.prepareRewind()).map((point) => point.text)).toStrictEqual(['two']);
        expect(agent.prompts.length).toBe(0);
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

    await it('returns to the model the message was sent to after the agent changed it', async () => {
      // The adapter keeps the current model across a rewind, so a fallback would outlive its cause.
      await withChat({}, async ({ session, agent }) => {
        await session.prompt('three');
        agent.pushConfigOptionUpdate(ID, 'model', WEAK);
        const point = session.rewindPoints().find((candidate) => candidate.text === 'three')!;
        const result = await session.rewind(point.cursorId);
        expect(result.model).toBe(STRONG);
        expect(result.modelNotRestored).toBe(false);
        expect(agent.configSets.map((set) => set.value)).toStrictEqual([STRONG]);
      });
    });

    await it('says so when the agent refuses that model', async () => {
      await withChat({ refuseConfigOptions: ['model'] }, async ({ session, agent }) => {
        await session.prompt('three');
        agent.pushConfigOptionUpdate(ID, 'model', WEAK);
        const point = session.rewindPoints().find((candidate) => candidate.text === 'three')!;
        const result = await session.rewind(point.cursorId);
        expect([result.model, result.modelNotRestored]).toStrictEqual([WEAK, true]);
      });
    });

    await it('keeps a model the person picked: a better one is how a bad turn is tried again', async () => {
      await withChat({}, async ({ session }) => {
        await session.prompt('three');
        await session.setConfigOption('model', WEAK);
        const point = session.rewindPoints().find((candidate) => candidate.text === 'three')!;
        expect((await session.rewind(point.cursorId)).model).toBe(WEAK);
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

    await it('holds a message sent meanwhile until the conversation is cut', async () => {
      await withChat({}, async ({ session, agent, texts }) => {
        const [point] = await session.prepareRewind();
        const rewind = session.rewind(point!.cursorId);
        const sent = session.prompt('next');
        await rewind;
        await sent;
        expect(texts()).toStrictEqual(['one', '1', 'next', 'answer']);
        expect(agent.remembered).toStrictEqual(['one', 'next']);
      });
    });
  });
};
