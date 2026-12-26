/**
 * What the window shows of questions asked on other devices (ADR 0030), decided without a widget.
 *
 * `listen` keeps a **mirror** of each question in the store; the window reads the store and never opens
 * a peer node of its own. The tracker turns two reads of the store into rows and into the two events a
 * surface needs: a question that appeared (notify) and one that was resolved (withdraw the
 * notification, show "answered on <device>" for a while).
 *
 * Pure over its arguments: the list is a value, the clock a parameter.
 */

import { _, fmt } from '../i18n.ts';
import { wantsLine } from '../permission-words.ts';
import { isOpen, quickReplies, type Question, type QuestionKind } from './question.ts';
import { targetOf, type QuestionTarget } from './question-target.ts';

/** A resolved row stays this long, so the person sees where it was answered before it goes. */
export const RESOLVED_KEEP_MS = 30_000;
/** An answer the window handed to `listen` and that is still open after this long was probably not picked up. */
export const UNDELIVERED_AFTER_MS = 15_000;
/** The row's question text is cut here; the full text is one click away in the answer dialog. */
const SUMMARY_CHARS = 200;

export type RemoteState = 'open' | 'sending' | 'undelivered' | 'resolved';

export interface RemoteRow {
  /** The mirror's local id, `R1`. */
  readonly id: string;
  readonly kind: QuestionKind;
  /** The task (or session name) the question belongs to. */
  readonly task: string;
  /** The name of the device the question was asked on. */
  readonly device: string;
  /** The question, cut to a summary. */
  readonly summary: string;
  /** The question in full. */
  readonly text: string;
  readonly state: RemoteState;
  /** One line under the question: where it was asked, or where it was answered. */
  readonly status: string;
  /** One-click answers; empty for a reply question, whose answer is the person's own text. */
  readonly replies: readonly ('yes' | 'no')[];
  /** Whether a text answer makes sense (reply questions). */
  readonly canType: boolean;
  /** Asked in this window (a chat's permission request or `lotsman_ask_person`), not on another device. */
  readonly local: boolean;
  /** The card to jump to (ADR 0034); `null` when the question has none, e.g. a task's question elsewhere. */
  readonly target: QuestionTarget | null;
}

export interface RemoteUpdate {
  /** Every row to show now, oldest first. */
  readonly rows: readonly RemoteRow[];
  /** Questions seen open for the first time: send a notification. */
  readonly appeared: readonly RemoteRow[];
  /** Questions that were open and are not any more: withdraw their notification. */
  readonly resolved: readonly RemoteRow[];
}

function summarize(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SUMMARY_CHARS ? `${flat.slice(0, SUMMARY_CHARS - 1)}…` : flat;
}

/** In this device's language, for a row that leads to a card. One answered in the row itself keeps its text. */
function summaryOf(question: Question): string {
  const { card, text } = question;
  return card?.kind === 'permission' && targetOf(question) !== null
    ? wantsLine({ tool: card.tool, kind: card.toolKind, locations: card.locations })
    : summarize(text);
}

/** `answered on <device>`, `expired`, … for a mirror that is no longer open. */
function resolvedLine(question: Question): string {
  const device = question.origin?.name ?? '';
  if (question.status === 'answered')
    return question.resolution ? _(question.resolution) : fmt(_('answered on {device}'), { device });
  if (question.status === 'expired') return _('expired');
  return question.resolution ? _(question.resolution) : _('cancelled');
}

export interface TrackerOptions {
  /**
   * Also track this window's own open questions (`W…`), shown as asked on `here`. Absent: mirrors only,
   * as before ADR 0034.
   */
  readonly here?: string;
}

/**
 * The open questions a window points at: mirrors from other devices and, with `here`, its own chats'
 * questions. One row shape and one target for both, so a notification or a row jumps to the card the
 * same way wherever the question was asked (ADR 0034).
 */
export class RemoteQuestionTracker {
  readonly #here: string | null;

  constructor(options: TrackerOptions = {}) {
    this.#here = options.here ?? null;
  }

  /** Mirror ids seen open, with what was shown, so a resolution can still name the row. */
  readonly #open = new Map<string, RemoteRow>();
  /** Resolved rows, until `RESOLVED_KEEP_MS` after they were first seen resolved. */
  readonly #resolved = new Map<string, { row: RemoteRow; at: number }>();
  /** Answers handed to `listen`, by mirror id. */
  readonly #sent = new Map<string, number>();

  /** The person answered in the window; the answer is on its way to `listen`. */
  sent(id: string, now: Date): void {
    this.#sent.set(id, now.getTime());
  }

  update(questions: readonly Question[], now: Date): RemoteUpdate {
    const at = now.getTime();
    const appeared: RemoteRow[] = [];
    const resolved: RemoteRow[] = [];
    const rows: RemoteRow[] = [];
    const here = this.#here;
    const mirrors = questions
      .filter(
        // First, as it is the cheap one: closed questions stay in the store for a week, and this runs every second.
        (question) =>
          (isOpen(question, now) || this.#open.has(question.id)) &&
          (question.origin !== undefined || (here !== null && targetOf(question)?.device === null)),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const seen = new Set<string>();
    for (const question of mirrors) {
      seen.add(question.id);
      const local = question.origin === undefined;
      const device = local ? here! : question.origin!.name;
      const base = {
        id: question.id,
        kind: question.kind,
        task: question.task,
        device,
        summary: summaryOf(question),
        text: question.text,
        replies: quickReplies(question.kind),
        canType: question.kind === 'reply',
        local,
        target: targetOf(question),
      };
      if (isOpen(question, now)) {
        const sentAt = this.#sent.get(question.id);
        const state: RemoteState =
          sentAt === undefined ? 'open' : at - sentAt >= UNDELIVERED_AFTER_MS ? 'undelivered' : 'sending';
        const status = local
          ? _('Waiting in this window')
          : state === 'open'
            ? fmt(_('Asked on {device}'), { device })
            : state === 'sending'
              ? fmt(_('Sending your answer to {device}…'), { device })
              : _('Not delivered yet. Is `lotsman listen` running?');
        const row: RemoteRow = { ...base, state, status };
        if (!this.#open.has(question.id)) appeared.push(row);
        this.#open.set(question.id, row);
        rows.push(row);
        continue;
      }
      // Closed. A row is kept only if it was seen open, so a long-closed mirror never shows up.
      const was = this.#open.get(question.id);
      if (was) {
        this.#open.delete(question.id);
        this.#sent.delete(question.id);
        const row: RemoteRow = { ...base, state: 'resolved', status: resolvedLine(question), replies: [] };
        this.#resolved.set(question.id, { row, at });
        resolved.push(row);
      }
    }
    // A mirror that left the store while open (pruned, or the store was replaced) is resolved too.
    for (const [id, was] of [...this.#open]) {
      if (seen.has(id)) continue;
      this.#open.delete(id);
      this.#sent.delete(id);
      const row: RemoteRow = { ...was, state: 'resolved', status: _('closed'), replies: [], canType: false };
      this.#resolved.set(id, { row, at });
      resolved.push(row);
    }
    for (const [id, { row, at: since }] of [...this.#resolved]) {
      if (at - since >= RESOLVED_KEEP_MS) this.#resolved.delete(id);
      else rows.push(row);
    }
    return { rows, appeared, resolved };
  }
}
