/**
 * The usage indicator's state: how much context is still free, the agent's rate limits, the session's
 * cost (ADR 0017). Pure folds and a decided view, no `gi://`, so both runtimes test them.
 *
 * **Two agents, one shape.** Both send the schema's `usage_update` with `used`, `size` and `cost`.
 * claude-agent-acp also sends its SDK's rate-limit info in `_meta["_claude/rateLimit"]`; opencode sends
 * no limit at all. A part the agent did not report is not drawn, so opencode's indicator simply has
 * no limit in it.
 *
 * **Why a fold and not "the last update".** Claude Code's `_meta` on a `usage_update` *patches* what
 * the client holds, key by key: a rate limit arrives once, on its own update or riding on the next
 * one, and the following updates (one per streamed message) do not repeat it. Taking the last update
 * whole would drop the limit the moment the next token count arrived. So each field is folded on its
 * own and only replaced by a newer value of the same field.
 *
 * **Reading `_claude/rateLimit` is one of the two places lotsman reads an agent's `_meta`** (guardrail
 * 4's amendment in ADR 0017; the other is `compaction.ts`). It is display only, never a gate, and narrowed field by field: anything
 * malformed or unknown is skipped, never an error.
 */

import { _, _n, fmt } from './i18n.ts';
import {
  quotaFromLimits,
  quotaFromRefusal,
  quotaFromStatus,
  quotaProviderOf,
  type QuotaNews,
} from './quota.ts';

/** A limit's state: under it, past a warning threshold, or at it. */
export type LimitStatus = 'allowed' | 'warning' | 'rejected';

export interface UsageLimit {
  /** The agent's own name for the window (`five_hour`, `seven_day`, `overage`, …). */
  readonly id: string;
  readonly status: LimitStatus | null;
  /** The fraction of the window used, usually 0–1; above 1 when usage ran past the cap. */
  readonly utilization: number | null;
  /** When the window resets, epoch seconds. */
  readonly resetsAt: number | null;
}

/** Claude's extra usage ("overage"): paid usage past the plan's limits. */
export interface UsageOverage {
  readonly status: LimitStatus | null;
  readonly resetsAt: number | null;
  /** Why extra usage is off, as the agent named it (`out_of_credits`, …); `null` when it is not. */
  readonly disabledReason: string | null;
  /** Requests are being paid from extra usage right now. */
  readonly inUse: boolean;
}

/** What one session's agent reported about that session. */
export interface SessionUsage {
  /** Tokens in context and the window size, as last reported. */
  readonly context: { readonly used: number; readonly size: number } | null;
  /** The session's cumulative cost. */
  readonly cost: { readonly amount: number; readonly currency: string } | null;
}

/** What an agent reported about the account's limits; shared by every chat on that agent. */
export interface UsageLimits {
  /** Whether requests go through at all: the status of the currently limiting window. */
  readonly status: LimitStatus | null;
  /** When the window behind `status` resets; past it, `status` says nothing about now. */
  readonly statusResetsAt: number | null;
  /** One entry per window, in the order first heard of; a newer report replaces its window. */
  readonly limits: readonly UsageLimit[];
  readonly overage: UsageOverage | null;
}

/** What the view is drawn from: a session's own usage and its agent's limits. */
export type UsageState = SessionUsage & UsageLimits;

export const NO_SESSION_USAGE: SessionUsage = { context: null, cost: null };

export const NO_LIMITS: UsageLimits = { status: null, statusResetsAt: null, limits: [], overage: null };

export const NO_USAGE: UsageState = { ...NO_SESSION_USAGE, ...NO_LIMITS };

/** The `_meta` key claude-agent-acp carries its SDK's `SDKRateLimitInfo` under. */
export const CLAUDE_RATE_LIMIT_KEY = '_claude/rateLimit';

type Loose = Readonly<Record<string, unknown>>;

function record(value: unknown): Loose | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Loose) : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function limitStatus(value: unknown): LimitStatus | null {
  if (value === 'allowed') return 'allowed';
  if (value === 'allowed_warning') return 'warning';
  if (value === 'rejected') return 'rejected';
  return null;
}

/** A newer report of a window replaces only the fields it carries; a missing field keeps the old one. */
function putLimit(limits: readonly UsageLimit[], next: UsageLimit): readonly UsageLimit[] {
  const at = limits.findIndex((limit) => limit.id === next.id);
  if (at === -1) return [...limits, next];
  const old = limits[at] as UsageLimit;
  const merged: UsageLimit = {
    id: next.id,
    status: next.status ?? old.status,
    utilization: next.utilization ?? old.utilization,
    resetsAt: next.resetsAt ?? old.resetsAt,
  };
  return limits.map((limit, index) => (index === at ? merged : limit));
}

/**
 * Fold `_claude/rateLimit` (the SDK's `SDKRateLimitInfo`) into the limit fields.
 *
 * The top-level `status`/`utilization`/`resetsAt` describe the window named by `rateLimitType`, so
 * they become that window's entry. `unifiedWindows` (every window on every observation) is newer and
 * not in the SDK's public type; it is read when present and ignored when not.
 */
function foldRateLimit(state: UsageLimits, info: Loose): UsageLimits {
  let { limits, status, statusResetsAt, overage } = state;
  const top = limitStatus(info['status']);
  if (top !== null) {
    status = top;
    statusResetsAt = count(info['resetsAt']);
  }
  const type = text(info['rateLimitType']);
  if (type !== null) {
    limits = putLimit(limits, {
      id: type,
      status: top,
      utilization: count(info['utilization']),
      resetsAt: count(info['resetsAt']),
    });
  }
  const windows = record(info['unifiedWindows']);
  if (windows !== null) {
    for (const [id, raw] of Object.entries(windows)) {
      const window = record(raw);
      if (window === null) continue;
      limits = putLimit(limits, {
        id,
        status: limitStatus(window['status']),
        utilization: count(window['utilization']),
        resetsAt: count(window['resetsAt']),
      });
    }
  }
  const overageStatus = limitStatus(info['overageStatus']);
  const reason = text(info['overageDisabledReason']);
  const inUse = info['isUsingOverage'] === true || info['overageInUse'] === true;
  if (overageStatus !== null || reason !== null || inUse || 'isUsingOverage' in info) {
    overage = {
      status: overageStatus ?? overage?.status ?? null,
      resetsAt: count(info['overageResetsAt']) ?? overage?.resetsAt ?? null,
      disabledReason: reason,
      inUse,
    };
  }
  return { limits, status, statusResetsAt, overage };
}

/**
 * One `usage_update` (`@lotsman/acp`'s `UsageUpdate`, read as untyped bytes), folded into a session's
 * usage. Returns `state` itself when nothing in the update was usable, so a caller can skip a redraw.
 */
export function foldUsage(state: SessionUsage, update: Loose): SessionUsage {
  let next = state;
  const used = count(update['used']);
  const size = count(update['size']);
  // claude-agent-acp starts from a 1M placeholder (`DEFAULT_CONTEXT_WINDOW`) and asks Claude Code for
  // the real window (`getContextUsage().rawMaxTokens`) right after `session/new`; that answer usually
  // arrives about half a second later, before the first result, so the placeholder is rarely drawn.
  // Lotsman shows what the agent says either way. The agent never reports its auto-compact point: that
  // is lotsman's own setting (`context-limit.ts`), handed to `usageView` as `compactAt`.
  // A window of 0 would make every share a division by zero; it says nothing a person could read.
  if (used !== null && size !== null && size > 0) {
    if (next.context?.used !== used || next.context.size !== size)
      next = { ...next, context: { used, size } };
  }
  const cost = record(update['cost']);
  const amount = cost === null ? null : cost['amount'];
  if (typeof amount === 'number' && Number.isFinite(amount)) {
    const currency = text(cost?.['currency']) ?? '';
    if (next.cost?.amount !== amount || next.cost.currency !== currency) {
      next = { ...next, cost: { amount, currency } };
    }
  }
  return next;
}

/**
 * The rate limit a `usage_update` carries in `_meta`, folded into the agent's limits. Returns `state`
 * itself when the update carries none.
 */
export function foldLimits(state: UsageLimits, update: Loose): UsageLimits {
  const info = record(record(update['_meta'])?.[CLAUDE_RATE_LIMIT_KEY]);
  return info === null ? state : foldRateLimit(state, info);
}

/**
 * The limits each agent last reported, one store for a whole window.
 *
 * **Why the window and not the chat.** Each chat runs its own agent process (ADR 0015), but a limit
 * belongs to the account the agent is logged in to: a refusal Claude reported in one chat holds in
 * every other chat on that agent, including one whose process has not heard of it yet. So the chats
 * share this store, keyed by the agent's id, and each redraws when its agent's entry changes.
 */
export class LimitMemory {
  readonly #byAgent = new Map<string, UsageLimits>();
  readonly #listeners = new Set<(agentId: string) => void>();
  /**
   * The `at` of every limit banner that is settled: closed by the person, or answered with another model.
   * Kept for the window, because a retired chat rebuilds its banner from the record (`noticeOnRecord`).
   */
  readonly settled = new Set<string>();
  /** Agents that send `quota/status_update`, which says more than `_claude/rateLimit` and replaces it. */
  readonly #reporting = new Set<string>();
  readonly #onQuota: (news: QuotaNews) => void;

  /** `onQuota` hears what an app may remember past this process (ADR 0046); the indicator does not need it. */
  constructor(onQuota: (news: QuotaNews) => void = () => {}) {
    this.#onQuota = onQuota;
  }

  recall(agentId: string): UsageLimits {
    return this.#byAgent.get(agentId) ?? NO_LIMITS;
  }

  /** Fold an update's rate limit in; listeners hear only of a change. */
  take(agentId: string, update: Loose): void {
    const before = this.recall(agentId);
    const after = foldLimits(before, update);
    if (after !== before && !this.#reporting.has(agentId)) {
      const report = quotaFromLimits(agentId, after, Date.now());
      if (report.windows.length > 0) this.#onQuota({ kind: 'report', report });
    }
    // `foldRateLimit` builds a new object for every report; a report that repeats what is known is no change.
    if (after === before || JSON.stringify(after) === JSON.stringify(before)) return;
    this.#byAgent.set(agentId, after);
    this.#notify(agentId);
  }

  /** Forget an agent's limits: its login changed, so they may be another account's. */
  forget(agentId: string): void {
    this.#reporting.delete(agentId);
    this.#onQuota({ kind: 'forget', agent: agentId });
    if (!this.#byAgent.delete(agentId)) return;
    this.#notify(agentId);
  }

  /** A `quota/status_update` of the agent (ACP, unstable). Anything else in `params` is ignored. */
  takeStatus(agentId: string, params: unknown): void {
    const report = quotaFromStatus(agentId, params, Date.now());
    if (report === null) return;
    this.#reporting.add(agentId);
    // An empty snapshot means "no data", not "nothing used": it must not replace figures.
    if (report.windows.length > 0) this.#onQuota({ kind: 'report', report });
  }

  /** The provider of `model` refused a turn because its allowance is used up. */
  refused(agentId: string, model: string | null, retryAfterSeconds: number | null): void {
    const report = quotaFromRefusal(agentId, model, retryAfterSeconds, Date.now());
    this.#onQuota({ kind: 'report', report });
  }

  /** The provider of `model` answered a turn, so an earlier refusal is over. */
  answered(agentId: string, model: string | null): void {
    this.#onQuota({ kind: 'answered', agent: agentId, provider: quotaProviderOf(agentId, model) });
  }

  /** Hear of every change; the returned function stops it. */
  subscribe(listener: (agentId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(agentId: string): void {
    for (const listener of this.#listeners) listener(agentId);
  }
}

// ─── the view ────────────────────────────────────────────────────────────────────────────────

export type UsageSeverity = 'normal' | 'warning' | 'error';

export interface UsageRow {
  /**
   * What the row measures; a context bar shows what is free, a limit bar what is used. `window` is the
   * model's whole context window, listed on its own only when a context limit ends the room earlier.
   */
  readonly kind: 'context' | 'window' | 'limit' | 'extra' | 'cost';
  readonly label: string;
  readonly value: string;
  /** A second line: when a limit resets, why extra usage is off. */
  readonly detail: string | null;
  readonly severity: UsageSeverity;
  /** What a level bar shows for this row, 0–1, or `null` for none. */
  readonly level: number | null;
}

export interface UsageView {
  /** False until the agent reported anything; the indicator is then hidden. */
  readonly visible: boolean;
  /** The worst of everything below: drives the indicator's warning or error styling. */
  readonly severity: UsageSeverity;
  /** The share of the context window still free, 0–1, for the level bar; `null` when unreported. */
  readonly contextFree: number | null;
  /** "62 % free" — of the window, or of the room before auto-compact under a context limit. */
  readonly context: string | null;
  /** How many tokens of it are in use; `null` when unreported. Absent from an older host. */
  readonly contextUsed?: number | null;
  /** The context window the agent last reported, in tokens; `null` when unreported. */
  readonly contextSize: number | null;
  /** The context limit the shares are measured against, when one is in effect and below the window. */
  readonly compactAt: number | null;
  readonly contextSeverity: UsageSeverity;
  /** The most relevant limit, "5 h: 40 %, resets 07:00". */
  readonly limit: string | null;
  readonly limitSeverity: UsageSeverity;
  /** "0.42 USD". */
  readonly cost: string | null;
  /** Everything, one row each, for the popover. */
  readonly rows: readonly UsageRow[];
  /** The whole indicator in one sentence, for a screen reader and the tooltip. */
  readonly description: string;
  /**
   * When this view goes stale (epoch ms): the next reset time still ahead. A window past its reset is
   * left out and a refusal past it is over, so the surface redraws then. `null` when nothing resets.
   */
  readonly refreshAt: number | null;
}

/** Below this share of free context the indicator warns: compaction or a new chat is close. */
export const CONTEXT_FREE_WARNING = 0.2;
/** At or above this utilization a limit warns even if the agent still says `allowed`. */
export const LIMIT_WARNING_UTILIZATION = 0.8;

const RANK: Readonly<Record<UsageSeverity, number>> = { normal: 0, warning: 1, error: 2 };

function worst(...all: UsageSeverity[]): UsageSeverity {
  return all.reduce<UsageSeverity>((a, b) => (RANK[b] > RANK[a] ? b : a), 'normal');
}

/** A token count a person can read at a glance: `950`, `8.5k`, `120k`, `1.2M`. Fixed English digits. */
export function shortTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 10_000) return `${trimZero((n / 1000).toFixed(1))}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${trimZero((n / 1_000_000).toFixed(1))}M`;
}

function trimZero(digits: string): string {
  return digits.endsWith('.0') ? digits.slice(0, -2) : digits;
}

/**
 * A cost for the indicator: two decimals, and `<0.01` rather than `0.00` for a charge too small for
 * them (a free model reports `0` and must not look like one that rounded away). The transcript keeps
 * four (`usage.ts`); a glance needs cents.
 */
export function shortCost(cost: { readonly amount: number; readonly currency: string }): string {
  const { amount, currency } = cost;
  const printed =
    amount !== 0 && Math.abs(amount) < 0.005 ? (amount > 0 ? '<0.01' : '>-0.01') : amount.toFixed(2);
  return currency ? `${printed} ${currency}` : printed;
}

/** The short name a window has in the one-line indicator. */
function shortLimitName(id: string): string {
  switch (id) {
    case 'five_hour':
      return _('5 h');
    case 'seven_day':
      return _('7 d');
    case 'seven_day_opus':
      return _('7 d Opus');
    case 'seven_day_sonnet':
      return _('7 d Sonnet');
    case 'seven_day_overage_included':
      return _('7 d incl. extra');
    case 'overage':
      return _('Extra usage');
    default:
      return id;
  }
}

/** The name a window has in the popover. */
export function limitName(id: string): string {
  switch (id) {
    case 'five_hour':
      return _('5-hour limit');
    case 'seven_day':
      return _('Weekly limit');
    case 'seven_day_opus':
      return _('Weekly limit, Opus');
    case 'seven_day_sonnet':
      return _('Weekly limit, Sonnet');
    case 'seven_day_overage_included':
      return _('Weekly limit incl. extra usage');
    case 'overage':
      return _('Extra usage');
    case 'plan':
      return _('Plan usage');
    case 'refusal':
      return _('The limit that refused the last turn');
    default: {
      const family = /^seven_day_([a-z])([a-z]*)$/.exec(id);
      return family
        ? fmt(_('Weekly limit, {model}'), { model: `${family[1]!.toUpperCase()}${family[2]!}` })
        : id;
    }
  }
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * When a window resets, from `now`: the clock time within a day, else in how many days. Local time,
 * because "07:00" is a promise about the person's own clock.
 */
export function resetPhrase(resetsAt: number, now: Date): string {
  const at = new Date(resetsAt * 1000);
  const hours = (at.getTime() - now.getTime()) / 3_600_000;
  if (hours < 24) return fmt(_('resets {time}'), { time: `${pad(at.getHours())}:${pad(at.getMinutes())}` });
  const days = Math.round(hours / 24);
  return fmt(_n('resets in {n} day', 'resets in {n} days', days), { n: days });
}

function percent(fraction: number): number {
  return Math.round(fraction * 100);
}

function limitSeverity(limit: UsageLimit): UsageSeverity {
  if (limit.status === 'rejected') return 'error';
  if (limit.status === 'warning') return 'warning';
  if (limit.utilization !== null && limit.utilization >= LIMIT_WARNING_UTILIZATION) return 'warning';
  return 'normal';
}

/** A window whose reset time has passed says nothing about now; it is left out until reported again. */
function current(limit: UsageLimit, now: Date): boolean {
  return limit.resetsAt === null || limit.resetsAt * 1000 > now.getTime();
}

/** The earliest reset time still ahead of `now`, in epoch ms; see `UsageView.refreshAt`. */
function nextReset(state: UsageLimits, now: Date): number | null {
  const times = [
    state.statusResetsAt,
    state.overage?.resetsAt ?? null,
    ...state.limits.map((limit) => limit.resetsAt),
  ];
  let next: number | null = null;
  for (const seconds of times) {
    if (seconds === null) continue;
    const ms = seconds * 1000;
    if (ms > now.getTime() && (next === null || ms < next)) next = ms;
  }
  return next;
}

function overageReason(reason: string): string {
  if (reason === 'out_of_credits') return _('out of credits');
  return _('not available');
}

/**
 * The tokens the free share is measured against: the context limit when it ends the room before the
 * window does, else the window. A limit at or above the window changes nothing, so it is not drawn.
 */
export function effectiveContextSize(size: number, compactAt: number | null): number {
  return compactAt !== null && compactAt > 0 && compactAt < size ? compactAt : size;
}

/**
 * What the indicator draws. Every sentence is decided here, so the widget only places it.
 *
 * The headline limit is the worst one, then the fullest one: the limit a person is about to hit is
 * the one worth the room on a 360 px line.
 *
 * `compactAt` is the context limit the chat's process runs with (`contextLimitOf`), `null` for the
 * agent's default. Below the window it is where the room ends: the agent compacts there, so "free" is
 * measured to it, and the popover lists the window as a second row.
 */
export function usageView(state: UsageState, now: Date, compactAt: number | null = null): UsageView {
  const rows: UsageRow[] = [];
  // A refusal whose window has reset is over: the next request would go through.
  const status =
    state.statusResetsAt !== null && state.statusResetsAt * 1000 <= now.getTime() ? null : state.status;
  let contextFree: number | null = null;
  let context: string | null = null;
  let contextSeverity: UsageSeverity = 'normal';
  let contextSize: number | null = null;
  let limitedAt: number | null = null;
  if (state.context !== null) {
    const { used, size } = state.context;
    contextSize = size;
    const room = effectiveContextSize(size, compactAt);
    limitedAt = room < size ? room : null;
    const free = Math.max(0, room - used);
    contextFree = Math.min(1, free / room);
    // Rounded down: overstating the room left is the one error that costs the person something.
    const freePercent = Math.floor(contextFree * 100);
    // The same short phrase under a limit too: this line shares one row with the bar and the cost on a
    // 360 px phone, and a longer phrase widened the whole window past the screen. The sheet's first row
    // says what the share is measured against ("Until auto-compact").
    context = fmt(_('{percent} % free'), { percent: freePercent });
    contextSeverity = contextFree < CONTEXT_FREE_WARNING ? 'warning' : 'normal';
    rows.push({
      kind: 'context',
      label: limitedAt === null ? _('Context') : _('Until auto-compact'),
      value: fmt(_('{free} of {size} free'), { free: shortTokens(free), size: shortTokens(room) }),
      detail: fmt(_('{used} tokens in use'), { used: shortTokens(used) }),
      severity: contextSeverity,
      level: contextFree,
    });
    if (limitedAt !== null) {
      rows.push({
        kind: 'window',
        label: _('Context window'),
        value: fmt(_('{size} tokens'), { size: shortTokens(size) }),
        detail: fmt(_('Auto-compact at {limit}, set in Preferences'), { limit: shortTokens(limitedAt) }),
        severity: 'normal',
        level: null,
      });
    }
  }

  const limits = state.limits.filter((limit) => current(limit, now));
  let headline: UsageLimit | null = null;
  for (const limit of limits) {
    const severity = limitSeverity(limit);
    rows.push({
      kind: 'limit',
      label: limitName(limit.id),
      value:
        limit.utilization === null
          ? limit.status === 'rejected'
            ? _('reached')
            : _('no figure')
          : fmt(_('{percent} % used'), { percent: percent(limit.utilization) }),
      detail: limit.resetsAt === null ? null : resetPhrase(limit.resetsAt, now),
      severity,
      level: limit.utilization === null ? null : Math.min(1, limit.utilization),
    });
    if (
      headline === null ||
      RANK[severity] > RANK[limitSeverity(headline)] ||
      (RANK[severity] === RANK[limitSeverity(headline)] &&
        (limit.utilization ?? 0) > (headline.utilization ?? 0))
    ) {
      headline = limit;
    }
  }

  let overageSeverity: UsageSeverity = 'normal';
  if (state.overage !== null) {
    const { overage } = state;
    // Extra usage that is off is only an error when it is what the person needs: a limit is reached.
    const blocked =
      (overage.inUse && overage.status === 'rejected') ||
      (overage.disabledReason === 'out_of_credits' && status === 'rejected');
    overageSeverity = blocked ? 'error' : overage.status === 'warning' ? 'warning' : 'normal';
    if (overage.disabledReason !== null || overage.inUse || overage.status !== null) {
      rows.push({
        kind: 'extra',
        label: _('Extra usage'),
        value:
          overage.disabledReason !== null
            ? overageReason(overage.disabledReason)
            : overage.inUse
              ? _('in use')
              : _('available'),
        detail:
          overage.resetsAt !== null && overage.resetsAt * 1000 > now.getTime()
            ? resetPhrase(overage.resetsAt, now)
            : null,
        severity: overageSeverity,
        level: null,
      });
    }
  }

  let limit: string | null = null;
  let headlineSeverity: UsageSeverity = 'normal';
  if (headline !== null) {
    headlineSeverity = limitSeverity(headline);
    const name = shortLimitName(headline.id);
    const share =
      headline.utilization === null
        ? headline.status === 'rejected'
          ? _('reached')
          : null
        : fmt(_('{percent} %'), { percent: percent(headline.utilization) });
    const head = share === null ? name : fmt(_('{limit}: {share}'), { limit: name, share });
    limit =
      headline.resetsAt === null
        ? head
        : fmt(_('{limit}, {reset}'), { limit: head, reset: resetPhrase(headline.resetsAt, now) });
  }
  // The top-level status says whether requests go through; a rejected window alone does not.
  const statusSeverity: UsageSeverity =
    status === 'rejected' ? 'error' : status === 'warning' ? 'warning' : 'normal';
  const limitPart = worst(
    statusSeverity,
    overageSeverity,
    headlineSeverity === 'error' && status !== 'rejected' ? 'warning' : headlineSeverity,
  );
  if (limit === null && limitPart === 'error') limit = _('Limit reached');

  const cost = state.cost === null ? null : shortCost(state.cost);
  if (state.cost !== null) {
    rows.push({
      kind: 'cost',
      label: _('Session cost'),
      value: shortCost(state.cost),
      detail: null,
      severity: 'normal',
      level: null,
    });
  }

  const parts: string[] = [];
  if (context !== null) parts.push(fmt(_('context {free}'), { free: context }));
  if (limit !== null) parts.push(limit);
  if (cost !== null) parts.push(cost);
  return {
    visible: rows.length > 0,
    severity: worst(contextSeverity, limitPart),
    contextFree,
    context,
    contextUsed: state.context?.used ?? null,
    contextSize,
    compactAt: limitedAt,
    contextSeverity,
    limit,
    limitSeverity: limitPart,
    cost,
    rows,
    description: parts.join(', '),
    refreshAt: nextReset(state, now),
  };
}

/** Nothing reported yet: the indicator is hidden. A literal, so no lookup runs at module load. */
export const NO_USAGE_VIEW: UsageView = {
  visible: false,
  severity: 'normal',
  contextFree: null,
  context: null,
  contextUsed: null,
  contextSize: null,
  compactAt: null,
  contextSeverity: 'normal',
  limit: null,
  limitSeverity: 'normal',
  cost: null,
  rows: [],
  description: '',
  refreshAt: null,
};
