/**
 * A permission card nobody is shown, published as a question (plan session-host, 3.x leftover).
 *
 * A window that views a hosted session publishes its cards itself (`WindowQuestions`, plan 2.4). A
 * session hosted in `lotsman listen` with no window open has no viewer, so its card would wait unseen
 * until the session is retired. `UnwatchedCards` closes that gap: a card is published exactly while its
 * session has no viewer and the card is open.
 *
 * - No viewer, card open, not published: publish (`W…`), and a remote answer becomes the agent's
 *   `allow_once` / `reject_once` (`remoteChoice`), never an `*_always`.
 * - A viewer came: the published question is cancelled; the viewer's own chat publishes its copy, so
 *   there is never two.
 * - The card closed (answered in a viewer, the session ended): the question is settled `cancelled`, a
 *   no-op when the answer came through it (first answer wins).
 *
 * - A subagent's page holds a copy of a card of its parent's session (ADR 0051): only the parent's is
 *   published, or the person would hear of one question twice.
 *
 * The host process calls `reconcile` on its own clock. No `gi://`, no timer.
 */

import type { PermissionQuestion, PermissionView } from '../permission.ts';
import { remoteChoice, type PublishedQuestion } from '../questions/window-publish.ts';

/** What the publisher reads of a hosted session: `HostedSession` satisfies it. */
export interface CardSource {
  readonly viewers: number;
  readonly openCards: readonly string[];
  card(questionId: string): PermissionQuestion | null;
  answer(questionId: string, optionId: string | null): boolean;
  readonly controller: {
    readonly snapshot: { readonly sessionId: string | null; readonly subagent?: unknown };
  };
}

export interface UnwatchedCardsOptions {
  /** The hosted sessions now (`SessionService.all`). */
  readonly sessions: () => readonly CardSource[];
  /** `WindowQuestions.publish`; `null` when too many are open (the card then waits for a viewer). */
  readonly publish: (view: PermissionView, sessionId: string) => PublishedQuestion | null;
  readonly log?: (line: string) => void;
}

interface Published {
  readonly hosted: CardSource;
  readonly question: PublishedQuestion;
  readonly stop: () => void;
}

export class UnwatchedCards {
  readonly #options: UnwatchedCardsOptions;
  /** By the card's own id (the controller's question id), which is unique per process. */
  readonly #published = new Map<string, Published>();

  constructor(options: UnwatchedCardsOptions) {
    this.#options = options;
  }

  /** How many cards are published now (for tests and the log). */
  get size(): number {
    return this.#published.size;
  }

  reconcile(): void {
    const wanted = new Map<string, { hosted: CardSource; card: PermissionQuestion; sessionId: string }>();
    for (const hosted of this.#options.sessions()) {
      const { sessionId, subagent } = hosted.controller.snapshot;
      if (hosted.viewers > 0 || sessionId === null || subagent !== undefined) continue;
      for (const id of hosted.openCards) {
        const card = hosted.card(id);
        if (card) wanted.set(id, { hosted, card, sessionId });
      }
    }
    for (const [id, published] of [...this.#published]) {
      const want = wanted.get(id);
      if (want && want.hosted === published.hosted) continue;
      published.stop();
      published.question.settle('cancelled');
      this.#published.delete(id);
    }
    for (const [id, { hosted, card, sessionId }] of wanted) {
      if (this.#published.has(id)) continue;
      const question = this.#options.publish(card.view, sessionId);
      if (!question) continue;
      const stop = question.watch((answer) => {
        this.#published.get(id)?.stop();
        this.#published.delete(id);
        hosted.answer(id, remoteChoice(card.view, answer));
      });
      this.#published.set(id, { hosted, question, stop });
      this.#options.log?.(`${question.id}: a card of ${sessionId} published (no window shows it)`);
    }
  }

  /** The host closes: every published question is cancelled. */
  close(): void {
    for (const published of this.#published.values()) {
      published.stop();
      published.question.settle('cancelled');
    }
    this.#published.clear();
  }
}
