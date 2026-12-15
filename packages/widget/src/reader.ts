/**
 * A session of another device, read only (ADR 0034 §8): the transcript the origin sent and its open
 * questions as **the same cards** the origin's window shows (`buildPermissionCard`, `buildAskCard`).
 *
 * No composer: sending a prompt to a remote session is Phase 3. The reader knows no device and no
 * store; the host hands it lines and cards and passes a click on a card on as the answer text.
 */

import Gtk from '@girs/gtk-4.0';

import {
  cardAnswer,
  cardAsk,
  cardPermissionQuestion,
  type QuestionCard,
  type WireEntry,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { buildAskCard } from './ask-card.ts';
import { buildPermissionCard } from './permission-card.ts';
import { TranscriptView } from './transcript-view.ts';

/** An open question of the session, by its id on the origin (`W3`). */
export interface ReaderCard {
  readonly id: string;
  readonly card: QuestionCard;
}

/** A line of the wire as the transcript draws it. A host line lost its payload on the way: it is a note. */
function entryOf(entry: WireEntry): TranscriptEntry {
  return {
    kind: entry.kind === 'host' ? 'system' : entry.kind,
    text: entry.text,
    at: entry.at,
    ...(entry.tool ? { tool: { ...entry.tool } } : {}),
  };
}

export class LotsmanReader {
  readonly #view = new TranscriptView();
  readonly #onAnswer: (id: string, text: string) => void;
  /** What is drawn: the first line's text and the count, so a poll that adds lines only appends them. */
  #shown: { first: string; count: number } | null = null;
  readonly #cards = new Map<string, { widget: Gtk.Widget; remove: () => void }>();

  constructor(onAnswer: (id: string, text: string) => void) {
    this.#onAnswer = onAnswer;
  }

  get widget(): Gtk.Widget {
    return this.#view.widget;
  }

  /** The lines the viewer holds now; appends when only new lines came, redraws otherwise. */
  setEntries(entries: readonly WireEntry[]): void {
    const first = entries[0] ? `${entries[0].at}\u001f${entries[0].text}` : '';
    const shown = this.#shown;
    if (shown && shown.first === first && entries.length >= shown.count) {
      if (entries.length > shown.count) this.#view.appendEntries(entries.slice(shown.count).map(entryOf));
    } else this.#view.setEntries(entries.map(entryOf));
    this.#shown = { first, count: entries.length };
  }

  /**
   * The open questions of the session. A new one gets its card, a gone one loses it; `closed` names
   * what to say in place of a card that was answered elsewhere ("answered on <device>").
   */
  setCards(open: readonly ReaderCard[], closed: ReadonlyMap<string, string> = new Map()): void {
    const ids = new Set(open.map((item) => item.id));
    for (const [id, card] of this.#cards) {
      if (ids.has(id)) continue;
      card.remove();
      this.#cards.delete(id);
      const line = closed.get(id);
      if (line !== undefined)
        this.#view.appendEntries([{ kind: 'system', text: line, at: new Date().toISOString() }]);
    }
    for (const item of open) {
      if (this.#cards.has(item.id)) continue;
      let widget: Gtk.Widget;
      // One answer per card: it waits greyed until the origin says the question is closed.
      const answer = (text: string): void => {
        widget.sensitive = false;
        this.#onAnswer(item.id, text);
      };
      const card = item.card;
      if (card.kind === 'permission') {
        widget = buildPermissionCard(
          cardPermissionQuestion(item.id, card),
          (optionId) => answer(cardAnswer(card, optionId)),
          true,
        );
      } else widget = buildAskCard(cardAsk(card), (reply) => answer(reply.text));
      this.#cards.set(item.id, { widget, remove: this.#view.addCard(widget) });
    }
  }

  /** Scroll to the card of a question and focus it (ADR 0034); `false` when it has none. */
  revealQuestion(id: string): boolean {
    const card = this.#cards.get(id);
    return card ? this.#view.revealCard(card.widget) : false;
  }

  holdsQuestion(id: string): boolean {
    return this.#cards.has(id);
  }
}
