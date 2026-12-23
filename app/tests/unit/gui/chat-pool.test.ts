/**
 * The parallel-conversation rules (ADR 0015): which hidden chat retires, which chat a New chat reuses,
 * what a sidebar row shows, and which turn the interrupted-turn marker names.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  ChatPool,
  endable,
  retires,
  rowActivity,
  type ChatFacts,
} from '../../../src/frontends/gui/chat-pool.ts';

interface FakeChat {
  name: string;
  facts: ChatFacts;
  turn: string | null;
}

const idle: ChatFacts = {
  sessionId: null,
  running: false,
  waiting: false,
  queued: 0,
  draft: false,
  started: false,
  unseenFailure: false,
  tasks: false,
};

function chat(name: string, facts: Partial<ChatFacts> = {}, turn: string | null = null): FakeChat {
  return { name, facts: { ...idle, ...facts }, turn };
}

function pool(...chats: FakeChat[]): ChatPool<FakeChat> {
  const result = new ChatPool<FakeChat>((c) => c.facts);
  for (const c of chats) result.add(c);
  return result;
}

export default async () => {
  await describe('rowActivity', async () => {
    await it('is null for an idle conversation', async () => {
      expect(rowActivity(idle)).toBe(null);
    });
    await it('marks a running turn', async () => {
      expect(rowActivity({ ...idle, running: true })).toBe('running');
    });
    await it('marks a failed last turn, below running and waiting', async () => {
      expect(rowActivity({ ...idle, failed: true })).toBe('failed');
      expect(rowActivity({ ...idle, failed: true, running: true })).toBe('running');
      expect(rowActivity({ ...idle, failed: true, waiting: true })).toBe('waiting');
    });
    await it('prefers waiting over running', async () => {
      expect(rowActivity({ ...idle, running: true, waiting: true })).toBe('waiting');
    });
  });

  await describe('background work that keeps an agent alive', async () => {
    const watching = { ...idle, sessionId: 'a', tasks: true };
    await it('has a mark of its own, the weakest one', async () => {
      expect(rowActivity(watching)).toBe('background');
      expect(rowActivity({ ...watching, failed: true })).toBe('failed');
      expect(rowActivity({ ...watching, running: true })).toBe('running');
      expect(rowActivity({ ...watching, waiting: true })).toBe('waiting');
    });
    await it('does not retire, so it can be ended, but never in the middle of something', async () => {
      expect(retires(watching, false)).toBe(false);
      expect(endable(watching)).toBe(true);
      expect(endable({ ...watching, failed: true })).toBe(true);
      expect(endable({ ...watching, running: true })).toBe(false);
      expect(endable({ ...watching, waiting: true })).toBe(false);
      expect(endable({ ...watching, queued: 1 })).toBe(false);
      expect(endable({ ...watching, tasks: false })).toBe(false);
      const chats = pool(chat('one', watching), chat('two', { sessionId: 'b' }));
      expect([...chats.endable()]).toStrictEqual(['a']);
    });
  });

  await describe('retires', async () => {
    await it('never retires the visible chat', async () => {
      expect(retires({ ...idle, sessionId: 'a' }, true)).toBe(false);
    });
    await it('retires a hidden idle conversation, even with a draft', async () => {
      expect(retires({ ...idle, sessionId: 'a' }, false)).toBe(true);
      expect(retires({ ...idle, sessionId: 'a', draft: true }, false)).toBe(true);
    });
    await it('keeps a hidden chat that runs, waits or has a queue', async () => {
      expect(retires({ ...idle, sessionId: 'a', running: true }, false)).toBe(false);
      expect(retires({ ...idle, sessionId: 'a', waiting: true }, false)).toBe(false);
      expect(retires({ ...idle, sessionId: 'a', queued: 1 }, false)).toBe(false);
    });
    await it('keeps a hidden chat whose background subagent or job still runs (ADR 0016)', async () => {
      // The turn answered, the subagent works on and may still ask: retiring would end its agent.
      expect(retires({ ...idle, sessionId: 'a', tasks: true }, false)).toBe(false);
      expect(pool(chat('a', { sessionId: 'A', tasks: true })).retirable()).toStrictEqual([]);
    });
    await it('keeps a new chat with a draft, retires one without', async () => {
      expect(retires({ ...idle, started: true, draft: true }, false)).toBe(false);
      expect(retires({ ...idle, started: true }, false)).toBe(true);
    });
    await it('keeps a hidden chat whose failure has not been seen', async () => {
      expect(retires({ ...idle, sessionId: 'a', unseenFailure: true }, false)).toBe(false);
    });
    await it('keeps a chat that was never opened', async () => {
      expect(retires(idle, false)).toBe(false);
    });
    await it('keeps a hidden chat an agent started while its session is still on the way (ADR 0023)', async () => {
      // Connecting: no session, no turn, no draft yet. Retiring it answered the starting agent "did not
      // start" while the agent ran on in `listen` as a session without its parent.
      expect(retires({ ...idle, started: true, startPending: true }, false)).toBe(false);
      expect(pool(chat('child', { started: true, startPending: true })).retirable()).toStrictEqual([]);
    });
  });

  await describe('ChatPool', async () => {
    await it('finds a chat by session and lists the hidden idle ones to retire', async () => {
      const a = chat('a', { sessionId: 'A' });
      const b = chat('b', { sessionId: 'B', running: true });
      const c = chat('c', { sessionId: 'C' });
      const p = pool(a, b, c);
      p.show(c);
      expect(p.find('B')).toBe(b);
      expect(p.find('Z')).toBe(undefined);
      expect(
        p
          .retirable()
          .map((x) => x.name)
          .join(),
      ).toBe('a');
    });

    await it('forgets the visible chat when it is removed', async () => {
      const a = chat('a', { sessionId: 'A' });
      const p = pool();
      p.show(a);
      p.hide();
      expect(p.visible).toBe(null);
      p.show(a);
      p.remove(a);
      expect(p.visible).toBe(null);
      expect(p.all.length).toBe(0);
    });

    await it('reuses a free new chat for New chat, the visible one first', async () => {
      const running = chat('running', { started: true, running: true });
      const waitingNew = chat('waiting', { started: true, draft: true });
      const shown = chat('shown', { started: true });
      const p = pool(running, waitingNew);
      expect(p.forNewChat()).toBe(waitingNew);
      p.show(shown);
      expect(p.forNewChat()).toBe(shown);
    });

    await it('does not reuse a chat an agent is starting, for New chat or for opening', async () => {
      const child = chat('child', { started: true, startPending: true });
      const p = pool(child);
      expect(p.forNewChat()).toBe(undefined);
      p.show(child);
      expect(p.forNewChat()).toBe(undefined);
      expect(pool(chat('fresh', { startPending: true })).blank()).toBe(undefined);
    });

    await it('does not reuse a conversation or a running new chat for New chat', async () => {
      const p = pool(chat('a', { sessionId: 'A' }), chat('b', { started: true, running: true }));
      expect(p.forNewChat()).toBe(undefined);
    });

    await it('reuses only a never-opened chat for opening a conversation', async () => {
      const started = chat('started', { started: true });
      const blank = chat('blank');
      const p = pool(started);
      expect(p.blank()).toBe(undefined);
      p.add(blank);
      expect(p.blank()).toBe(blank);
    });

    await it("never reuses the main session's reserved chat", async () => {
      const main = chat('main', { reserved: true });
      const p = pool(main);
      p.show(main);
      expect(p.blank()).toBe(undefined);
      expect(p.forNewChat()).toBe(undefined);
    });

    await it('marks running and waiting conversations, not new chats', async () => {
      const p = pool(
        chat('a', { sessionId: 'A', running: true }),
        chat('b', { sessionId: 'B', waiting: true }),
        chat('c', { sessionId: 'C' }),
        chat('d', { running: true, started: true }),
      );
      const marks = p.activity();
      expect(marks.get('A')).toBe('running');
      expect(marks.get('B')).toBe('waiting');
      expect(marks.has('C')).toBe(false);
      expect(marks.size).toBe(2);
    });

    await it('finds a hidden chat that waits, never the visible one', async () => {
      const shown = chat('shown', { sessionId: 'A', waiting: true });
      const hidden = chat('hidden', { sessionId: 'B', waiting: true });
      const p = pool(shown);
      p.show(shown);
      expect(p.waitingHidden()).toBe(undefined);
      p.add(hidden);
      expect(p.waitingHidden()).toBe(hidden);
    });

    await it('gives self-control the one running chat, else the visible one', async () => {
      const a = chat('a', { sessionId: 'A', running: true });
      const b = chat('b', { sessionId: 'B' });
      const p = pool(a, b);
      expect(p.selfControlChat()).toBe(a);
      p.show(b);
      expect(p.selfControlChat()).toBe(a);
      b.facts = { ...b.facts, running: true };
      expect(p.selfControlChat()).toBe(b);
      a.facts = { ...a.facts, running: false };
      b.facts = { ...b.facts, running: false };
      expect(p.selfControlChat()).toBe(b);
    });

    await it('names the visible turn first, else any running turn', async () => {
      const a = chat('a', { sessionId: 'A', running: true }, 'A');
      const b = chat('b', { sessionId: 'B', running: true }, 'B');
      const c = chat('c', { sessionId: 'C' });
      const p = pool(a, b, c);
      p.show(b);
      expect(p.turnSessionId((x) => x.turn)).toBe('B');
      p.show(c);
      expect(p.turnSessionId((x) => x.turn)).toBe('A');
      a.turn = null;
      b.turn = null;
      expect(p.turnSessionId((x) => x.turn)).toBe(null);
    });
  });
};
