/**
 * What is left on each account of an agent (ADR 0056), for the sheet under the usage line.
 *
 * The line itself shows what the chat's own agent said since the window opened (ADR 0017). Of another account
 * the window may have heard nothing, so with more than one the sheet draws them all from what is remembered
 * (ADR 0046), and says how old that is. With one account nothing changes.
 *
 * Pure: no `gi://`, no file system.
 */

import type { AccountChoice } from './change-account.ts';
import { dayAndMonth } from './day.ts';
import { _, fmt } from './i18n.ts';
import type { QuotaState, QuotaWindowView } from './quota.ts';
import { limitName, resetPhrase, type UsageRow, type UsageSeverity, type UsageView } from './usage-state.ts';

/** Rows under a heading of their own. */
export interface UsageSection {
  /** `null` for the chat's own figures, which need none. */
  readonly title: string | null;
  /** Which of them the chat is on, and how old the figures are. */
  readonly note: string | null;
  readonly rows: readonly UsageRow[];
}

/** Figures younger than this are not worth a time. */
const FRESH_MS = 5 * 60 * 1000;

const SEVERITY: Readonly<Record<QuotaState, UsageSeverity>> = {
  ok: 'normal',
  warning: 'warning',
  'used-up': 'error',
  unavailable: 'normal',
  unknown: 'normal',
};

const clock = (at: Date): string =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/** "12:40" today, else "24 Dec, 12:40". */
function moment(ms: number, now: Date): string {
  const at = new Date(ms);
  if (at.toDateString() === now.toDateString()) return clock(at);
  return fmt(_('{date}, {time}'), { date: dayAndMonth(at), time: clock(at) });
}

function valueOf(window: QuotaWindowView): string {
  if (window.usedPercent !== null)
    return fmt(_('{percent} % used'), { percent: Math.round(window.usedPercent) });
  if (window.state === 'used-up') return _('reached');
  if (window.state === 'unavailable') return _('not available');
  return _('no figure');
}

/** One window. A figure whose reset has passed is no figure any more, so it is left out like on the line. */
function rowOf(window: QuotaWindowView, now: Date): UsageRow[] {
  if (window.over !== null) return [];
  // Extra usage that is off, once per account: a row that says nothing pushes the next account off the sheet.
  if (window.extra && window.state === 'unavailable') return [];
  return [
    {
      kind: window.extra ? 'extra' : 'limit',
      label: limitName(window.id),
      value: valueOf(window),
      detail: window.resetsAt === null ? null : resetPhrase(window.resetsAt / 1000, now),
      // Extra usage that is at its end stops nothing on its own.
      severity: window.extra && window.state === 'used-up' ? 'warning' : SEVERITY[window.state],
      level: window.usedPercent === null ? null : Math.min(1, window.usedPercent / 100),
    },
  ];
}

function accountSection(choice: AccountChoice, own: readonly UsageRow[], now: Date): UsageSection {
  const remembered = choice.windows.flatMap((window) => rowOf(window, now));
  // Heard in this window and not on the disk: the store could not be written.
  const rows = remembered.length > 0 || !choice.current ? remembered : own;
  const seen = choice.windows.filter(({ over }) => over === null).map(({ observedAt }) => observedAt);
  const oldest = seen.length > 0 ? Math.min(...seen) : null;
  const notes = [
    ...(choice.current ? [_('This chat')] : []),
    ...(rows.length === 0
      ? [_('Not known yet. An answer on this account brings the figures.')]
      : oldest !== null && now.getTime() - oldest > FRESH_MS
        ? [fmt(_('as of {time}'), { time: moment(oldest, now) })]
        : []),
  ];
  return { title: choice.label, note: notes.length > 0 ? notes.join(' · ') : null, rows };
}

/** What the sheet lists. `accounts` is empty when the agent has one account. */
export function usageSections(
  view: UsageView,
  accounts: readonly AccountChoice[],
  now: Date,
): readonly UsageSection[] {
  if (accounts.length < 2) return [{ title: null, note: null, rows: view.rows }];
  const ofAccount = (row: UsageRow) => row.kind === 'limit' || row.kind === 'extra';
  const own = view.rows.filter(ofAccount);
  const chat = view.rows.filter((row) => !ofAccount(row));
  // The one the chat is on first: it is the one the line above is about.
  const sorted = [...accounts].sort((a, b) => Number(b.current) - Number(a.current));
  return [
    ...(chat.length > 0 ? [{ title: null, note: null, rows: chat }] : []),
    ...sorted.map((choice) => accountSection(choice, own, now)),
  ];
}
