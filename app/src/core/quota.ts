/**
 * What Lotsman remembers of the providers' allowances, and the answer of `lotsman_quota` (ADR 0046).
 *
 * **One file per agent, source and provider**, in `quota/` under the state directory. The window,
 * `lotsman listen` and every `lotsman mcp` child write here; each file is replaced whole, so no two of
 * them ever merge into the same one. Figures and times only: no session, no text, no account. The files
 * are `derived`: losing them means "unknown" until the next report.
 */

import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLAUDE_PROVIDER,
  OPENCODE_GO_PROVIDER,
  parseQuotaReport,
  quotaView,
  type OpenCodeLimits,
  type QuotaNews,
  type QuotaProviderView,
  type QuotaReport,
  type QuotaWindowView,
} from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

/** A figure this fresh is not asked for again: several sessions may ask at once. */
const FRESH_MS = 60_000;

export interface QuotaStore {
  read(): QuotaReport[];
  /** Remember what a session learned. Never throws: a full disk must not end a turn. */
  take(news: QuotaNews): void;
}

/** One name part of a report's file; `.` separates the parts, so none may hold one. */
const part = (name: string): string => encodeURIComponent(name).replaceAll('.', '%2E');
const fileOf = (agent: string, source: string, provider: string): string =>
  `${part(agent)}.${source}.${part(provider)}.json`;

export function quotaStore(stateDir: string): QuotaStore {
  const dir = join(stateDir, 'quota');
  const files = (): string[] => {
    try {
      return readdirSync(dir).filter((name) => name.endsWith('.json'));
    } catch {
      return [];
    }
  };
  return {
    read: () =>
      files().flatMap((name) => {
        try {
          return parseQuotaReport(JSON.parse(readFileSync(join(dir, name), 'utf8'))) ?? [];
        } catch {
          return [];
        }
      }),
    take: (news) => {
      try {
        if (news.kind === 'report') {
          const { agent, source, provider } = news.report;
          const file = join(dir, fileOf(agent, source, provider));
          writePrivateFile(file, `${JSON.stringify(news.report)}\n`, 'quota');
        } else if (news.kind === 'answered') {
          rmSync(join(dir, fileOf(news.agent, 'refusal', news.provider)), { force: true });
        } else {
          for (const name of files().filter((file) => file.startsWith(`${part(news.agent)}.`)))
            rmSync(join(dir, name), { force: true });
        }
      } catch {
        // The figure is lost and stays "unknown"; the next report writes it again.
      }
    },
  };
}

// ─── the answer ──────────────────────────────────────────────────────────────────────────────

/** Why a provider that is always listed has no figures. */
const NO_FIGURES: readonly { agent: string; provider: string; why: string }[] = [
  {
    agent: 'claude',
    provider: CLAUDE_PROVIDER,
    why: 'Claude reports its limits during a turn; no session here has had one since they last reset',
  },
  {
    agent: 'opencode',
    provider: OPENCODE_GO_PROVIDER,
    why: 'no figures from opencode yet',
  },
  {
    agent: 'opencode',
    provider: 'every other provider',
    why: 'opencode reports no allowance for them; free models do not count against OpenCode Go',
  },
  {
    agent: 'pi',
    provider: 'every provider',
    why: 'pi reports no allowance; only a refused turn would show here',
  },
];

interface QuotaEntry extends QuotaProviderView {
  /** Why nothing is known, or what is missing. */
  readonly note?: string;
}

interface WindowData {
  readonly window: string;
  readonly state: QuotaWindowView['state'];
  readonly usedPercent: number | null;
  readonly leftPercent: number | null;
  readonly resetsAt: string | null;
  readonly observedAt: string;
  readonly source: string;
}

export interface QuotaAnswer {
  readonly text: string;
  readonly now: string;
  readonly providers: readonly {
    readonly agent: string;
    readonly provider: string;
    readonly state: string;
    readonly windows: readonly WindowData[];
    readonly note?: string;
  }[];
}

const iso = (ms: number): string => new Date(ms).toISOString();

function windowData(window: QuotaWindowView): WindowData {
  const used = window.usedPercent;
  return {
    window: window.label,
    state: window.state,
    usedPercent: used,
    leftPercent: used === null ? null : Math.max(0, Math.round((100 - used) * 10) / 10),
    resetsAt: window.resetsAt === null ? null : iso(window.resetsAt),
    observedAt: iso(window.observedAt),
    source: window.source,
  };
}

function windowText(window: QuotaWindowView): string {
  const data = windowData(window);
  if (window.hasReset)
    return `  ${data.window}: unknown, it reset at ${data.resetsAt} and nothing was reported since`;
  const figure = data.usedPercent === null ? '' : `, ${data.usedPercent} % used, ${data.leftPercent} % left`;
  const reset = data.resetsAt === null ? '' : `, resets ${data.resetsAt}`;
  return `  ${data.window}: ${data.state}${figure}${reset} (seen ${data.observedAt}, ${data.source})`;
}

/** The answer over `reports`; `opencodeWhy` is what opencode said instead of figures just now. */
export function quotaAnswer(
  reports: readonly QuotaReport[],
  now: number,
  opencodeWhy: string | null = null,
): QuotaAnswer {
  const views: readonly QuotaEntry[] = quotaView(reports, now);
  const missing = NO_FIGURES.filter(
    (known) => !views.some((view) => view.agent === known.agent && view.provider === known.provider),
  );
  const whyOf = (known: { provider: string; why: string }): string =>
    known.provider === OPENCODE_GO_PROVIDER && opencodeWhy !== null ? opencodeWhy : known.why;
  const entries: QuotaEntry[] = [
    ...views.map((view) =>
      view.provider === OPENCODE_GO_PROVIDER && view.agent === 'opencode' && opencodeWhy !== null
        ? { ...view, note: `not refreshed: ${opencodeWhy}` }
        : view,
    ),
    ...missing.map((known) => ({
      agent: known.agent,
      provider: known.provider,
      state: 'unknown' as const,
      windows: [],
      note: whyOf(known),
    })),
  ].sort((a, b) => a.agent.localeCompare(b.agent));
  const blocks = entries.map((entry) =>
    [
      `${entry.agent} / ${entry.provider}: ${entry.state}${entry.note ? ` (${entry.note})` : ''}`,
      ...entry.windows.map(windowText),
    ].join('\n'),
  );
  return {
    text: [`Allowances as of ${iso(now)}. "unknown" means not reported, not free.`, ...blocks].join('\n'),
    now: iso(now),
    providers: entries.map((entry) => ({
      agent: entry.agent,
      provider: entry.provider,
      state: entry.state,
      windows: entry.windows.map(windowData),
      ...(entry.note ? { note: entry.note } : {}),
    })),
  };
}

/** The answer from what is remembered, asking nobody. */
export function storedQuota(stateDir: string, now: number = Date.now()): QuotaAnswer {
  return quotaAnswer(quotaStore(stateDir).read(), now);
}

/** The answer after asking opencode, unless its last figures are fresh. What it says is remembered. */
export async function freshQuota(
  stateDir: string,
  probe: () => Promise<OpenCodeLimits>,
  now: () => number = Date.now,
): Promise<QuotaAnswer> {
  const store = quotaStore(stateDir);
  const fresh = store
    .read()
    .some((report) => report.source === 'usage-limits' && now() - report.observedAt < FRESH_MS);
  if (fresh) return quotaAnswer(store.read(), now());
  const limits = await probe();
  if ('report' in limits) store.take({ kind: 'report', report: limits.report });
  return quotaAnswer(store.read(), now(), 'why' in limits ? limits.why : null);
}
