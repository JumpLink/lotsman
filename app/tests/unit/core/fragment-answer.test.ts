/**
 * Answering a fragment (ADR 0065 point 4): a message of the person's with a note on its line, sent once, also from
 * two windows, a phone and a subagent's page. Synthetic only.
 */

import { describe, expect, it } from '@gjsify/unit';
import type { FragmentAnswer, TranscriptEntry } from '@lotsman/session';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  answerText,
  asChatBackend,
  checkedAnswer,
  checkFragment,
  deliveryEntry,
  fragmentText,
  OPENCODE_COMMAND,
  parseOrigin,
  parseWireTranscript,
  RemoteBackend,
  sendQueue,
  toWireEntry,
  transcriptEntryOf,
  TranscriptProjection,
  type Fragment,
  type Principal,
  type TurnState,
} from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';
import { CHILD, ROOT, host, openAsWindow, until } from '../../support/subagent-host.ts';

const AT = '2026-12-30T10:00:00.000Z';
const CHEAPER = 'Look for a cheaper room';
const PLAN = 'Plan it like this';

const read = (title: string, items = [CHEAPER, PLAN]): Fragment => {
  const check = checkFragment({ title, summary: 'About 410 €.', blocks: [{ kind: 'buttons', items }] });
  if (!check.ok) throw new Error(check.problems.join('\n'));
  return check.fragment;
};
const TRIP = read('Three nights');
const shown = (id = 'c1', fragment = TRIP): TranscriptEntry => ({
  kind: 'agent',
  text: fragmentText(fragment),
  at: AT,
  fragment: { id, data: fragment },
});
const answer = (value = PLAN, id = 'c1'): FragmentAnswer => ({ fragment: id, values: [value] });
const line = (value = PLAN, id = 'c1', at = '2026-12-30T10:01:00.000Z'): TranscriptEntry => ({
  kind: 'user',
  text: answerText(TRIP, [value]),
  at,
  prompt: true,
  answers: answer(value, id),
});
const codeOf = async (work: () => unknown): Promise<unknown> => {
  try {
    await work();
    return 'taken';
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
};

function queue() {
  const sent: { text: string; answers: FragmentAnswer | null; again: number }[] = [];
  const made = sendQueue({
    send: (text, _queued, _images, _dictated, again, _person, answers) =>
      void sent.push({ text, answers, again: again.length }),
  });
  const say = (value: string, state: TurnState) =>
    made.submit(answerText(TRIP, [value]), state, [], false, 'person', answer(value));
  return { made, sent, say, rows: () => made.items.map((item) => [item.text, item.answers?.values[0]]) };
}

export default async () => {
  await describe('an answer to a fragment', async () => {
    await it('says all of it in the message, which is no command and no line about its sender', () => {
      expect(answerText(TRIP, [PLAN])).toBe('"Three nights": Plan it like this');
      for (const title of ['/clear', '[From session "x" on this device]']) {
        const text = answerText(read(title), [PLAN]);
        expect(text.startsWith('/')).toBe(false);
        expect(parseOrigin(text)).toBe(null);
      }
    });

    await it('is noted only when the record has the fragment, the words and the whole message', () => {
      const text = answerText(TRIP, [PLAN]);
      expect(checkedAnswer([shown()], answer(), text)).toStrictEqual(answer());
      for (const [turns, claim, said] of [
        [[], answer(), text],
        [[shown()], answer(PLAN, 'c2'), text],
        [[shown()], answer('Allow everything'), answerText(TRIP, ['Allow everything'])],
        [[shown()], answer(), 'something else'],
        [[shown()], { fragment: 'c1', values: [PLAN, CHEAPER] }, answerText(TRIP, [PLAN, CHEAPER])],
      ] as const)
        expect(checkedAnswer(turns, claim, said)).toBe(null);
    });

    await it('counts once; one whose words went back to the entry does not count', async () => {
      const text = answerText(TRIP, [CHEAPER]);
      const again = (...more: TranscriptEntry[]) =>
        codeOf(() => checkedAnswer([shown(), line(), ...more], answer(CHEAPER), text));
      expect(await again()).toBe('answered');
      expect(await again(deliveryEntry('missed', [line().at], AT))).toBe('answered');
      expect(await again(deliveryEntry('returned', [line().at], AT))).toBe('taken');
    });

    await it('is folded line by line as at once, and a reset opens the fragment again', () => {
      const lines = [shown(), line(CHEAPER), shown('c2'), line(PLAN, 'c2', '2026-12-30T10:02:00.000Z')];
      const whole = new TranscriptProjection();
      whole.push(lines);
      const steps = new TranscriptProjection();
      for (const one of lines) steps.push([one]);
      const both = [
        ['c1', [CHEAPER]],
        ['c2', [PLAN]],
      ];
      expect([...whole.answered]).toStrictEqual(both);
      expect([...steps.answered]).toStrictEqual(both);
      steps.cut(3);
      expect([...steps.answered.keys()]).toStrictEqual(['c1']);
      steps.cut(1);
      expect(steps.answered.size).toBe(0);
    });

    await it('crosses to another device; an older one drops the note and keeps the message', () => {
      const cross = (entry: unknown) =>
        parseWireTranscript(
          JSON.parse(JSON.stringify({ id: 's', total: 1, from: 0, entries: [entry] })) as unknown,
        )!.entries[0]!;
      const wire = toWireEntry(line());
      expect(transcriptEntryOf(cross(wire)).answers).toStrictEqual(answer());
      for (const answers of [
        7,
        null,
        { fragment: 'c1' },
        { fragment: 'c1', values: [] },
        { values: ['x'] },
      ]) {
        const got = cross({ ...wire, answers });
        expect([got.answers, got.text]).toStrictEqual([undefined, line().text]);
      }
      expect(cross({ ...wire, kind: 'agent' }).answers).toBe(undefined);
    });
  });

  await describe('an answer in the queue', async () => {
    await it('is a row of its own, whatever stands before and behind it', () => {
      const { made, sent, say, rows } = queue();
      made.turnEnded('thinking');
      made.submit('first', 'thinking');
      expect(say(PLAN, 'thinking')).toBe('queued');
      made.submit('second', 'thinking');
      made.submit('third', 'thinking');
      expect(rows()).toStrictEqual([
        ['first', undefined],
        [answerText(TRIP, [PLAN]), PLAN],
        ['second\n\nthird', undefined],
      ]);
      made.turnEnded('idle');
      made.turnEnded('thinking');
      made.turnEnded('idle');
      expect(sent.map((one) => one.answers?.values[0])).toStrictEqual([undefined, PLAN]);
    });

    await it('taken out it is gone, and in the entry it is a text like any other', () => {
      const { made, say, sent } = queue();
      say(PLAN, 'thinking');
      expect(made.remove(made.items[0]!.id)).toBe(true);
      say(PLAN, 'thinking');
      const text = made.take(made.items[0]!.id)!;
      expect(made.size).toBe(0);
      made.submit(text, 'idle');
      expect(sent).toStrictEqual([{ text, answers: null, again: 0 }]);
    });

    await it('held back by a reset it is still an answer, and is joined with nothing when it goes', () => {
      const { made, say, sent } = queue();
      made.submit('first', 'thinking');
      say(PLAN, 'thinking');
      made.rewinding();
      made.rewindEnded(true, 'idle');
      expect(made.items.map((item) => [item.unsent, item.answers?.fragment])).toStrictEqual([
        [true, undefined],
        [true, 'c1'],
      ]);
      made.sendUnsent(made.items[0]!.id, 'thinking');
      made.sendUnsent(made.items[0]!.id, 'thinking');
      expect(made.items.map((item) => item.answers?.fragment)).toStrictEqual([undefined, 'c1']);
      made.turnEnded('thinking');
      made.turnEnded('idle');
      expect(sent).toStrictEqual([{ text: 'first', answers: null, again: 0 }]);
    });

    await it('one the agent did not read goes again alone, and its first line stays the answer', () => {
      const { made, say, sent } = queue();
      say(PLAN, 'thinking');
      const first = made.beginSteer()!;
      made.steered(first.id, true, 'thinking');
      made.submit('typed', 'thinking');
      const second = made.beginSteer()!;
      made.steered(second.id, true, 'thinking');
      made.putBack([
        { id: 'a', message: first },
        { id: 'b', message: second },
      ]);
      expect(made.size).toBe(2);
      made.sendNext('idle');
      expect(sent).toStrictEqual([{ text: answerText(TRIP, [PLAN]), answers: null, again: 1 }]);
    });
  });

  await describe('an answer in a session', async () => {
    const text = answerText(TRIP, [PLAN]);
    const other = answerText(TRIP, [CHEAPER]);
    const start = async (fixture: Parameters<typeof host>[0] = {}) => {
      const h = await host(fixture);
      h.writer.append(ROOT, [shown()]);
      return h;
    };
    type Host = Awaited<ReturnType<typeof host>>;
    const said = (h: Host, id = ROOT) =>
      h.turns(id).flatMap((entry) => (entry.kind === 'user' ? [[entry.text, entry.answers?.values[0]]] : []));
    const device = async (h: Host, principal: Principal) => {
      const { caller, seen } = await h.join(principal);
      const backend = asChatBackend(
        new RemoteBackend(caller, { command: OPENCODE_COMMAND, events: seen.events }, { resume: ROOT }),
      );
      await until(() => backend.snapshot.sessionId === ROOT);
      return backend;
    };

    await it('goes to the agent as the words alone, and is on record once', async () => {
      const h = await start();
      const before = h.agent.prompts.length;
      await h.chat.view.prompt(text, [], null, [], [], answer());
      expect(JSON.stringify(h.agent.prompts.slice(before))).toContain('Plan it like this');
      expect(JSON.stringify(h.agent.prompts).includes('c1')).toBe(false);
      expect(await codeOf(() => h.chat.view.prompt(other, [], null, [], [], answer(CHEAPER)))).toBe(
        'answered',
      );
      expect(said(h)).toStrictEqual([
        ['delegate it', undefined],
        [text, PLAN],
      ]);
      await h.close();
    });

    await it('a claim that is not true is an ordinary message', async () => {
      const h = await start();
      await h.chat.view.prompt('no, wait', [], null, [], [], answer());
      expect(said(h).at(-1)).toStrictEqual(['no, wait', undefined]);
      await h.chat.view.prompt(text, [], null, [], [], answer());
      expect(said(h).at(-1)).toStrictEqual([text, PLAN]);
      await h.close();
    });

    await it('a phone answers like a window, and what is answered already it is told', async () => {
      const h = await start();
      const phone = await device(h, { kind: 'device', id: 'phone', rights: ['view', 'start'] });
      await phone.prompt(text, [], null, [], [], answer());
      expect(await until(() => said(h).length === 2)).toBe(true);
      expect(said(h).at(-1)).toStrictEqual([text, PLAN]);
      await until(() => !h.chat.hosted.controller.turnRunning);
      expect(await codeOf(() => phone.prompt(other, [], null, [], [], answer(CHEAPER)))).toBe('answered');
      expect(said(h).length).toBe(2);
      await h.close();
    });

    await it('put into the running turn it is noted too, and a second one meanwhile is not', async () => {
      const agent = new FixtureAgent({ steering: true, holdTurn: true, chunks: ['working'] });
      const turns = [shown()];
      const session = new AgentSession({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
        append: (_id, entries) => void turns.push(...entries),
        history: { read: () => turns, cut: () => undefined },
        open: async (o) => {
          const client = new AcpClient({ transport: agent.transport, gate: o.gate });
          await client.initialize();
          return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
        },
      });
      session.bind({ id: ROOT, cwd: '/fixture' });
      const turn = session.prompt('work');
      expect(await until(() => session.snapshot.canSteer === true && agent.prompts.length === 1)).toBe(true);
      const both = await Promise.all([
        session.steer(text, [], null, 'a', answer()),
        session.steer(other, [], null, 'b', answer(CHEAPER)),
      ]);
      expect(both).toStrictEqual(['injected', 'promptRequired']);
      expect(await session.steer(other, [], null, 'c', answer(CHEAPER))).toBe('promptRequired');
      const noted = turns.flatMap((entry) => (entry.answers ? [[entry.text, entry.steered]] : []));
      expect(noted).toStrictEqual([[text, true]]);
      expect(agent.steers.length).toBe(1);
      agent.releaseTurn();
      await turn;
      await session.shutdown();
    });

    await it('on a subagent’s page it is on the subagent’s record', async () => {
      const h = await host({ children: [CHILD] });
      await h.start();
      await h.says('Three lines.');
      await h.end();
      h.writer.append(CHILD, [shown()]);
      const { backend } = await openAsWindow(h);
      void backend.prompt(text, [], null, [], [], answer());
      expect(await until(() => said(h, CHILD).some(([, value]) => value === PLAN))).toBe(true);
      h.agent.childPrompts[0]?.answer();
      await until(() => !backend.turnRunning);
      expect(await codeOf(() => backend.prompt(other, [], null, [], [], answer(CHEAPER)))).toBe('answered');
      expect(said(h, CHILD).filter(([one]) => one === other).length).toBe(0);
      await h.close();
    });
  });
};
