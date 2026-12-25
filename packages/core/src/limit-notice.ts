/**
 * A provider refusal the person can wait out or route around, shown as a banner over the composer
 * instead of a modal.
 *
 * **Why not the failure dialog.** A rate limit (`'rate-limit'`) or a provider turning the model down
 * (`'model'`) asks for no decision: the person may wait, pick another model, or just send again. As
 * a modal it came back on every refused turn of a session and stayed up after the model had already
 * been changed. Modal stays only what forces a decision first (a login, a reattach refusal).
 *
 * **One per session, and a repeat updates it.** `AgentSession` keeps at most one notice per session
 * id; a second refusal replaces it with a fresh `at`, so a surface that dismissed the first shows the
 * second. It goes when the person changes the model, when a turn ends normally, or when the limit the
 * provider named is over (`until`, display only — nothing waits on it or retries because of it).
 */

import type { FailureKind } from './failure.ts';
import { failureNotice } from './failure.ts';
import { _ } from './i18n.ts';
import { FREE_MODELS_NOT_USED } from './model-policy.ts';

/** What becomes a banner rather than a dialog. `'refusal'` is the model's own, by `stopReason`, no failure. */
export type LimitNoticeKind = 'rate-limit' | 'model' | 'refusal';

export interface LimitNotice {
  readonly kind: LimitNoticeKind;
  readonly heading: string;
  /** Lotsman's fixed sentence, plus for a rate limit the end time from the attachment's message. */
  readonly body: string;
  /** When this refusal happened (ISO). A repeat has a new one, which is what undoes a dismissal. */
  readonly at: string;
  /** When the provider said the limit ends (ISO), or `null` when it named no time. */
  readonly until: string | null;
  /** A plan's allowance is used up: another account may have some left (ADR 0056). */
  readonly usage?: true;
  /** A free model refused: a provider of the person's own is a way on, so a surface offers to connect one. */
  readonly free?: true;
}

/** Whether a failure of `kind` is a banner, not a dialog. */
export function isLimitNoticeKind(kind: FailureKind): kind is Exclude<LimitNoticeKind, 'refusal'> {
  return kind === 'rate-limit' || kind === 'model';
}

/**
 * The banner for a refusal at `at`; `retryAfterSeconds` from the provider, `null` when absent. `usage`: a plan's
 * allowance is used up, rather than a short limit on requests.
 */
export function limitNotice(
  kind: LimitNoticeKind,
  message: string,
  at: string,
  retryAfterSeconds: number | null,
  usage = false,
): LimitNotice {
  if (kind === 'refusal') {
    return {
      kind,
      heading: _('The model declined this message'),
      body: _('Choose another model and send it again.'),
      at,
      until: null,
    };
  }
  const notice = failureNotice(kind);
  const heading = usage ? _('Usage limit reached') : (notice?.heading ?? '');
  // "This is temporary" is no answer to a monthly allowance. The agent's own reason is in the conversation,
  // on the failed turn's row right above the banner.
  const base = usage ? _('Choose another model to go on now.') : (notice?.body ?? '');
  const until =
    retryAfterSeconds === null ? null : new Date(Date.parse(at) + retryAfterSeconds * 1000).toISOString();
  return {
    kind,
    heading,
    body: kind === 'rate-limit' && message ? `${base} ${message}` : base,
    at,
    until,
    ...(usage ? { usage: true as const } : {}),
  };
}

/**
 * The banner for a free model that refused. `rate-limit`: the limit all of them share. `model`: this one does
 * not answer, which is how one that is gone looks (`isProviderError`).
 */
export function freeModelNotice(
  kind: 'rate-limit' | 'model',
  at: string,
  until: string | null = null,
): LimitNotice {
  const limit = kind === 'rate-limit';
  return {
    kind,
    heading: limit ? _('The limit of the free models is reached') : _('This free model does not answer'),
    body: limit
      ? _(
          'Without an account they answer only so many messages, and the other free models may refuse now, too. ' +
            'Connect a provider of your own to go on, or try again later.',
        )
      : _('Free models come and go. Choose another one, or connect a provider of your own.'),
    at,
    until,
    free: true,
  };
}

/** The same banner where free models may not be used at all: "later" or "another one" would be no way on. */
export function withoutFreeModels(notice: LimitNotice): LimitNotice {
  if (notice.free !== true) return notice;
  return { ...notice, heading: _('The free models do not answer here'), body: _(FREE_MODELS_NOT_USED) };
}

/** Whether `notice` is due on screen: not dismissed in this form, and its limit not over at `nowMs`. */
export function limitNoticeDue(
  notice: LimitNotice | null,
  dismissed: ReadonlySet<string>,
  nowMs: number,
): boolean {
  if (notice === null) return false;
  // Every closed refusal's `at`: switching away and back keeps it closed; a repeat has a new `at`.
  if (dismissed.has(notice.at)) return false;
  return notice.until === null || Date.parse(notice.until) > nowMs;
}
