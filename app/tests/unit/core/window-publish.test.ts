/**
 * A window's permission request published to the question store (plan 2.4): first answer wins, a remote yes
 * becomes the agent's own `allow_once`, and nothing stays open that nobody holds.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  localAnswer,
  remoteChoice,
  targetOf,
  WindowQuestions,
  windowQuestionText,
  type PermissionView,
  type Question,
} from '@lotsman/core';

const view: PermissionView = {
  tool: 'Write a.ts',
  kind: 'edit',
  locations: ['a.ts:1'],
  rawInput: '{"path":"a.ts"}',
  options: [
    { optionId: 'no', name: 'No', kind: 'reject_once' },
    { optionId: 'always', name: 'Always', kind: 'allow_always' },
    { optionId: 'once', name: 'Once', kind: 'allow_once' },
  ],
};

function store() {
  let book: Question[] = [];
  return { read: () => book, write: (next: Question[]) => (book = next) };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export default async () => {
  await describe('window question publishing', async () => {
    await it('shows other devices what the dialog shows', async () => {
      const text = windowQuestionText(view);
      expect(text.includes('Allow once: Write a.ts')).toBe(true);
      expect(text.includes('at: a.ts:1')).toBe(true);
    });

    await it('maps a remote yes to allow_once and a no to reject_once, never to an always', async () => {
      expect(remoteChoice(view, 'yes')).toBe('once');
      expect(remoteChoice(view, 'no')).toBe('no');
      expect(remoteChoice({ ...view, options: [view.options[1]!] }, 'yes')).toBe(null);
      expect(localAnswer(view, 'always')).toBe('yes');
      expect(localAnswer(view, 'no')).toBe('no');
      expect(localAnswer(view, null)).toBe('cancelled');
    });

    await it('publishes an open W question and closes it when the window answers', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions }).publish(view, 's1')!;
      expect(published.id).toBe('W1');
      expect(questions.read()[0]!.status).toBe('open');
      published.settle('yes');
      expect(questions.read()[0]!.status).toBe('answered');
      expect(questions.read()[0]!.answer).toBe('yes');
    });

    await it('a yes or no that belongs to no session has no card to go to', async () => {
      const questions = store();
      const action = { tool: 'continue', kind: null, digest: 'd' };
      const asked = new WindowQuestions({ questions }).publishPlain('Go on?', action);
      const question = questions.read()[0]!;
      expect(question.id).toBe(asked!.id);
      expect(question.kind).toBe('permission');
      expect(question.sessionId).toBe('');
      expect(question.card).toBe(undefined);
      expect(targetOf(question)).toBe(null);
      asked!.settle('cancelled');
      expect(questions.read()[0]!.status).toBe('cancelled');
    });

    await it('first answer wins: a window answer after a remote one changes nothing', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions, pollMs: 5 }).publish(view, 's1')!;
      const heard: string[] = [];
      const stop = published.watch((answer) => heard.push(answer));
      questions.write(
        questions.read().map((q) => ({ ...q, status: 'answered' as const, answer: 'yes' as const })),
      );
      await wait(40);
      stop();
      expect(heard.join()).toBe('yes');
      published.settle('no');
      expect(questions.read()[0]!.answer).toBe('yes');
    });

    await it('a watcher stops hearing once it is stopped', async () => {
      const questions = store();
      const published = new WindowQuestions({ questions, pollMs: 5 }).publish(view, 's1')!;
      const heard: string[] = [];
      published.watch((answer) => heard.push(answer))();
      questions.write(
        questions.read().map((q) => ({ ...q, status: 'answered' as const, answer: 'no' as const })),
      );
      await wait(30);
      expect(heard.length).toBe(0);
    });

    await it('publishes no more than the open limit, and cancels what a dead window left', async () => {
      const questions = store();
      const window = new WindowQuestions({ questions });
      for (let i = 0; i < 3; i++) expect(window.publish(view, 's')).not.toBe(null);
      expect(window.publish(view, 's')).toBe(null);
      expect(window.cancelStale()).toBe(3);
      expect(questions.read().every((q) => q.status === 'cancelled')).toBe(true);
    });
  });
};
