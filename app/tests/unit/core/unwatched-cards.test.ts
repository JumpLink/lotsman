/**
 * A card of a hosted session that no window shows is published as a question (plan session-host,
 * Phase 3 leftover): published while unwatched, cancelled when a viewer comes or the card closes, and
 * a remote answer reaches the card as `allow_once`. Synthetic sessions and questions only.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  UnwatchedCards,
  WindowQuestions,
  type CardSource,
  type PermissionQuestion,
  type Question,
} from '@lotsman/core';

function store() {
  let book: Question[] = [];
  return { read: () => book, write: (next: Question[]) => (book = next) };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const CARD: PermissionQuestion = {
  id: 'perm-1',
  view: {
    tool: 'synthetic_tool',
    kind: 'edit',
    locations: ['/tmp/synthetic.txt'],
    rawInput: null,
    options: [
      { optionId: 'always', kind: 'allow_always', name: 'Always' },
      { optionId: 'once', kind: 'allow_once', name: 'Once' },
      { optionId: 'no', kind: 'reject_once', name: 'No' },
    ],
  },
};

function hosted(viewers = 0): CardSource & { viewers: number; answers: (string | null)[]; open: boolean } {
  const self = {
    viewers,
    open: true,
    answers: [] as (string | null)[],
    get openCards() {
      return self.open ? [CARD.id] : [];
    },
    card: (id: string) => (self.open && id === CARD.id ? CARD : null),
    answer: (id: string, optionId: string | null) => {
      if (!self.open || id !== CARD.id) return false;
      self.open = false;
      self.answers.push(optionId);
      return true;
    },
    controller: { snapshot: { sessionId: 'ses_synthetic' } },
  };
  return self;
}

export default async () => {
  await describe('unwatched cards (session host)', async () => {
    await it('publishes a card nobody shows, and a remote yes is allow_once', async () => {
      const questions = store();
      const session = hosted();
      const cards = new UnwatchedCards({
        sessions: () => [session],
        publish: (view, id) => new WindowQuestions({ questions, pollMs: 5 }).publish(view, id),
      });
      cards.reconcile();
      cards.reconcile();
      expect(cards.size).toBe(1);
      const [question] = questions.read();
      expect(question?.id).toBe('W1');
      expect(question?.sessionId).toBe('ses_synthetic');
      questions.write(
        questions.read().map((q) => ({ ...q, status: 'answered' as const, answer: 'yes' as const })),
      );
      await wait(30);
      expect(session.answers).toStrictEqual(['once']);
      cards.reconcile();
      expect(cards.size).toBe(0);
    });

    await it('cancels the question when a viewer comes, publishes again when it leaves', async () => {
      const questions = store();
      const session = hosted();
      const cards = new UnwatchedCards({
        sessions: () => [session],
        publish: (view, id) => new WindowQuestions({ questions, pollMs: 5 }).publish(view, id),
      });
      cards.reconcile();
      session.viewers = 1;
      cards.reconcile();
      expect(cards.size).toBe(0);
      expect(questions.read()[0]?.status).toBe('cancelled');
      session.viewers = 0;
      cards.reconcile();
      expect(questions.read().map((q) => q.status)).toStrictEqual(['cancelled', 'open']);
    });

    await it('a card answered elsewhere or a session gone cancels its question', async () => {
      const questions = store();
      const session = hosted();
      let sessions: CardSource[] = [session];
      const cards = new UnwatchedCards({
        sessions: () => sessions,
        publish: (view, id) => new WindowQuestions({ questions }).publish(view, id),
      });
      cards.reconcile();
      session.answer(CARD.id, 'no');
      cards.reconcile();
      expect(questions.read()[0]?.status).toBe('cancelled');
      const other = hosted();
      sessions = [other];
      cards.reconcile();
      sessions = [];
      cards.reconcile();
      expect(questions.read().every((q) => q.status === 'cancelled')).toBe(true);
    });

    await it('a session without an id or with a viewer publishes nothing', async () => {
      const questions = store();
      const unbound = { ...hosted(), controller: { snapshot: { sessionId: null } } };
      const cards = new UnwatchedCards({
        sessions: () => [unbound, hosted(1)],
        publish: (view, id) => new WindowQuestions({ questions }).publish(view, id),
      });
      cards.reconcile();
      expect(questions.read().length).toBe(0);
    });
  });
};
