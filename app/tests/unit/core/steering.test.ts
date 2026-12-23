/** A message added to the running turn: the controller, against a real ACP peer (ADR 0037). */

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient, STEER_METHOD } from '@lotsman/acp';
import {
  AgentSession,
  OPENCODE_COMMAND,
  SENT_AGAIN_LINE,
  STEER_MAYBE_UNREAD_LINE,
  STEER_UNREAD_LINE,
  steerWaitLine,
  toTranscriptItems,
  type AgentSnapshot,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';
import { syntheticImage } from './prompt-images.test.ts';

const ID = 'ses_fixture_steer';

/** A session whose turn is running: the prompt is out and the fixture holds the turn open. */
async function running(options: FixtureAgentOptions = {}, onPermission?: () => Promise<string | null>) {
  const agent = new FixtureAgent({ steering: true, holdTurn: true, chunks: ['working'], ...options });
  const entries: TranscriptEntry[] = [];
  const snapshots: AgentSnapshot[] = [];
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    events: {
      onSnapshot: (s) => void snapshots.push(s),
      onEntries: (batch) => void entries.push(...batch),
      ...(onPermission ? { onPermission } : {}),
    },
    open: async (o) => {
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  session.bind({ id: ID, cwd: '/fixture' });
  const turn = session.prompt('first');
  for (let i = 0; i < 1000 && agent.prompts.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
  await new Promise((r) => setTimeout(r, 2));
  const call = (id: string, status: string, title?: string) =>
    agent.pushUpdate(ID, {
      sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update',
      toolCallId: id,
      status,
      ...(title ? { title, kind: 'execute' } : {}),
    });
  const say = (messageId: string | null, text = 'more') =>
    agent.pushUpdate(ID, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
      ...(messageId ? { messageId } : {}),
    });
  const texts = (kind: string) => entries.filter((e) => e.kind === kind).map((e) => e.text);
  return { agent, session, turn, entries, snapshots, call, say, texts };
}

export default async function run(): Promise<void> {
  await describe('steering — the controller', async () => {
    await it('a message joins the running turn: no cancel, no second prompt, marked in the record', async () => {
      const h = await running();
      expect(h.session.snapshot.canSteer).toBe(true);
      // The emitted one too: a paired device reads only what it was sent.
      expect(h.snapshots.at(-1)?.canSteer).toBe(true);
      expect(await h.session.steer('and this', [syntheticImage()], '[a note]')).toBe('injected');
      const blocks = h.agent.steers[0] ?? [];
      expect(blocks.find((b) => b.type === 'text')).toStrictEqual({
        type: 'text',
        text: '[a note]\n\nand this',
      });
      expect(blocks.some((b) => b.type === 'image')).toBe(true);
      expect(h.agent.calls('session/cancel').length).toBe(0);
      const entry = h.entries.filter((e) => e.kind === 'user').at(-1);
      expect(entry?.text).toBe('and this');
      expect(entry?.steered).toBe(true);
      expect(entry?.images?.length).toBe(1);
      expect(h.session.turnRunning).toBe(true);
      h.agent.releaseTurn();
      await h.turn;
      expect(h.agent.prompts.length).toBe(1);
      expect(h.session.snapshot.canSteer).toBe(false);
      const item = toTranscriptItems(h.entries).find((i) => i.kind === 'user' && i.text === 'and this');
      expect(item?.kind === 'user' && item.steered).toBe(true);
    });

    await it('the agent’s echo of it is not a second message', async () => {
      const h = await running({ steerEcho: true });
      await h.session.steer('and this', [], '[a note]');
      expect(h.texts('user').join('|')).toBe('first|and this');
      h.agent.releaseTurn();
      await h.turn;
    });

    await it('an agent without steering, and no running turn, need a prompt; nothing is sent', async () => {
      const h = await running({ steering: undefined as unknown as true });
      expect(h.session.snapshot.canSteer).toBe(false);
      expect(await h.session.steer('x')).toBe('promptRequired');
      h.agent.releaseTurn();
      await h.turn;
      const idle = await running();
      idle.agent.releaseTurn();
      await idle.turn;
      expect(await idle.session.steer('x')).toBe('promptRequired');
      expect(idle.agent.calls(STEER_METHOD).length).toBe(0);
      expect(idle.texts('user').join('|')).toBe('first');
    });

    await it('a slash command is never steered: the agent runs one only at the start of a turn', async () => {
      const h = await running();
      expect(await h.session.steer('/compact')).toBe('promptRequired');
      expect(h.agent.steers.length).toBe(0);
      h.agent.releaseTurn();
      await h.turn;
    });

    await it('a refusal and an error record nothing', async () => {
      for (const steering of ['failed', 'error', 'promptRequired']) {
        const h = await running({ steering });
        expect(await h.session.steer('x')).toBe(steering === 'promptRequired' ? 'promptRequired' : 'failed');
        expect(h.texts('user').join('|')).toBe('first');
        expect(h.session.snapshot.steerWait).toBe(null);
        h.agent.releaseTurn();
        await h.turn;
      }
    });
  });

  await describe('steering — while a tool runs', async () => {
    await it('says what the message waits for, until every tool that ran then has ended', async () => {
      const h = await running();
      h.call('a', 'pending', 'sleep 25');
      h.call('b', 'pending', 'sleep 30');
      await h.session.steer('and this', [], null, 'x');
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep 25', unread: ['x'] });
      h.call('a', 'completed');
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep 30', unread: ['x'] });
      // A tool that starts later is after the agent read the message.
      h.call('c', 'pending', 'ls');
      h.call('b', 'failed');
      expect(h.session.snapshot.steerWait).toBe(null);
      expect(h.snapshots.at(-1)?.steerWait).toBe(null);
      h.agent.releaseTurn();
      await h.turn;
      expect(h.texts('system').includes(STEER_UNREAD_LINE)).toBe(false);
    });

    await it('with no tool running nothing is said', async () => {
      const h = await running();
      h.call('a', 'pending', 'ls');
      h.call('a', 'completed');
      await h.session.steer('and this', [], null, 'x');
      expect(h.session.snapshot.steerWait).toBe(null);
      h.agent.releaseTurn();
      await h.turn;
    });

    await it('waits for a tool that the answer begun before it goes on to start', async () => {
      const h = await running();
      h.say('m1');
      await h.session.steer('and this', [], null, 'x');
      h.say('m1');
      expect(h.session.snapshot.steerWait).toBe(null);
      h.call('a', 'pending', 'sleep 25');
      expect(h.snapshots.at(-1)?.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep 25', unread: ['x'] });
      h.call('a', 'completed');
      expect(h.session.snapshot.steerWait).toBe(null);
      h.agent.releaseTurn();
      await h.turn;
    });

    await it('a new answer has read it, and an agent without message ids is not guessed about', async () => {
      const h = await running();
      h.say('m1');
      await h.session.steer('and this', [], null, 'x');
      h.say('m2');
      h.call('a', 'pending', 'ls');
      expect(h.session.snapshot.steerWait).toBe(null);
      h.call('a', 'completed');
      h.say(null);
      await h.session.steer('and that');
      h.call('b', 'pending', 'ls');
      expect(h.session.snapshot.steerWait).toBe(null);
      h.agent.releaseTurn();
      await h.turn;
      expect(h.texts('system').includes(STEER_UNREAD_LINE)).toBe(false);
    });

    await it('a Stop before it was read says so, and the message goes out again without a second bubble', async () => {
      const h = await running();
      h.call('a', 'pending', 'sleep 25');
      await h.session.steer('and this', [], null, 'x');
      h.session.stop();
      // Measured on Claude: the killed script is reported before the turn's end.
      h.call('a', 'failed');
      await h.turn;
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'lost', unread: ['x'] });
      expect(h.texts('system').at(-1)).toBe(STEER_UNREAD_LINE);
      const again = h.session.prompt('and this', [], null, ['x']);
      await new Promise((r) => setTimeout(r, 5));
      h.agent.releaseTurn();
      await again;
      expect(h.agent.prompts.length).toBe(2);
      expect(h.texts('user').join('|')).toBe('first|and this');
      expect(h.texts('system').at(-1)).toBe(SENT_AGAIN_LINE);
    });

    await it('“again” is only believed for a message this session left unread, and once', async () => {
      const h = await running();
      h.call('a', 'pending', 'sleep 25');
      await h.session.steer('and this', [], null, 'x');
      h.session.stop();
      await h.turn;
      const users = () => h.texts('user').join('|');
      for (const [text, record] of [
        ['never said', 'first|and this|never said'],
        ['and this', 'first|and this|never said'],
        ['and this', 'first|and this|never said|and this'],
      ] as const) {
        const turn = h.session.prompt(text, [], null, ['x']);
        await new Promise((r) => setTimeout(r, 5));
        h.agent.releaseTurn();
        await turn;
        expect(users()).toBe(record);
      }
    });

    await it('names the message, so a surface never takes another one’s for its own', async () => {
      const h = await running();
      h.say('m1');
      await h.session.steer('from the window', [], null, 'window');
      h.say('m2');
      h.call('a', 'pending', 'sleep 25');
      await h.session.steer('from the phone', [], null, 'phone');
      expect(h.session.snapshot.steerWait?.unread.join()).toBe('phone');
      // An id that is in use already is somebody else's.
      await h.session.steer('a double', [], null, 'phone');
      expect(h.session.snapshot.steerWait?.unread.length).toBe(2);
      expect(h.session.snapshot.steerWait?.unread[1] === 'phone').toBe(false);
      h.agent.releaseTurn();
      await h.turn;
    });

    await it('with a question open it waits for everything, also after the answer and that tool’s end', async () => {
      let answer: (id: string) => void = () => {};
      const h = await running(
        { permissionOptions: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }], permissionBurst: 1 },
        () => new Promise((resolve) => (answer = resolve)),
      );
      h.call('a', 'pending', 'rm x');
      h.agent.releaseTurn();
      for (let i = 0; i < 1000 && h.session.snapshot.state !== 'waiting-for-you'; i++)
        await new Promise((r) => setTimeout(r, 1));
      await h.session.steer('and this', [], null, 'x');
      const held = { for: 'turn', unread: ['x'] };
      expect(h.session.snapshot.steerWait).toStrictEqual(held);
      h.call('a', 'completed');
      h.say('m9');
      expect(h.session.snapshot.steerWait).toStrictEqual(held);
      h.session.stop();
      answer('yes');
      await h.turn;
      expect(h.texts('system').includes(STEER_MAYBE_UNREAD_LINE)).toBe(true);
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'lost', unread: ['x'] });
    });

    await it('a tool that starts before the agent has answered counts; without message ids as “may”', async () => {
      for (const id of ['m1', null]) {
        const h = await running({ holdSteer: true });
        h.say(id);
        const steered = h.session.steer('and this', [], null, 'x');
        h.call('a', 'pending', 'sleep 25');
        expect(h.session.snapshot.steerWait).toBe(null);
        h.agent.answerSteer('injected');
        await steered;
        expect(h.session.snapshot.steerWait).toStrictEqual({
          for: 'tool',
          tool: 'sleep 25',
          unread: ['x'],
          ...(id === null ? { maybe: true } : {}),
        });
        h.call('a', 'completed');
        expect(h.session.snapshot.steerWait).toBe(null);
        h.agent.releaseTurn();
        await h.turn;
      }
    });

    await it('a Stop before the agent has answered: the record says it was not read, and it can go again', async () => {
      const h = await running({ holdSteer: true });
      const steered = h.session.steer('and this', [], null, 'x');
      h.session.stop();
      await h.turn;
      h.agent.answerSteer('injected');
      expect(await steered).toBe('injected');
      expect(h.texts('system').at(-1)).toBe(STEER_UNREAD_LINE);
      expect(h.snapshots.at(-1)?.steerWait).toStrictEqual({ for: 'lost', unread: ['x'] });
      const again = h.session.prompt('and this', [], null, ['x']);
      expect(h.session.snapshot.steerWait).toBe(null);
      await new Promise((r) => setTimeout(r, 5));
      h.agent.releaseTurn();
      await again;
      expect(h.texts('user').join('|')).toBe('first|and this');
    });

    await it('an agent that dies before it read the message: said too, and it can go again', async () => {
      const h = await running();
      h.call('a', 'pending', 'sleep 25');
      await h.session.steer('and this', [], null, 'x');
      h.agent.vanish();
      await h.turn;
      expect(h.session.snapshot.state).toBe('gone');
      expect(h.texts('system').at(-1)).toBe(STEER_UNREAD_LINE);
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'lost', unread: ['x'] });
    });

    await it('two unread messages go again as one, and nothing else passes for them', async () => {
      const h = await running();
      h.call('a', 'pending', 'sleep 25');
      await h.session.steer('one', [], null, 'x');
      await h.session.steer('two', [], null, 'y');
      h.session.stop();
      await h.turn;
      const again = h.session.prompt('one\n\ntwo', [], null, ['x', 'y']);
      await new Promise((r) => setTimeout(r, 5));
      h.agent.releaseTurn();
      await again;
      expect(h.texts('user').join('|')).toBe('first|one|two');
      expect(h.texts('system').at(-1)).toBe(SENT_AGAIN_LINE);
    });

    await it('the line fits a phone: one line of the command, cut', () => {
      expect(steerWaitLine(null)).toBe(null);
      expect(steerWaitLine(undefined)).toBe(null);
      expect(steerWaitLine({ for: 'tool', tool: '', unread: [] })).toContain('running tool');
      const long = steerWaitLine({ for: 'tool', tool: `${'x'.repeat(200)}\nsecond`, unread: [] }) ?? '';
      expect(long.length < 110).toBe(true);
      expect(long.includes('second')).toBe(false);
      expect(steerWaitLine({ for: 'turn', unread: [] })).toContain('everything');
      expect(steerWaitLine({ for: 'tool', tool: 'ls', maybe: true, unread: [] })).toContain('may read');
    });
  });
}
