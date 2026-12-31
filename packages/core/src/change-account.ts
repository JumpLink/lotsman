/**
 * A session that goes on with another account of its agent (ADR 0056): what a surface offers, and what the
 * person is told before and after.
 *
 * **Only a person's choice, or an agent's for a session below its own.** Nothing here picks an account: a
 * used-up allowance is a reason to offer the other one, never to take it. The conversation goes to another
 * folder and to another contract with the provider, and whether it may is not Lotsman's to know.
 *
 * Pure: no `gi://`, no file system.
 */

import type { SessionId } from '@lotsman/acp/types';
import type { AgentRef, TranscriptEntry } from '@lotsman/session';

import { FIRST_ACCOUNT, agentKey } from './agents/accounts.ts';
import type { NewChatAgent } from './agents/new-chat.ts';
import { dayAndMonth } from './day.ts';
import { _, _n, fmt } from './i18n.ts';
import { quotaBlockFor, type QuotaProviderView, type QuotaWindowView } from './quota.ts';
import { limitName } from './usage-state.ts';

/** The files of a session on their way to another account, until the agent there has loaded them. */
export interface AccountMove {
  /** The account as the person reads it. */
  readonly label: string;
  /** Something the person has to know about what was there before; `null` for nothing. */
  readonly note: string | null;
  /** The agent has the session on the new account. */
  settle(): void;
  /** It has not: both accounts' folders are as they were. */
  undo(): void;
}

/** An account a session can go on with, or is on. */
export interface AccountChoice {
  /** `null`: the agent's own login. */
  readonly account: string | null;
  readonly label: string;
  readonly current: boolean;
  /**
   * What is known of its allowance: `used-up` until `until` (epoch ms, `null` when nobody said), `left` when
   * it was seen with some, `unknown` when nothing was.
   */
  readonly allowance: 'left' | 'used-up' | 'unknown';
  readonly until: number | null;
  /** Every window somebody reported, as it stands now. */
  readonly windows: readonly QuotaWindowView[];
}

/** `agent` on another of its accounts, `null` for its own login. */
export function onAccountRef(agent: AgentRef, account: string | null): AgentRef {
  const { account: _previous, ...rest } = agent;
  return account === null ? rest : { ...rest, account };
}

/** The account a caller names: `default` is the agent's own login, which has no entry. */
export const accountNamed = (name: string): string | null => (name === FIRST_ACCOUNT ? null : name);

/**
 * The accounts of the agent of a session among `agents`, the session's own included. Empty when there is
 * nothing to choose: one account, or a bundled copy, which keeps one login.
 */
export function accountChoices(
  agents: readonly NewChatAgent[],
  agent: AgentRef,
  model: string | null,
  views: readonly QuotaProviderView[],
): AccountChoice[] {
  const all = accountStates(agents, agent, model, views);
  return all.length < 2 ? [] : all;
}

/** Every account of the agent among `agents`, also when there is one, with what is known of its allowance. */
export function accountStates(
  agents: readonly NewChatAgent[],
  agent: AgentRef,
  model: string | null,
  views: readonly QuotaProviderView[],
): AccountChoice[] {
  if ((agent.source ?? 'host') !== 'host') return [];
  const same = agents.filter((entry) => entry.id === agent.id && entry.source === 'host');
  return same.map((entry) => {
    const key = agentKey(entry.id, entry.account);
    const block = quotaBlockFor(views, key, model);
    const windows = views.filter((view) => view.agent === key).flatMap((view) => view.windows);
    const seen = windows.some(({ state }) => state === 'ok' || state === 'warning');
    return {
      account: entry.account ?? null,
      label: entry.label,
      current: entry.account === agent.account,
      allowance: block !== null ? 'used-up' : seen ? 'left' : 'unknown',
      until: block?.until ?? null,
      windows,
    };
  });
}

/** The account to offer when the session's own is used up: one with something left first, then an unknown one. */
export function accountToGoOnWith(choices: readonly AccountChoice[]): AccountChoice | null {
  const others = choices.filter(({ current }) => !current);
  return (
    others.find(({ allowance }) => allowance === 'left') ??
    others.find(({ allowance }) => allowance === 'unknown') ??
    null
  );
}

/** The window nearest its end, of those that hold for every model. */
function tightest(choice: AccountChoice): QuotaWindowView | null {
  return choice.windows
    .filter(({ usedPercent, extra, model }) => usedPercent !== null && !extra && model === undefined)
    .reduce<QuotaWindowView | null>(
      (most, window) => (most === null || window.usedPercent! > most.usedPercent! ? window : most),
      null,
    );
}

/** What is known of the allowance, for the line under an account's name. */
export function allowanceLine(choice: AccountChoice): string {
  if (choice.allowance === 'left') {
    const window = tightest(choice);
    if (window === null) return _('Has allowance left');
    const share = fmt(_('{percent} % used'), { percent: Math.round(window.usedPercent!) });
    return fmt(_('{limit}: {share}'), { limit: limitName(window.id), share });
  }
  if (choice.allowance === 'unknown') return _('Allowance not known');
  if (choice.until === null) return _('Allowance used up');
  const until = new Date(choice.until);
  return fmt(_('Allowance used up until {date}, {time}'), {
    date: dayAndMonth(until),
    time: `${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}`,
  });
}

/** What happens to the conversation. Said wherever the choice is made. */
export const accountConsequence = (): string =>
  _(
    'The conversation is copied to that account’s folder on this device, and what the agent sends goes to the provider under that account.',
  );

/** The question before a move that ends what runs in the background; `titles` as the strip shows them. */
export interface EndTasksQuestion {
  readonly heading: string;
  readonly body: string;
  readonly confirm: string;
}

/** So many are named; a dialog on a phone has no room for more. */
const NAMED_TASKS = 3;

export function endTasksQuestion(
  titles: readonly string[],
  change: 'account' | 'folder' = 'account',
): EndTasksQuestion {
  const named = titles.slice(0, NAMED_TASKS).map((title) => fmt(_('“{title}”'), { title }));
  const more = titles.length - named.length;
  return {
    heading: _('Work still runs in the background'),
    body: [
      change === 'folder'
        ? _('It ends when this chat changes its folder. The agent is told so with your next message.')
        : _('It ends when this chat changes its account. The agent is told so with your next message.'),
      [
        ...named,
        ...(more > 0 ? [fmt(_n('and {count} more', 'and {count} more', more), { count: more })] : []),
      ].join('\n'),
    ].join('\n\n'),
    confirm: _('End It and Change'),
  };
}

/** What the agent hears with the next message: it waits for a report that never comes. */
export const endedTasksNote = (titles: readonly string[]): string =>
  `[Note from Lotsman, not written by the person] This chat changed its account, and your process was started anew. What ran in the background ended with it, unfinished: ${titles.map((title) => JSON.stringify(title)).join(', ')}. No report of it will come. Start again what is still needed.`;

export const goOnWithLabel = (choice: AccountChoice): string =>
  fmt(_('Go On with {account}'), { account: choice.label });

/** The line in the transcript. The mark is what ends a limit banner of the account before (`noticeOnRecord`). */
export function accountEntry(
  at: string,
  sessionId: SessionId,
  account: string | null,
  label: string,
  note: string | null,
): TranscriptEntry {
  const text = fmt(_('This chat goes on with {account}.'), { account: label });
  return {
    kind: 'system',
    at,
    sessionId,
    text: note === null ? text : `${text} ${note}`,
    notice: { title: text, ...(note === null ? {} : { detail: note }), account: account ?? FIRST_ACCOUNT },
  };
}

/**
 * What "go on" sends. The refused message is in the agent's own conversation, so it is not sent a second time.
 * A plain message in the person's name, so the agent also learns why its work ended.
 */
export const continueAfterLimit = (): string =>
  _('You were stopped by a usage limit. This chat now runs on another account. Continue where you left off.');
