import { describe, expect, it } from '@gjsify/unit';

import { AcpClient, UnsupportedCapabilityError } from '@lotsman/acp/client';
import { REWIND_METHODS, SessionCursors, narrowCursorUpdate } from '@lotsman/acp/cursors';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const SESSION = 'ses_fixture_rewind';

/** Shaped as claude-agent-acp 0.119.2 sends it, with synthetic ids. */
const cursor = (id: string, over: Record<string, unknown> = {}) => ({
  sessionId: SESSION,
  update: {
    sessionUpdate: 'cursor_update',
    cursorId: `before:${id}`,
    capabilities: { fork: {}, rewind: {} },
    anchor: { type: 'agent_message', messageId: 'msg', position: 'after' },
    ...over,
  },
});
const replayed = (id: string, over: Record<string, unknown> = {}) =>
  cursor(id, { anchor: { type: 'user_message', messageId: id, position: 'before' }, ...over });
const said = (messageId: string, text: string) => ({
  sessionId: SESSION,
  update: { sessionUpdate: 'user_message_chunk', messageId, content: { type: 'text', text } },
});

async function connected(options: FixtureAgentOptions): Promise<{ agent: FixtureAgent; client: AcpClient }> {
  const agent = new FixtureAgent(options);
  const client = new AcpClient({ transport: agent.transport, airExtensions: true });
  await client.initialize();
  await client.loadSession({ sessionId: SESSION, cwd: '/fixture', mcpServers: [] });
  return { agent, client };
}

async function failure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  return null;
}

export default async () => {
  await describe('session cursors — narrowing', async () => {
    await it('reads a live cursor, a replayed one, and one that cannot be rewound to', async () => {
      expect(narrowCursorUpdate(cursor('m2'))).toStrictEqual({
        sessionId: SESSION,
        cursorId: 'before:m2',
        rewindable: true,
        messageId: null,
      });
      expect(narrowCursorUpdate(replayed('m2'))?.messageId).toBe('m2');
      expect(narrowCursorUpdate(replayed('m2', { capabilities: { fork: {} } }))?.rewindable).toBe(false);
      expect(narrowCursorUpdate(replayed('m2', { capabilities: null }))?.rewindable).toBe(false);
    });

    await it('is null for anything else, never an error', async () => {
      for (const params of [
        null,
        7,
        {},
        { sessionId: SESSION },
        said('m1', 'x'),
        cursor('x', { cursorId: 4 }),
      ])
        expect(narrowCursorUpdate(params)).toBe(null);
    });
  });

  await describe('session cursors — which message each belongs to', async () => {
    await it('gives a live cursor to the prompt sent last, and none to the first', async () => {
      const cursors = new SessionCursors();
      cursors.sent(SESSION, 'one');
      // The end cursor of the first turn, for a fork: no message and no rewind.
      cursors.take(cursor('end', { cursorId: 'after:e1', capabilities: { fork: {} } }));
      cursors.sent(SESSION, 'two');
      cursors.take(cursor('m2'));
      expect(cursors.messages(SESSION)).toStrictEqual([
        { text: 'one', cursorId: null, rewindable: false },
        { text: 'two', cursorId: 'before:m2', rewindable: true },
      ]);
    });

    await it('joins the chunks of a replayed message and takes its cursor before or after them', async () => {
      const cursors = new SessionCursors();
      cursors.take(replayed('m2'));
      cursors.take(said('m2', 'go '));
      cursors.take(said('m2', 'on'));
      cursors.take(said('m3', 'more'));
      cursors.take(replayed('m3', { capabilities: { fork: {} } }));
      expect(cursors.messages(SESSION).map((message) => message.text)).toStrictEqual(['go on', 'more']);
      expect(cursors.canRewind(SESSION, 'before:m2')).toBe(true);
      expect(cursors.canRewind(SESSION, 'before:m3')).toBe(false);
      expect(cursors.canRewind('another', 'before:m2')).toBe(false);
    });

    await it('drops the message and every later one when the agent says it rewound', async () => {
      const cursors = new SessionCursors();
      for (const id of ['m1', 'm2', 'm3']) {
        cursors.take(said(id, id));
        cursors.take(replayed(id));
      }
      cursors.take({
        sessionId: SESSION,
        update: { sessionUpdate: 'session_rewound', cursorId: 'before:m2' },
      });
      expect(cursors.messages(SESSION).map((message) => message.text)).toStrictEqual(['m1']);
    });

    await it('takes back a cursor the agent withdraws', async () => {
      const cursors = new SessionCursors();
      cursors.take(said('m2', 'x'));
      cursors.take(replayed('m2'));
      cursors.take(cursor('m2', { capabilities: null, anchor: undefined }));
      expect(cursors.canRewind(SESSION, 'before:m2')).toBe(false);
    });
  });

  await describe('AcpClient.rewind', async () => {
    await it('declares cursors and rewind for the chat only', async () => {
      const declared = async (airExtensions: boolean): Promise<unknown> => {
        const agent = new FixtureAgent();
        await new AcpClient({ transport: agent.transport, airExtensions }).initialize();
        const sent = agent.calls('initialize')[0]!.params as { clientCapabilities: { session: unknown } };
        return sent.clientCapabilities.session;
      };
      expect(await declared(true)).toStrictEqual({
        configOptions: { boolean: {} },
        notices: {},
        cursors: {},
        rewind: {},
      });
      expect(await declared(false)).toStrictEqual({ configOptions: { boolean: {} } });
    });

    await it('uses session/rewind when the agent has it', async () => {
      const { agent, client } = await connected({ rewind: 'both', history: ['one', 'two', 'three'] });
      expect(await client.rewind(SESSION, 'before:m2')).toStrictEqual({ rewound: true });
      expect(agent.remembered).toStrictEqual(['one']);
      expect(agent.calls(REWIND_METHODS.standard)[0]?.params).toStrictEqual({
        sessionId: SESSION,
        cursorId: 'before:m2',
      });
      expect(agent.calls(REWIND_METHODS.air).length).toBe(0);
      expect(client.userMessages(SESSION).map((message) => message.text)).toStrictEqual(['one']);
    });

    await it('falls back to the AIR method when session/rewind is not found', async () => {
      const { agent, client } = await connected({ rewind: 'air', history: ['one', 'two', 'three'] });
      expect(await client.rewind(SESSION, 'before:m3')).toStrictEqual({ rewound: true });
      expect(agent.remembered).toStrictEqual(['one', 'two']);
      // AIR's method sends no `session_rewound`; the client's own list is cut all the same.
      expect(client.userMessages(SESSION).length).toBe(2);
    });

    await it('hands a refusal back with its reason, and keeps the cursors', async () => {
      const { agent, client } = await connected({
        rewind: 'air',
        history: ['one', 'two'],
        backgroundWork: true,
      });
      expect(await client.rewind(SESSION, 'before:m2')).toStrictEqual({
        rewound: false,
        reason: 'backgroundWork',
      });
      expect(agent.remembered.length).toBe(2);
      expect(client.userMessages(SESSION)[1]?.rewindable).toBe(true);
    });

    await it('sends nothing for a position the agent did not offer: trap 2', async () => {
      const compacted = await connected({ rewind: 'both', history: ['one', 'two', 'three'], compacted: 2 });
      const without = await connected({});
      for (const { agent, client } of [compacted, without]) {
        const error = await failure(client.rewind(SESSION, 'before:m2'));
        expect(error instanceof UnsupportedCapabilityError).toBe(true);
        expect(agent.calls(REWIND_METHODS.standard).length + agent.calls(REWIND_METHODS.air).length).toBe(0);
      }
    });
  });
};
