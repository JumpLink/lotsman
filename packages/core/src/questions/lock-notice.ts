/**
 * What a notification for another device's question says while the screen is locked (ADR 0030, plan 2.5).
 *
 * **A locked screen shows nothing of the question.** The banner may be read by anyone standing at the
 * desk, so until the person unlocks it says only that Lotsman has a question and for which session — no
 * device, no tool, no text, and no answer buttons (a yes from a lock screen would allow something its
 * person has not read). After unlocking the same notification is replaced by the full one.
 *
 * Pure: the lock state is a parameter. Where it comes from is the surface's business.
 */

import { _, fmt } from '../i18n.ts';
import type { RemoteRow } from './remote-view.ts';
import { WINDOW_TASK } from './window-publish.ts';

export interface NoticeText {
  readonly title: string;
  /** `null` while locked: the banner has no second line to leak into. */
  readonly body: string | null;
  /** Whether the answer buttons may be offered. */
  readonly buttons: boolean;
}

/** The session a question belongs to, as a name: its task, or the device for a window chat's request. */
export function sessionLabel(row: Pick<RemoteRow, 'task' | 'device'>): string {
  return row.task === WINDOW_TASK ? row.device : row.task;
}

export function noticeFor(
  row: Pick<RemoteRow, 'task' | 'device' | 'summary'> & { readonly local?: boolean },
  locked: boolean,
): NoticeText {
  if (locked) {
    return {
      title: fmt(_('Lotsman has a question (session {session})'), { session: sessionLabel(row) }),
      body: null,
      buttons: false,
    };
  }
  return {
    title: row.local
      ? _('A session waits for you')
      : fmt(_('Question from {device}'), { device: row.device }),
    body: row.summary,
    buttons: true,
  };
}
