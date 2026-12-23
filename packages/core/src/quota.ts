/**
 * How much of a provider's allowance is left, for an agent that chooses where to start work (ADR 0046).
 *
 * Pure: reports in, one answer out. A report is what one source said at one moment, in figures and times
 * only. The host stores them; `quotaView` merges them at read time, so nothing here has to be told when a
 * window resets.
 *
 * **Unknown is said, never guessed.** A provider nobody reported on, and a window whose reset has passed,
 * are `unknown`: neither free nor full.
 */

import { agentOfKey } from './agents/accounts.ts';
import { isFreeModel } from './free-models.ts';
import type { UsageLimits } from './usage-state.ts';

export type QuotaState = 'ok' | 'warning' | 'used-up' | 'unavailable' | 'unknown';

/**
 * Where figures came from: the agent's `quota/status_update`, its `_claude/rateLimit`, opencode's own
 * `usage/limits` route, or a turn the provider refused.
 */
export type QuotaSource = 'agent-status' | 'rate-limit' | 'usage-limits' | 'refusal';

export interface QuotaWindow {
  readonly id: string;
  readonly label: string;
  /** Percent of the window used; above 100 when usage ran past it. `null`: no figure. */
  readonly usedPercent: number | null;
  /** Epoch ms. */
  readonly resetsAt: number | null;
  readonly state: QuotaState;
  /** The model family this window is about (`opus`); absent: every model of the provider. */
  readonly model?: string;
  /** Paid usage past the plan. Used up, it blocks nothing on its own. */
  readonly extra?: true;
}

/** What one source said about one provider at one moment. */
export interface QuotaReport {
  /** The agent and its account (`agentKey`): each login has an allowance of its own. */
  readonly agent: string;
  readonly provider: string;
  readonly source: QuotaSource;
  /** Epoch ms. */
  readonly observedAt: number;
  readonly windows: readonly QuotaWindow[];
}

/** What a session learned, for the host to store. */
export type QuotaNews =
  | { readonly kind: 'report'; readonly report: QuotaReport }
  /** A turn on this provider was answered: a refusal remembered for it is over. */
  | { readonly kind: 'answered'; readonly agent: string; readonly provider: string }
  /** The agent's login changed: its figures may be another account's. */
  | { readonly kind: 'forget'; readonly agent: string };

/** From here on a window warns even when the source does not. */
const WARNING_PERCENT = 80;
/** Whatever named no end is believed this long: a refusal, and a figure without a reset time. */
export const WITHOUT_END_MS = 24 * 60 * 60 * 1000;

export const CLAUDE_PROVIDER = 'anthropic';
export const OPENCODE_GO_PROVIDER = 'opencode-go';

/**
 * Who bills `model` on `agent`: the part before the slash of `opencode-go/…`. A free model has an
 * allowance of its own, so it is a provider of its own here: a used-up plan says nothing about it.
 */
export function quotaProviderOf(agent: string, model: string | null): string {
  if (agentOfKey(agent) === 'claude') return CLAUDE_PROVIDER;
  const slash = model?.indexOf('/') ?? -1;
  if (model === null || slash <= 0) return agent;
  const provider = model.slice(0, slash);
  if (!SAFE_NAME.test(provider)) return agent;
  return isFreeModel(model) ? `${provider} (free models)` : provider;
}

/**
 * Names come from an agent and end up in front of another session's model, so only a short token passes;
 * labels are Lotsman's own words (`labelOf`), never the agent's.
 */
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_PROVIDER = /^[A-Za-z0-9_.-]{1,64}( \(free models\))?$/;
const MAX_WINDOWS = 32;
/** A reset further away than this is not believed: no allowance runs longer than a year. */
const MAX_AHEAD_MS = 400 * 24 * 60 * 60 * 1000;
/** A stored report from further in the future than this is not believed: clocks differ by less. */
const CLOCK_SKEW_MS = 60 * 60 * 1000;

type Loose = Readonly<Record<string, unknown>>;

function record(value: unknown): Loose | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Loose) : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function name(value: unknown): string | null {
  return typeof value === 'string' && SAFE_NAME.test(value) ? value : null;
}

/** An agent as a report names it: its id, and which of its accounts (`agentKey`). */
function agentName(value: unknown): string | null {
  const [id, account, ...more] = typeof value === 'string' ? value.split('@') : [];
  if (name(id) === null || more.length > 0 || (account !== undefined && name(account) === null)) return null;
  return value as string;
}

/** A reset time (epoch ms) that can be true for something seen at `observedAt`, else `null`. */
function resetTime(ms: number | null, observedAt: number): number | null {
  return ms !== null && ms >= 0 && ms <= observedAt + MAX_AHEAD_MS ? ms : null;
}

function isoTime(value: unknown): number | null {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

function stateFrom(percent: number | null): QuotaState {
  if (percent === null) return 'unknown';
  return percent >= 100 ? 'used-up' : percent >= WARNING_PERCENT ? 'warning' : 'ok';
}

/** `seven_day_opus` limits one model family; the other names limit the account. */
function modelOfWindow(id: string): { model: string } | null {
  const family = /^seven_day_(.+)$/.exec(id)?.[1];
  return family && family !== 'overage_included' ? { model: family } : null;
}

const LABELS: Readonly<Record<string, string>> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  seven_day_overage_included: 'Weekly limit (extra usage included)',
  overage: 'Extra usage',
  plan: 'Plan usage',
  rolling: 'Rolling limit',
  weekly: 'Weekly limit',
  monthly: 'Monthly limit',
  refusal: 'The limit that refused the last turn',
};

const MODEL_FAMILIES: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable'];

/** Lotsman's own words for a window, or `null` for one it does not know: that one is left out. */
function labelOf(id: string): string | null {
  if (Object.hasOwn(LABELS, id)) return LABELS[id] ?? null;
  const family = modelOfWindow(id)?.model;
  return family !== undefined && MODEL_FAMILIES.includes(family) ? `Weekly limit, ${family}` : null;
}

/**
 * ACP's `quota/status` answer or `quota/status_update` (unstable; claude-agent-acp 0.119.2 sends it to
 * every client). `null` when it is no such snapshot. Amounts of money are left out: a percentage answers
 * the question, and a sum is nobody's business in another agent's context.
 */
export function quotaFromStatus(agent: string, params: unknown, observedAt: number): QuotaReport | null {
  const pools = record(params)?.['pools'];
  if (!Array.isArray(pools)) return null;
  const windows: QuotaWindow[] = [];
  for (const raw of pools) {
    const pool = record(raw);
    const poolId = name(pool?.['poolId']);
    if (!pool || !poolId) continue;
    const poolState = text(pool['state']);
    const extra = poolId === 'extra_usage' ? ({ extra: true } as const) : {};
    const model = modelOfWindow(poolId) ?? {};
    const poolWindow = idOf(poolId, null);
    const poolLabel = labelOf(poolWindow);
    const meters = Array.isArray(pool['meters']) ? pool['meters'].map(record) : [];
    if (meters.length === 0 || (poolState !== null && !['available', 'exhausted'].includes(poolState))) {
      // The schema: an unknown pool state is to be read as `unavailable`.
      const state =
        poolState === null || poolState === 'available'
          ? 'unknown'
          : poolState === 'exhausted'
            ? 'used-up'
            : 'unavailable';
      if (poolLabel === null) continue;
      windows.push({
        id: poolWindow,
        label: poolLabel,
        usedPercent: null,
        resetsAt: null,
        state,
        ...model,
        ...extra,
      });
      continue;
    }
    const own: QuotaWindow[] = [];
    for (const meter of meters) {
      const meterId = name(meter?.['meterId']);
      if (!meter || !meterId) continue;
      const id = idOf(poolId, meterId);
      const label = labelOf(id);
      if (label === null) continue;
      const usedPercent = number(meter['usedPercent']);
      const status = meter['status'];
      const state =
        status === 'exceeded'
          ? 'used-up'
          : status === 'warning'
            ? 'warning'
            : status === 'ok' && usedPercent === null
              ? 'ok'
              : stateFrom(usedPercent);
      own.push({
        id,
        label,
        usedPercent,
        resetsAt: resetTime(isoTime(meter['resetsAt']), observedAt),
        state,
        ...model,
        ...extra,
      });
    }
    // A pool can be exhausted with no meter at its end (`out_of_credits` at 62 %): the pool has the last word.
    if (poolState === 'exhausted' && poolLabel !== null && !own.some(({ state }) => state === 'used-up')) {
      const same = own.findIndex(({ id }) => id === poolWindow);
      if (same >= 0) own[same] = { ...own[same]!, state: 'used-up' };
      else
        own.push({
          id: poolWindow,
          label: poolLabel,
          usedPercent: null,
          resetsAt: null,
          state: 'used-up',
          ...model,
          ...extra,
        });
    }
    windows.push(...own);
  }
  return {
    agent,
    provider: quotaProviderOf(agent, null),
    source: 'agent-status',
    observedAt,
    windows: windows.slice(0, MAX_WINDOWS),
  };
}

/** One id for one window in both of Claude's sources, so the newer report replaces the older. */
function idOf(poolId: string, meterId: string | null): string {
  if (poolId === 'extra_usage') return 'overage';
  return poolId === 'plan' && meterId !== null ? meterId : poolId;
}

/** The limits folded from `_claude/rateLimit` (`usage-state.ts`), for an adapter without `quota/status`. */
export function quotaFromLimits(agent: string, limits: UsageLimits, observedAt: number): QuotaReport {
  const windows = limits.limits.flatMap((limit): QuotaWindow[] => {
    const label = labelOf(limit.id);
    if (label === null) return [];
    const usedPercent = limit.utilization === null ? null : Math.round(limit.utilization * 1000) / 10;
    const state: QuotaState =
      limit.status === 'rejected'
        ? 'used-up'
        : limit.status === 'warning'
          ? 'warning'
          : limit.status === 'allowed' && usedPercent === null
            ? 'ok'
            : stateFrom(usedPercent);
    const model = modelOfWindow(limit.id);
    return [
      {
        id: limit.id,
        label,
        usedPercent,
        resetsAt: resetTime(limit.resetsAt === null ? null : limit.resetsAt * 1000, observedAt),
        state,
        ...model,
        ...(limit.id === 'overage' ? { extra: true as const } : {}),
      },
    ];
  });
  return {
    agent,
    provider: quotaProviderOf(agent, null),
    source: 'rate-limit',
    observedAt,
    windows: windows.slice(0, MAX_WINDOWS),
  };
}

const GO_WINDOWS = ['rolling', 'weekly', 'monthly'] as const;

const OPENCODE_WHY = {
  'no-sign-in': 'opencode has no OpenCode Console sign-in to read them with; a login by API key shows none',
  'no-go': 'opencode reported no OpenCode Go allowance for its login',
  shape: 'opencode answered in a shape Lotsman does not know',
  'no-answer': 'opencode did not answer; versions before 2.6 may not know the question',
  'not-installed': 'opencode is not installed here',
  busy: 'another session is still asking opencode',
} as const;

/** Why opencode gave no figures. A name, not a sentence: it is stored and read back. */
export type OpenCodeWhy = keyof typeof OPENCODE_WHY;

export const openCodeWhyText = (why: OpenCodeWhy): string => OPENCODE_WHY[why];

export function isOpenCodeWhy(value: unknown): value is OpenCodeWhy {
  return typeof value === 'string' && Object.hasOwn(OPENCODE_WHY, value);
}

/** opencode did answer: the login it has now shows no figures, so remembered ones are another login's. */
export const saysNoFigures = (why: OpenCodeWhy): boolean => why === 'no-sign-in' || why === 'no-go';

/** What opencode's `usage/limits` said: figures, or why there are none. */
export type OpenCodeLimits = { readonly report: QuotaReport } | { readonly why: OpenCodeWhy };

/**
 * `GET /api/experimental/usage/limits` of opencode's local server (2.6.1): `data` is `null` without a
 * login that names a Console workspace, else `{ workspace, go?: { rolling, weekly, monthly }, budgets }`. Only the Go windows
 * are read; the workspace name and the budgets (amounts of money) are not.
 */
export function quotaFromOpenCode(answer: unknown, observedAt: number): OpenCodeLimits {
  const body = record(answer);
  if (body && body['data'] === null) return { why: 'no-sign-in' };
  const data = record(body?.['data']);
  if (!data) return { why: 'shape' };
  if (data['go'] === undefined || data['go'] === null) return { why: 'no-go' };
  const go = record(data['go']);
  if (!go) return { why: 'shape' };
  const windows = GO_WINDOWS.flatMap((id): QuotaWindow[] => {
    const meter = record(go[id]);
    if (!meter) return [];
    const usedPercent = number(meter['percent']);
    return [
      {
        id,
        label: LABELS[id] ?? id,
        usedPercent,
        resetsAt: resetTime(number(meter['resetsAt']), observedAt),
        state: meter['limited'] === true ? 'used-up' : stateFrom(usedPercent),
      },
    ];
  });
  if (windows.length === 0) return { why: 'shape' };
  return {
    report: {
      agent: 'opencode',
      provider: OPENCODE_GO_PROVIDER,
      source: 'usage-limits',
      observedAt,
      windows,
    },
  };
}

/** A turn the provider refused because the allowance is used up (`rateLimitOf(error).usage`). */
export function quotaFromRefusal(
  agent: string,
  model: string | null,
  retryAfterSeconds: number | null,
  observedAt: number,
): QuotaReport {
  return {
    agent,
    provider: quotaProviderOf(agent, model),
    source: 'refusal',
    observedAt,
    windows: [
      {
        id: 'refusal',
        label: LABELS['refusal'] ?? 'refusal',
        usedPercent: null,
        resetsAt: resetTime(
          retryAfterSeconds === null ? null : observedAt + retryAfterSeconds * 1000,
          observedAt,
        ),
        state: 'used-up',
      },
    ],
  };
}

const STATES: readonly string[] = ['ok', 'warning', 'used-up', 'unavailable', 'unknown'];
const SOURCES: readonly string[] = ['agent-status', 'rate-limit', 'usage-limits', 'refusal'];

/** A stored report read back, or `null` when it is not one. Checked like a fresh one: files outlive a bug. */
export function parseQuotaReport(value: unknown, now: number = Date.now()): QuotaReport | null {
  const raw = record(value);
  const agent = agentName(raw?.['agent']);
  const provider = text(raw?.['provider']);
  const observedAt = number(raw?.['observedAt']);
  const source = raw?.['source'];
  const windows = raw?.['windows'];
  if (!agent || !provider || !SAFE_PROVIDER.test(provider)) return null;
  if (observedAt === null || observedAt > now + CLOCK_SKEW_MS || !Array.isArray(windows)) return null;
  if (typeof source !== 'string' || !SOURCES.includes(source)) return null;
  return {
    agent,
    provider,
    source: source as QuotaSource,
    observedAt,
    windows: windows.slice(0, MAX_WINDOWS).flatMap((entry): QuotaWindow[] => {
      const window = record(entry);
      const id = name(window?.['id']);
      const label = id === null ? null : labelOf(id);
      const state = window?.['state'];
      if (!window || !id || label === null || typeof state !== 'string' || !STATES.includes(state)) return [];
      return [
        {
          id,
          label,
          usedPercent: number(window['usedPercent']),
          resetsAt: resetTime(number(window['resetsAt']), observedAt),
          state: state as QuotaState,
          ...modelOfWindow(id),
          ...(id === 'overage' ? { extra: true as const } : {}),
        },
      ];
    }),
  };
}

// ─── the answer ──────────────────────────────────────────────────────────────────────────────

/** A window as it stands now, with who said so and when. */
export interface QuotaWindowView extends QuotaWindow {
  readonly source: QuotaSource;
  readonly observedAt: number;
  /** Why its figures are gone: its reset has passed, or it named none and is too old to believe. */
  readonly over: 'reset' | 'age' | null;
}

export interface QuotaProviderView {
  readonly agent: string;
  readonly provider: string;
  /** The worst of the windows that hold for every model of the provider. */
  readonly state: QuotaState;
  readonly windows: readonly QuotaWindowView[];
}

const RANK: Readonly<Record<QuotaState, number>> = {
  unknown: 0,
  unavailable: 0,
  ok: 1,
  warning: 2,
  'used-up': 3,
};

function refusalOver(report: QuotaReport, all: readonly QuotaReport[], now: number): boolean {
  // Newer figures say how things stand; a refusal is only the last word until then. Extra usage and the
  // limit of one model say nothing about the plan that refused.
  const newer = all.some(
    (other) =>
      other.source !== 'refusal' &&
      other.observedAt > report.observedAt &&
      other.windows.some((w) => !w.extra && w.model === undefined && w.usedPercent !== null),
  );
  const end = report.windows[0]?.resetsAt ?? report.observedAt + WITHOUT_END_MS;
  return newer || end <= now;
}

function overBy(window: QuotaWindow, observedAt: number, now: number): QuotaWindowView['over'] {
  if (window.resetsAt !== null) return window.resetsAt <= now ? 'reset' : null;
  return observedAt + WITHOUT_END_MS <= now ? 'age' : null;
}

function providerView(reports: readonly QuotaReport[], now: number): QuotaProviderView | null {
  const first = reports[0];
  if (!first) return null;
  const windows = new Map<string, QuotaWindowView>();
  const byAge = [...reports].sort((a, b) => a.observedAt - b.observedAt);
  for (const report of byAge) {
    if (report.source === 'refusal' && refusalOver(report, reports, now)) continue;
    for (const window of report.windows) {
      const over = overBy(window, report.observedAt, now);
      windows.set(window.id, {
        ...window,
        ...(over ? { usedPercent: null, state: 'unknown' as const } : {}),
        source: report.source,
        observedAt: report.observedAt,
        over,
      });
    }
  }
  const list = [...windows.values()];
  const state = list
    .filter((window) => !window.extra && window.model === undefined)
    .reduce<QuotaState>((worst, { state: own }) => (RANK[own] > RANK[worst] ? own : worst), 'unknown');
  return { agent: first.agent, provider: first.provider, state, windows: list };
}

/** Every provider that was reported on, as it stands at `now`. */
export function quotaView(reports: readonly QuotaReport[], now: number): QuotaProviderView[] {
  const groups = new Map<string, QuotaReport[]>();
  for (const report of reports) {
    const key = `${report.agent}\0${report.provider}`;
    groups.set(key, [...(groups.get(key) ?? []), report]);
  }
  return [...groups.values()].flatMap((group) => providerView(group, now) ?? []);
}

/** A used-up allowance that would stop a turn. */
export interface QuotaBlock {
  readonly provider: string;
  readonly labels: readonly string[];
  /** When the last of the windows resets, epoch ms; `null` when one of them named no time. */
  readonly until: number | null;
  /** The model family it is limited to, when it does not hold for the whole provider. */
  readonly model?: string;
  /** Extra usage is on: turns may still go through, at a price. */
  readonly extraUsage: boolean;
  /** Lotsman cannot tell whether it holds for this start: the condition, in words. */
  readonly onlyIf?: string;
}

const fullWindows = (view: QuotaProviderView): QuotaWindowView[] =>
  view.windows.filter((window) => window.state === 'used-up' && !window.extra);

/** What stops a turn on `view`; with `model`, also a limit of that model's family. */
function blockOf(view: QuotaProviderView, model: string | null): QuotaBlock | null {
  const full = fullWindows(view);
  const general = full.filter((window) => window.model === undefined);
  const own = full.filter(
    (window) => window.model !== undefined && model?.toLowerCase().includes(window.model) === true,
  );
  const block = blockFrom(view, [...general, ...own]);
  return block && general.length === 0 && own[0]?.model ? { ...block, model: own[0].model } : block;
}

/** Claude's `default` names no family, so a used-up one may be the family behind it. */
function defaultModelBlock(view: QuotaProviderView): QuotaBlock | null {
  const families = fullWindows(view).filter((window) => window.model !== undefined);
  const block = blockFrom(view, families);
  if (!block) return null;
  return { ...block, onlyIf: `the default model is ${families.map(({ model }) => model).join(' or ')}` };
}

/** Providers that mean the same plan in every agent. Claude's plan is not one: others may bill an API key. */
const SHARED_PROVIDERS: readonly string[] = [OPENCODE_GO_PROVIDER];

/** The same plan, seen used up in another agent, when `agent` has no word of its own on it. */
function sharedBlock(
  views: readonly QuotaProviderView[],
  agent: string,
  provider: string,
): QuotaBlock | null {
  if (!SHARED_PROVIDERS.includes(provider)) return null;
  const same = views.filter((view) => view.provider === provider);
  if (same.some((view) => view.agent === agent && view.state !== 'unknown')) return null;
  for (const view of same) {
    const block = view.agent === agent ? null : blockOf(view, null);
    if (block) return { ...block, onlyIf: `${agent} uses the same account as ${view.agent}` };
  }
  return null;
}

function blockFrom(view: QuotaProviderView, stops: readonly QuotaWindowView[]): QuotaBlock | null {
  if (stops.length === 0) return null;
  const ends = stops.map((window) => window.resetsAt);
  return {
    provider: view.provider,
    labels: stops.map((window) => window.label),
    until: ends.includes(null) ? null : Math.max(...ends.map((end) => end ?? 0)),
    extraUsage: view.windows.some(
      (window) => window.extra === true && (window.state === 'ok' || window.state === 'warning'),
    ),
  };
}

/**
 * What would stop a session on `agent` with `model`, or `null`; with `onlyIf` when it only might. A model
 * not known matches no provider but the agent's own.
 */
export function quotaBlockFor(
  views: readonly QuotaProviderView[],
  agent: string,
  model: string | null,
): QuotaBlock | null {
  const provider = quotaProviderOf(agent, model);
  const view = views.find((entry) => entry.agent === agent && entry.provider === provider);
  const sure = view ? blockOf(view, model) : null;
  if (sure) return sure;
  if (view && agentOfKey(agent) === 'claude' && (model === null || model === 'default'))
    return defaultModelBlock(view);
  return sharedBlock(views, agent, provider);
}

/** Every provider of `agent` whose allowance is used up; `models` are the ones it offers, when known. */
export function quotaBlocks(
  views: readonly QuotaProviderView[],
  agent: string,
  models: readonly string[] = [],
): QuotaBlock[] {
  const own = views.filter((view) => view.agent === agent).flatMap((view) => blockOf(view, null) ?? []);
  const offered = new Set(models.map((model) => quotaProviderOf(agent, model)));
  return [...own, ...[...offered].flatMap((provider) => sharedBlock(views, agent, provider) ?? [])];
}

/** "opencode-go is used up (Monthly limit), resets 2027-01-05T10:00:00.000Z". English: a model reads it. */
export function quotaBlockText(block: QuotaBlock): string {
  const end = block.until === null ? 'reset time not known' : `resets ${new Date(block.until).toISOString()}`;
  const extra = block.extraUsage ? '; extra usage is on, so turns may still run, at extra cost' : '';
  const condition = block.onlyIf === undefined ? '' : `; this applies only if ${block.onlyIf}`;
  return `${block.provider} is used up (${block.labels.join(', ')}), ${end}${extra}${condition}`;
}
