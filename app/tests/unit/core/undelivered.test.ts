/** A message that never reached the agent is said so on record, and goes out with the next one. */
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  OPENCODE_COMMAND,
  boundSession,
  undelivered,
  type ModelPolicy,
  type PromptImage,
} from '@lotsman/core';
import type { SessionRecord, TranscriptEntry } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';
import { syntheticImage } from './prompt-images.test.ts';

const ID = 'ses_fixture_missed';
const START = Date.parse('2026-10-01T12:00:00.000Z');

interface Options extends FixtureAgentOptions {
  readonly turns?: TranscriptEntry[];
  readonly modelPolicy?: ModelPolicy;
}

/** A session over a record in memory, whose folder can go and come back. */
function chat(options: Options = {}) {
  const agent = new FixtureAgent(options);
  const turns: TranscriptEntry[] = [...(options.turns ?? [])];
  const record = { id: ID, agent: 'opencode', cwd: '/fixture', turns } as unknown as SessionRecord;
  const back: string[] = [];
  const notStarted: { text: string; images: readonly PromptImage[] }[] = [];
  const state = { gone: false };
  let tick = turns.length;
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    now: () => new Date(START + ++tick * 1000).toISOString(),
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onImagesRefused: (text) => void back.push(text),
      onNotStarted: (text, images) => void notStarted.push({ text, images }),
    },
    append: (_id, entries) => void turns.push(...entries),
    create: () => {},
    history: { read: () => turns, cut: () => {} },
    folderGone: () => state.gone,
    ...(options.modelPolicy ? { modelPolicy: options.modelPolicy } : {}),
    open: async (o) => {
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  const said = (text: string) => turns.find((one) => one.kind === 'user' && one.text === text)!.at;
  const open = () => undelivered(turns).map(({ text, state: how }) => `${how}: ${text}`);
  const heard = () =>
    agent.prompts.map((blocks) =>
      (blocks as { type: string; text?: string }[]).map((one) => one.text ?? one.type).join('+'),
    );
  const states = () => turns.flatMap((one) => (one.delivery ? [one.delivery.state] : []));
  return { agent, session, turns, record, back, notStarted, state, said, open, heard, states };
}

const until = async (seen: () => boolean): Promise<void> => {
  for (let i = 0; i < 1000 && !seen(); i++) await new Promise((r) => setTimeout(r, 1));
  if (!seen()) throw new Error('it never happened');
};

export default async () => {
  await describe('undelivered — on record', async () => {
    await it('two messages into a folder that is gone go out in their order with the third, once', async () => {
      const h = chat();
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('one');
      await h.session.prompt('two', [], null, [], [h.said('one')]);
      expect(h.open()).toStrictEqual(['missed: one', 'missed: two']);
      expect(h.turns.flatMap((one) => one.delivery?.why ?? [])).toStrictEqual(['folder', 'folder']);
      h.state.gone = false;
      await h.session.prompt('three', [], null, [], [h.said('one'), h.said('two')]);
      expect(h.heard()).toStrictEqual(['one\n\ntwo\n\nthree']);
      expect(h.open()).toStrictEqual([]);
      // The person's lines stay as they were written, once each.
      expect(h.turns.filter((one) => one.kind === 'user').map((one) => one.text)).toStrictEqual([
        'one',
        'two',
        'three',
      ]);
      await h.session.prompt('four', [], null, [], [h.said('one'), h.said('two')]);
      expect(h.heard().at(-1)).toBe('four');
    });

    await it('a tap sends them without a new message, and the record says it was sent again', async () => {
      const h = chat();
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('one');
      h.state.gone = false;
      await h.session.prompt('', [], null, [], [h.said('one')]);
      expect(h.heard()).toStrictEqual(['one']);
      expect(h.states()).toStrictEqual(['missed', 'sent']);
      expect(h.turns.filter((one) => one.kind === 'user').length).toBe(1);
    });

    await it('nothing old goes out by itself, and nothing the record does not call undelivered', async () => {
      const h = chat();
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('one');
      h.state.gone = false;
      await h.session.prompt('two');
      expect(h.heard()).toStrictEqual(['two']);
      expect(h.open()).toStrictEqual(['missed: one']);
      await h.session.prompt('', [], null, [], [h.said('two'), 'never']);
      expect(h.heard()).toStrictEqual(['two']);
    });

    await it('a Stop before it was sent is the person’s, a chat that closes is not', async () => {
      for (const how of ['stop', 'shutdown'] as const) {
        const h = chat({ holdLoad: true });
        h.session.bind(boundSession(h.record));
        const turn = h.session.prompt('one');
        await until(() => h.agent.calls('session/load').length > 0);
        if (how === 'stop') h.session.stop();
        const ended = how === 'shutdown' ? h.session.shutdown(20) : null;
        h.agent.releaseLoad();
        await turn;
        await ended;
        expect(h.heard()).toStrictEqual([]);
        expect(h.open()).toStrictEqual([how === 'stop' ? 'stopped: one' : 'missed: one']);
      }
    });

    await it('one that was sent and failed is not undelivered; those it took along have no answer', async () => {
      const h = chat({ promptError: { code: -32603, message: 'no' } });
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('one');
      h.state.gone = false;
      await h.session.prompt('two', [], null, [], [h.said('one')]);
      expect(h.agent.calls('session/prompt').length).toBe(1);
      expect(h.open()).toStrictEqual(['unanswered: one']);
    });
  });

  await describe('undelivered — an old transcript', async () => {
    const old: TranscriptEntry[] = ['one', 'two'].map((text, index) => ({
      kind: 'user',
      text,
      at: new Date(START + index * 1000).toISOString(),
      prompt: true,
    }));

    await it('its last messages can be sent, and stay marked when another one goes out before', async () => {
      const h = chat({ turns: old });
      h.session.bind(boundSession(h.record));
      await h.session.prompt('three');
      expect(h.heard()).toStrictEqual(['three']);
      expect(h.open()).toStrictEqual(['unanswered: one', 'unanswered: two']);
      await h.session.prompt(
        '',
        [],
        null,
        [],
        old.map((one) => one.at),
      );
      expect(h.heard()).toStrictEqual(['three', 'one\n\ntwo']);
      expect(h.open()).toStrictEqual([]);
    });

    await it('sent first, they are not marked', async () => {
      const h = chat({ turns: old });
      h.session.bind(boundSession(h.record));
      await h.session.prompt(
        '',
        [],
        null,
        [],
        old.map((one) => one.at),
      );
      expect(h.states()).toStrictEqual(['sent']);
    });
  });

  await describe('undelivered — pictures', async () => {
    await it('go with their own message, and the new line shows only its own', async () => {
      const h = chat();
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('look', [syntheticImage()]);
      h.state.gone = false;
      // Without the picture it is not the message, so it stays.
      await h.session.prompt('and this', [], null, [], [h.said('look')]);
      expect(h.heard()).toStrictEqual(['and this']);
      expect(h.open()).toStrictEqual(['missed: look']);
      await h.session.prompt('now', [syntheticImage()], null, [], [h.said('look')]);
      expect(h.open()).toStrictEqual([]);
      expect(h.turns.find((one) => one.text === 'now')?.images).toBeUndefined();
    });

    await it('for an agent that takes none: back to the entry, and the rest goes with the next', async () => {
      const h = chat({ capabilities: { promptCapabilities: { image: false } } });
      h.session.bind(boundSession(h.record));
      h.state.gone = true;
      await h.session.prompt('one');
      h.state.gone = false;
      await h.session.prompt('look', [syntheticImage()], null, [], [h.said('one')]);
      expect(h.back).toStrictEqual(['look']);
      expect(h.open()).toStrictEqual(['missed: one', 'returned: look']);
    });
  });

  await describe('undelivered — a chat without a session', async () => {
    await it('gives its first message back whole and leaves nothing on record', async () => {
      const h = chat();
      h.session.startConversation('/gone');
      h.state.gone = true;
      const picture = syntheticImage();
      await h.session.prompt('hello', [picture]);
      expect(h.notStarted).toStrictEqual([{ text: 'hello', images: [picture] }]);
      expect(h.turns.length).toBe(0);
      expect(h.session.snapshot.startsConversation).toBe(true);
    });
  });
};
