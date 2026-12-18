/**
 * An agent's question to the person (ADR 0032, plan 2.7): the tool's arguments, what other devices see,
 * how an answer is read, the store round trip from `listen` to the window, and the fail-closed result.
 * Synthetic questions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  answerQuestion,
  askResult,
  mirrorAsks,
  parsePersonAsk,
  parseWireQuestion,
  personAskText,
  readAskAnswer,
  WindowQuestions,
  type Question,
  type RunDeps,
} from '@lotsman/core';

function store() {
  let book: Question[] = [];
  return { read: () => book, write: (next: Question[]) => (book = next) };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ASK = parsePersonAsk({ question: 'Which branch?', choices: ['main', 'next'], context: 'Two exist.' });

export default async () => {
  await describe('asking the person (ADR 0032)', async () => {
    await it('reads the tool arguments and refuses anything malformed', async () => {
      expect(ASK).toStrictEqual({
        question: 'Which branch?',
        choices: ['main', 'next'],
        context: 'Two exist.',
      });
      expect(parsePersonAsk({ question: ' Why? ' })).toStrictEqual({
        question: 'Why?',
        choices: [],
        context: null,
      });
      const bad = [
        {},
        { question: '' },
        { question: 'q', choices: 'a' },
        { question: 'q', choices: ['a', ''] },
        { question: 'q', choices: ['1', '2', '3', '4', '5', '6', '7'] },
        { question: 'q', default: 'a' },
      ];
      for (const args of bad) expect(() => parsePersonAsk(args)).toThrow();
    });

    await it('shows other devices the question, its context and numbered choices', async () => {
      expect(personAskText(ASK)).toBe('Which branch?\n\nTwo exist.\n\n1. main\n2. next');
    });

    await it('reads a typed answer as a choice by number or words, else as free text', async () => {
      expect(readAskAnswer(ASK, '2')).toStrictEqual({ text: 'next', choice: true });
      expect(readAskAnswer(ASK, ' MAIN ')).toStrictEqual({ text: 'main', choice: true });
      expect(readAskAnswer(ASK, '3')).toStrictEqual({ text: '3', choice: false });
      expect(readAskAnswer(ASK, 'neither, use dev')).toStrictEqual({
        text: 'neither, use dev',
        choice: false,
      });
      expect(readAskAnswer(ASK, '   ')).toBe(null);
    });

    await it('fails closed: no answer says so and names no choice', async () => {
      const none = askResult({ kind: 'not-answered', why: 'the question expired' });
      expect(none.text.startsWith('Not answered: the question expired')).toBe(true);
      expect(none.data['status']).toBe('not_answered');
      const given = askResult({ kind: 'answered', answer: { text: 'main', choice: true }, where: 'phone' });
      expect(given.text).toBe('The person chose (on phone):\nmain');
    });

    await it("a remote session's page shows the open ask mirrors of that session only (#358)", () => {
      const base = {
        user: 'window',
        task: 'window',
        kind: 'reply' as const,
        action: null,
        text: 'q',
        createdAt: new Date(0).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        status: 'open' as const,
        answer: null,
        answeredAt: null,
        resolution: null,
      };
      const card = { kind: 'ask' as const, question: 'Which?', choices: ['a', 'b'], context: null };
      const questions = [
        { ...base, id: 'R1', sessionId: 's1', card, origin: { device: 'pc', name: 'PC', id: 'W3' } },
        { ...base, id: 'R2', sessionId: 's2', card, origin: { device: 'pc', name: 'PC', id: 'W4' } },
        { ...base, id: 'R3', sessionId: 's1', card, origin: { device: 'other', name: 'O', id: 'W5' } },
        {
          ...base,
          id: 'R4',
          sessionId: 's1',
          card,
          status: 'answered' as const,
          origin: { device: 'pc', name: 'PC', id: 'W6' },
        },
        { ...base, id: 'W1', sessionId: 's1', card },
      ] as unknown as Question[];
      const mirrors = mirrorAsks(questions, 'pc', 's1', new Date());
      expect(mirrors).toStrictEqual([
        { id: 'R1', origin: 'W3', ask: { question: 'Which?', choices: ['a', 'b'], context: null } },
      ]);
    });

    await it('a confirmation card (lotsman_mcp_add, lotsman_run) goes to the devices as a permission question', async () => {
      const questions = store();
      const action = {
        kind: 'mcp-add',
        summary: 'Add the MCP server test-decline',
        details: [{ label: 'command', value: '/synthetic/server --stdio' }],
      };
      const published = new WindowQuestions({ questions, pollMs: 5 }).publishConfirmation(action, 's1')!;
      const q = questions.read()[0]!;
      // A permission: a device needs `grant` to answer it, as for an agent's own permission request.
      expect([q.id, q.kind, q.user, q.status]).toStrictEqual(['W1', 'permission', 'window', 'open']);
      expect(q.text).toContain('Add the MCP server test-decline');
      expect(q.text).toContain('/synthetic/server --stdio');
      const heard: string[] = [];
      published.watch((answer) => heard.push(answer));
      const deps = { questions, now: () => new Date() } as unknown as RunDeps;
      expect((await answerQuestion('W1', 'no', deps)).mode).not.toBe('dropped');
      await wait(40);
      expect(heard).toStrictEqual(['no']);
      published.settle('yes');
      expect(questions.read()[0]!.answer).toBe('no');
    });

    await it('publishes a W reply question; a remote answer reaches the window once and leaves the store', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions, pollMs: 5 }).publishAsk(ASK, 's1')!;
      const q = questions.read()[0]!;
      expect([q.id, q.kind, q.user, q.status]).toStrictEqual(['W1', 'reply', 'window', 'open']);
      expect(q.choices).toStrictEqual(['main', 'next']);
      const heard: string[] = [];
      published.watch(
        (answer, where) => heard.push(`${answer.text}/${answer.choice}/${where}`),
        (why) => heard.push(`gone: ${why}`),
      );
      // What `listen` does when a paired device answers: `answerQuestion`, then the node notes the device.
      const deps = { questions, now: () => new Date() } as unknown as RunDeps;
      const result = await answerQuestion('W1', '1', deps);
      expect(result.mode).toBe('allowed');
      questions.write(questions.read().map((x) => ({ ...x, answeredOn: 'phone' })));
      await wait(40);
      expect(heard).toStrictEqual(['main/true/phone']);
      expect(questions.read()[0]!.reply).toBe(undefined);
      // First answer wins: the window's own answer after it changes nothing.
      published.settle({ text: 'next', choice: true });
      expect(questions.read()[0]!.status).toBe('answered');
      expect((await answerQuestion('W1', 'next', deps)).mode).toBe('dropped');
    });

    await it('a question closed from outside ends the wait without an answer', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions, pollMs: 5 }).publishAsk(ASK, 's1')!;
      const heard: string[] = [];
      published.watch(
        () => heard.push('answer'),
        (why) => heard.push(why),
      );
      questions.write(questions.read().map((x) => ({ ...x, status: 'expired' as const })));
      await wait(40);
      expect(heard).toStrictEqual(['the question expired']);
    });

    await it('a window answer closes the stored question without its text', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions }).publishAsk(ASK, 's1')!;
      published.settle({ text: 'a secret detail', choice: false });
      const q = questions.read()[0]!;
      expect([q.status, q.answer]).toStrictEqual(['answered', 'text']);
      expect(JSON.stringify(q)).not.toContain('a secret detail');
    });

    await it('carries the choices to other devices', async () => {
      const wire = parseWireQuestion({
        id: 'W1',
        user: 'window',
        task: 'window',
        kind: 'reply',
        text: 't',
        createdAt: '2026-12-14T10:00:00.000Z',
        expiresAt: '2026-12-14T22:00:00.000Z',
        choices: ['main', 'next'],
      });
      expect(wire?.choices).toStrictEqual(['main', 'next']);
      expect(parseWireQuestion({ ...wire, choices: [1] })?.choices).toBe(undefined);
    });
  });
};
