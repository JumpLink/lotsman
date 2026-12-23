/**
 * What Lotsman remembers of the providers' allowances, and the answer of `lotsman_quota` (ADR 0046).
 *
 * **One file per agent, source and provider**, in `quota/` under the state directory. The window,
 * `lotsman listen` and every `lotsman mcp` child write here; each file is replaced whole, so no two of
 * them ever merge into the same one. Figures and times only: no session, no text, no account. The files
 * are `derived`: losing them means "unknown" until the next report.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLAUDE_PROVIDER,
  isOpenCodeWhy,
  OPENCODE_GO_PROVIDER,
  openCodeWhyText,
  parseQuotaReport,
  quotaView,
  saysNoFigures,
  type OpenCodeLimits,
  type OpenCodeWhy,
  type QuotaNews,
  type QuotaProviderView,
  type QuotaReport,
  type QuotaWindowView,
} from '@lotsman/core';

import { listenPaths } from './paths.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

/** opencode is not asked again this soon, whatever it answered. */
const FRESH_MS = 60_000;
/** A lock this old has lost its holder: a question is over after 15 s (`quota-probe.ts`). */
const LOCK_STALE_MS = 20_000;
/** Longer than a lock can stay fresh, so a waiter outlives a dead holder. */
const LOCK_WAIT_MS = 25_000;
const LOCK_POLL_MS = 100;

export interface QuotaStore {
  read(): QuotaReport[];
  /** Remember what a session learned. Never throws: a full disk must not end a turn. */
  take(news: QuotaNews): void;
  /** opencode's last answer, when it was asked less than a minute before `now`. */
  asked(now: number): { readonly why: OpenCodeWhy | null } | null;
  /** Remember what opencode answered at `at`, no figures included. */
  answered(limits: OpenCodeLimits, at: number): void;
}

/** One name part of a report's file; `.` separates the parts, so none may hold one. */
const part = (name: string): string => encodeURIComponent(name).replaceAll('.', '%2E');
const fileOf = (agent: string, source: string, provider: string): string =>
  `${part(agent)}.${source}.${part(provider)}.json`;

/** Named like a report of opencode's, so a changed login removes it too; `read` skips it. */
const ASKED_FILE = 'opencode.asked.json';

const quotaDir = (stateDir: string): string => join(stateDir, 'quota');

export function quotaStore(stateDir: string): QuotaStore {
  const dir = quotaDir(stateDir);
  const files = (): string[] => {
    try {
      return readdirSync(dir).filter((name) => name.endsWith('.json'));
    } catch {
      return [];
    }
  };
  const store: QuotaStore = {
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
    asked: (now) => {
      try {
        const { at, why } = JSON.parse(readFileSync(join(dir, ASKED_FILE), 'utf8')) as Record<
          string,
          unknown
        >;
        if (typeof at !== 'number' || at > now || now - at >= FRESH_MS) return null;
        return { why: isOpenCodeWhy(why) ? why : null };
      } catch {
        return null;
      }
    },
    answered: (limits, at) => {
      const why = 'why' in limits ? limits.why : null;
      try {
        if ('report' in limits) store.take({ kind: 'report', report: limits.report });
        else if (saysNoFigures(limits.why))
          rmSync(join(dir, fileOf('opencode', 'usage-limits', OPENCODE_GO_PROVIDER)), { force: true });
        writePrivateFile(join(dir, ASKED_FILE), `${JSON.stringify({ at, why })}\n`, 'quota');
      } catch {
        // Not remembered: the next question asks again.
      }
    },
  };
  return store;
}

/**
 * Take the one right to ask opencode, across processes: the release, `null` while another holds it. A
 * directory that cannot be written has no lock and no memory either, so asking is all that is left.
 */
function takeLock(dir: string): (() => void) | null {
  const file = join(dir, 'opencode.lock');
  const mine = randomUUID();
  const holder = (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  };
  const release = (): void => {
    if (holder(file) === mine) rmSync(file, { force: true });
  };
  try {
    ensureDir(dir);
    writeFileSync(file, mine, { flag: 'wx', mode: 0o600 });
    return release;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return () => {};
  }
  const aside = join(dir, `.lock-${mine}`);
  try {
    const stale = holder(file);
    if (Math.abs(Date.now() - statSync(file).mtimeMs) < LOCK_STALE_MS) return null;
    // Moved aside, not deleted: between the look and the move another waiter may have replaced it.
    renameSync(file, aside);
    const moved = holder(aside);
    if (moved !== null && moved !== stale) writeFileSync(file, moved, { flag: 'wx', mode: 0o600 });
  } catch {
    // Gone or taken meanwhile: the next look decides.
  }
  rmSync(aside, { force: true });
  return null;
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
  if (window.over === 'reset')
    return `  ${data.window}: unknown, it reset at ${data.resetsAt} and nothing was reported since`;
  if (window.over === 'age')
    return `  ${data.window}: unknown, last seen ${data.observedAt} without a reset time, too long ago to go by`;
  const figure = data.usedPercent === null ? '' : `, ${data.usedPercent} % used, ${data.leftPercent} % left`;
  const reset = data.resetsAt === null ? '' : `, resets ${data.resetsAt}`;
  return `  ${data.window}: ${data.state}${figure}${reset} (seen ${data.observedAt}, ${data.source})`;
}

/** "3 h", for how old a figure is. */
function ageText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/** What to say beside opencode's entry when it gave no figures just now. */
function notRefreshed(view: QuotaProviderView, why: OpenCodeWhy, now: number): string {
  const seen = view.windows.filter((w) => w.source === 'usage-limits').map((w) => w.observedAt);
  if (seen.length === 0) return `no figures: ${openCodeWhyText(why)}`;
  return `not refreshed, the figures are ${ageText(now - Math.max(...seen))} old: ${openCodeWhyText(why)}`;
}

/** The answer over `reports`; `opencodeWhy` is what opencode said instead of figures just now. */
export function quotaAnswer(
  reports: readonly QuotaReport[],
  now: number,
  opencodeWhy: OpenCodeWhy | null = null,
): QuotaAnswer {
  const views: readonly QuotaEntry[] = quotaView(reports, now);
  const missing = NO_FIGURES.filter(
    (known) => !views.some((view) => view.agent === known.agent && view.provider === known.provider),
  );
  const whyOf = (known: { provider: string; why: string }): string =>
    known.provider === OPENCODE_GO_PROVIDER && opencodeWhy !== null
      ? openCodeWhyText(opencodeWhy)
      : known.why;
  const entries: QuotaEntry[] = [
    ...views.map((view) =>
      view.provider === OPENCODE_GO_PROVIDER && view.agent === 'opencode' && opencodeWhy !== null
        ? { ...view, note: notRefreshed(view, opencodeWhy, now) }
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

/**
 * The answer after asking opencode, at most once a minute over every session: a question starts an
 * opencode, so its answer is remembered even without figures, and whoever asks meanwhile waits for it.
 */
export async function freshQuota(
  stateDir: string,
  probe: () => Promise<OpenCodeLimits>,
  now: () => number = Date.now,
): Promise<QuotaAnswer> {
  const store = quotaStore(stateDir);
  const answer = (why: OpenCodeWhy | null): QuotaAnswer => quotaAnswer(store.read(), now(), why);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const release = takeLock(quotaDir(stateDir));
    // Looked at after the lock: whoever held it before has written its answer by now.
    const asked = store.asked(now());
    if (asked || release === null) {
      release?.();
      if (asked) return answer(asked.why);
      if (Date.now() >= deadline) return answer('busy');
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
      continue;
    }
    try {
      const limits = await probe().catch((): OpenCodeLimits => ({ why: 'no-answer' }));
      store.answered(limits, now());
      return answer('why' in limits ? limits.why : null);
    } finally {
      release();
    }
  }
}

/** `agent` was signed in outside a chat: its figures may be another account's. */
export function forgetQuota(agent: string, stateDir: string = listenPaths().stateDir): void {
  quotaStore(stateDir).take({ kind: 'forget', agent });
}
