/**
 * Writing to a subagent (ADR 0051 step 3): over its chat's connection only, while it works, after its end and
 * after a restart. Its agent is the fixture with what opencode 2.6.1 was measured to do; synthetic only.
 */

import { describe, expect, it } from '@gjsify/unit';
import {
  CLAUDE_COMMAND,
  OPENCODE_COMMAND,
  RemoteBackend,
  asChatBackend,
  callHost,
  type ChatBackend,
  type Principal,
} from '@lotsman/core';
import { withMcp } from '@lotsman/session';

import {
  CHILD,
  NAME,
  OPTIONS,
  ROOT,
  TASK,
  host,
  openAsWindow,
  refusal,
  tick,
  until,
  viewer,
  words,
} from '../../support/subagent-host.ts';

type Host = Awaited<ReturnType<typeof host>>;

const TAKES = { children: [CHILD] };
const chunk = (text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text },
});
/** What it says under its own id, as while a prompt of the client is open in it. */
const own = async (h: Host, update: Record<string, unknown>): Promise<void> => {
  h.agent.pushUpdate(CHILD, update);
  await tick();
};
const wrapped = (h: Host, update: Record<string, unknown>) => h.tell({ type: 'update', update });
const ends = (h: Host): (string | undefined)[] =>
  h.turns().flatMap((entry) => (entry.task ? [(entry.task as { state?: string }).state] : []));
const said = (h: Host): string[] => words(h.turns()).filter((line) => !line.startsWith('system'));

/** A chat with a subagent that has ended, opened by a window in another process. */
const ended = async (h: Host) => {
  await h.start();
  await h.says('Three lines.');
  await h.end();
  return openAsWindow(h);
};

/** A host started anew on the store of one whose subagent had ended: nothing of it is live. */
const restarted = async (
  options: Parameters<typeof host>[3] = {},
  fixture: Parameters<typeof host>[0] = {},
) => {
  const first = await host(TAKES);
  await first.start();
  await first.says('Three lines.');
  await first.end();
  await first.close(true);
  return host({ ...TAKES, ...fixture }, first.dir, 'closed', options);
};

const asPhone = async (h: Host, rights: Extract<Principal, { kind: 'device' }>['rights']) => {
  const { caller, seen } = await h.join({ kind: 'device', id: 'phone', rights });
  const backend: ChatBackend = asChatBackend(
    new RemoteBackend(caller, { command: OPENCODE_COMMAND, events: seen.events }, { resume: CHILD }),
  );
  await until(() => backend.snapshot.subagent !== undefined);
  return { caller, seen, backend };
};

export default async function run(): Promise<void> {
  await describe('writing to a subagent — while it works', async () => {
    await it('joins the work, and what comes on both channels stands there once', async () => {
      const h = await host(TAKES);
      await h.start();
      await h.says('One, ');
      const { caller, backend } = await openAsWindow(h);
      expect(backend.snapshot.canSteer).toBe(true);
      expect(await backend.steer('Also the blue ones.')).toBe('injected');
      expect(await until(() => h.agent.childPrompts.length === 1)).toBe(true);
      expect([h.agent.resumed, h.agent.childPrompts[0]!.text]).toStrictEqual([
        [CHILD],
        'Also the blue ones.',
      ]);
      // The agent takes one at a time, so the next one waits here.
      expect(await until(() => backend.snapshot.canSteer === false)).toBe(true);
      // Its echo, its earlier work on one channel, its answer on both, and a call with two forms of its id.
      const echo = {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'Also the blue ones.' },
      };
      await wrapped(h, echo);
      await own(h, echo);
      await wrapped(h, chunk('two. '));
      const call = (toolCallId: string) => ({
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'read blue.txt',
        kind: 'read',
        status: 'completed',
      });
      await wrapped(h, call(`${CHILD}:call_1`));
      await own(h, call('call_1'));
      await own(h, chunk('Four '));
      await wrapped(h, chunk('Four '));
      await wrapped(h, chunk('blue.'));
      await own(h, chunk('blue.'));
      // Its end is the answer to the message, not the status just before.
      await h.end();
      expect(backend.turnRunning).toBe(true);
      h.agent.childPrompts[0]!.answer();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(said(h)).toStrictEqual([
        `user: ${TASK}`,
        'agent: One, ',
        'user: Also the blue ones.',
        'agent: two. ',
        'tool: read blue.txt — completed',
        'agent: Four ',
        'agent: blue.',
      ]);
      expect(h.turns().find((entry) => entry.text === 'Also the blue ones.')?.steered).toBe(true);
      expect(ends(h)).toStrictEqual(['completed']);
      expect(h.service.status(ROOT)).toBe('idle');
      caller.link.close();
      await h.close();
    });

    await it('a message the agent refuses is on record with the reason, and the work goes on', async () => {
      const h = await host(TAKES);
      await h.start();
      const { caller, backend } = await openAsWindow(h);
      // Somebody else's prompt is open in it.
      h.agent.childPrompts.push({
        session: CHILD,
        text: '',
        open: true,
        answer: () => undefined,
      });
      await backend.steer('Hello?');
      expect(await until(() => backend.snapshot.canSteer === true)).toBe(true);
      expect(backend.turnRunning).toBe(true);
      expect(h.turns().at(-1)?.text).toContain('Session already has an active ACP prompt');
      expect(ends(h)).toStrictEqual([]);
      caller.link.close();
      await h.close();
    });
  });

  await describe('writing to a subagent — after its end', async () => {
    await it('starts it again, with its row in the chat and its own end; the next needs no resume', async () => {
      const h = await host(TAKES);
      const { caller, seen, backend } = await ended(h);
      for (const [i, text] of ['And the blue ones?', 'And the red ones?'].entries()) {
        void backend.prompt(text);
        expect(await until(() => h.agent.childPrompts.length === i + 1)).toBe(true);
        expect(await until(() => backend.turnRunning)).toBe(true);
        expect(h.service.status(CHILD)).toBe('running');
        expect(h.chat.view.tasksRunning).toBe(true);
        await own(h, chunk(`Four ${i}.`));
        h.agent.childPrompts[i]!.answer();
        expect(await until(() => !backend.turnRunning)).toBe(true);
      }
      expect(said(h).slice(2)).toStrictEqual([
        'user: And the blue ones?',
        'agent: Four 0.',
        'user: And the red ones?',
        'agent: Four 1.',
      ]);
      expect(ends(h)).toStrictEqual(['completed', 'completed', 'completed']);
      expect(h.agent.resumed).toStrictEqual([CHILD]);
      expect(await until(() => words(seen.entries).includes('agent: Four 1.'))).toBe(true);
      expect(h.chat.view.tasksRunning).toBe(false);
      caller.link.close();
      await h.close();
    });

    await it('Stop ends it, and a message after that finds it again', async () => {
      const h = await host(TAKES);
      const { caller, backend } = await ended(h);
      void backend.prompt('Count again.');
      await until(() => h.agent.childPrompts.length === 1 && backend.snapshot.subagent?.canStop === true);
      backend.stop();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(h.agent.closedSessions).toStrictEqual([CHILD]);
      expect(ends(h)).toStrictEqual(['completed', 'stopped']);
      void backend.prompt('Go on.');
      expect(await until(() => h.agent.childPrompts.length === 2)).toBe(true);
      expect(h.agent.resumed).toStrictEqual([CHILD, CHILD]);
      h.agent.childPrompts[1]!.answer();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      caller.link.close();
      await h.close();
    });

    await it('its question is asked under its own id, and Auto answers it no more than before', async () => {
      const h = await host(TAKES);
      const { caller, seen, backend } = await ended(h);
      void backend.prompt('Write it down.');
      await until(() => h.agent.childPrompts.length === 1);
      await own(h, {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_7',
        title: 'write note.txt',
        kind: 'edit',
        status: 'pending',
      });
      const outcome = h.agent.requestPermission({
        sessionId: CHILD,
        toolCall: { toolCallId: 'call_7', title: 'write note.txt', kind: 'edit', status: 'pending' },
        options: OPTIONS as never,
      });
      expect(await until(() => seen.asked.length === 1 && h.parent.asked.length === 1)).toBe(true);
      expect([h.service.status(CHILD), h.service.status(ROOT)]).toStrictEqual(['waiting', 'waiting']);
      seen.answer('once');
      expect(await outcome).toStrictEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      h.agent.childPrompts[0]!.answer();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      caller.link.close();
      await h.close();
    });

    await it('an agent that dies ends it, says so, and leaves nothing running', async () => {
      const h = await host(TAKES);
      const { caller, backend } = await ended(h);
      void backend.prompt('Count again.');
      await until(() => h.agent.childPrompts.length === 1);
      h.agent.vanish();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(ends(h)).toStrictEqual(['completed', 'stopped']);
      expect(await until(() => !h.chat.view.tasksRunning)).toBe(true);
      caller.link.close();
      await h.close();
    });
  });

  await describe('writing to a subagent — after a restart', async () => {
    await it('opens its chat, and only then the subagent; one agent runs', async () => {
      const h = await restarted();
      const { caller, seen, backend } = await openAsWindow(h);
      expect(h.agents.length).toBe(0);
      expect(backend.snapshot.subagent).toStrictEqual({ canStop: false, canWrite: true });
      void backend.prompt('And the blue ones?');
      expect(await until(() => h.agents[0]?.childPrompts.length === 1)).toBe(true);
      expect([h.agents.length, h.agent.loaded, h.agent.resumed]).toStrictEqual([1, [ROOT], [CHILD]]);
      expect(h.service.find(ROOT)?.controller.tasksRunning).toBe(true);
      await own(h, chunk('Four blue.'));
      h.agent.childPrompts[0]!.answer();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect(await until(() => words(seen.entries).includes('agent: Four blue.'))).toBe(true);
      expect(said(h).slice(2)).toStrictEqual(['user: And the blue ones?', 'agent: Four blue.']);
      expect(ends(h)).toStrictEqual(['completed', 'completed']);
      caller.link.close();
      await h.close();
    });

    await it('it is opened with its chat’s servers and its chat’s rule about the agent’s own ones', async () => {
      // Claude's id, since only its rule goes with the call; the others get theirs when they start.
      const mail = { name: 'mail', command: 'synthetic-mail', args: [], env: [] };
      const notes = { name: 'notes', command: 'synthetic-notes', args: [], env: [] };
      const h = await restarted({
        command: CLAUDE_COMMAND,
        mcpServers: [mail, notes],
        ownMcpServers: () => [],
      });
      h.store.update(ROOT, (record) => withMcp(record, ['notes']));
      const { caller, backend } = await openAsWindow(h);
      void backend.prompt('Hello?');
      expect(await until(() => h.agents[0]?.childPrompts.length === 1)).toBe(true);
      const opened = (method: string) => {
        const { _meta, mcpServers } = h.agent.calls(method)[0]!.params as Record<string, unknown>;
        return { _meta, mcpServers };
      };
      expect(opened('session/resume')).toStrictEqual(opened('session/load'));
      expect(opened('session/resume')).toStrictEqual({
        _meta: {
          claudeCode: { options: { strictMcpConfig: true, settings: { disableClaudeAiConnectors: true } } },
        },
        mcpServers: [notes],
      });
      h.agent.childPrompts[0]!.answer();
      expect(await until(() => !backend.turnRunning)).toBe(true);
      caller.link.close();
      await h.close();
    });

    await it('one taken back before it goes out never reaches the agent', async () => {
      const h = await restarted();
      const { caller, backend } = await openAsWindow(h);
      const child = h.service.find(CHILD)!.controller;
      void child.prompt('Never mind.');
      child.stop();
      expect(await until(() => !child.turnRunning)).toBe(true);
      expect(h.agent.childPrompts).toStrictEqual([]);
      expect(ends(h)).toStrictEqual(['completed', 'stopped']);
      // The window hears of it over the link, after the host.
      expect(await until(() => !backend.turnRunning)).toBe(true);
      caller.link.close();
      await h.close();
    });

    await it('the chat’s own message at the same time shares the agent', async () => {
      const h = await restarted();
      const { caller } = await openAsWindow(h);
      void h.service.find(CHILD)!.controller.prompt('And the blue ones?');
      const chat = h.service.find(ROOT)!.controller;
      await chat.prompt('And you?');
      expect(await until(() => h.agents[0]?.childPrompts.length === 1)).toBe(true);
      expect([h.agents.length, h.agent.loaded]).toStrictEqual([1, [ROOT]]);
      h.agent.childPrompts[0]!.answer();
      caller.link.close();
      await h.close();
    });

    await it('a chat that cannot be opened says so to whoever wrote, and nothing is recorded', async () => {
      const h = await restarted();
      const { caller, seen, backend } = await openAsWindow(h);
      const before = h.turns().length;
      h.store.remove(ROOT);
      void backend.prompt('Hello?');
      expect(await until(() => seen.entries.length === 2)).toBe(true);
      expect(seen.entries[1]?.text).toContain(`session ${ROOT} is not open`);
      // The end of the turn is a message of its own, after the entries.
      expect(await until(() => !backend.turnRunning)).toBe(true);
      expect([h.agents.length, before > 0]).toStrictEqual([0, true]);
      caller.link.close();
      await h.close();
    });
  });

  await describe('writing to a subagent — who may not', async () => {
    await it('nobody, where the agent takes none: no `session/resume`, a supervised chat, Claude', async () => {
      const none = await host({ ...TAKES, capabilities: { sessionCapabilities: { close: {} } } });
      const watched = await host(TAKES, undefined, 'supervised');
      for (const h of [none, watched]) {
        await h.start();
        const page = h.service.find(CHILD);
        if (page) {
          expect(page.controller.snapshot.subagent?.canWrite).toBe(false);
          expect(page.controller.snapshot.canSteer).toBe(false);
          expect((await refusal(page.controller.prompt('Hello?'))).length > 0).toBe(true);
          expect(h.store.get(CHILD)?.reattach).not.toBe('resume');
        }
        expect(h.agent.childPrompts).toStrictEqual([]);
        await h.close();
      }
      const claude = await host(TAKES);
      claude.agent.pushUpdate(ROOT, {
        sessionUpdate: 'subagent_spawned',
        subagentSessionId: 'a0',
        name: NAME,
        capabilities: {},
      });
      await tick();
      expect(claude.service.find('a0')?.controller.snapshot.subagent?.canWrite).toBe(false);
      await claude.close();
    });

    await it('nobody, where the host’s rule refuses the subagent’s model, or it names none', async () => {
      const model = (currentValue: string) => ({
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select' as const,
            currentValue,
            options: [
              { value: 'local/one', name: 'One' },
              { value: 'cloud/two', name: 'Two' },
            ],
          },
        ],
      });
      const modelPolicy = (id: string) => (id.startsWith('local/') ? ('allow' as const) : ('deny' as const));
      const cases: [Parameters<typeof host>[0], number][] = [
        [model('local/one'), 1],
        [model('cloud/two'), 0],
        [{ configOptions: [] }, 0],
      ];
      for (const [fixture, sent] of cases) {
        const h = await restarted({ modelPolicy } as never, fixture);
        const { caller, backend } = await openAsWindow(h);
        void backend.prompt('Hello?');
        expect(await until(() => h.agents[0]?.resumed.length === 1)).toBe(true);
        await until(() => (sent === 1 ? h.agent.childPrompts.length === 1 : ends(h).length === 2));
        expect(h.agent.childPrompts.length).toBe(sent);
        expect(h.turns().some((entry) => entry.text.startsWith('The message did not go through'))).toBe(
          sent === 0,
        );
        h.agent.childPrompts[0]?.answer();
        expect(await until(() => !backend.turnRunning)).toBe(true);
        caller.link.close();
        await h.close();
      }
    });

    await it('no agent: it writes to the session the subagent belongs to', async () => {
      const h = await host(TAKES);
      await h.start();
      await h.end();
      const page = h.service.join(CHILD)!;
      page.attach(viewer().events);
      for (const kind of ['agent', 'session'] as const) {
        const principal = {
          kind,
          id: ROOT,
          device: 'other',
          session: ROOT,
          rights: ['view', 'start'],
        } as unknown as Principal;
        const call = await callHost(h.service, principal, 'prompt', { id: CHILD, text: 'Hello?' });
        expect(call.ok).toBe(false);
      }
      expect(h.agent.childPrompts).toStrictEqual([]);
      expect(page.controller.turnRunning).toBe(false);
      const person = await callHost(h.service, { kind: 'person' }, 'prompt', { id: CHILD, text: 'Hello?' });
      expect(person.ok).toBe(true);
      expect(await until(() => h.agent.childPrompts.length === 1)).toBe(true);
      await h.close();
    });

    await it('a phone only with the right to start: reading starts no agent', async () => {
      const h = await restarted();
      const reader = await asPhone(h, ['view', 'reply']);
      void reader.backend.prompt('Hello?').catch(() => undefined);
      await tick();
      await tick();
      expect(h.agents.length).toBe(0);
      expect(h.turns().some((entry) => entry.text === 'Hello?')).toBe(false);
      reader.caller.link.close();
      const writer = await asPhone(h, ['view', 'reply', 'start']);
      void writer.backend.prompt('Hello?').catch(() => undefined);
      expect(await until(() => h.agents[0]?.childPrompts.length === 1)).toBe(true);
      h.agent.childPrompts[0]!.answer();
      expect(await until(() => ends(h).length === 2)).toBe(true);
      writer.caller.link.close();
      await h.close();
    });
  });
}
