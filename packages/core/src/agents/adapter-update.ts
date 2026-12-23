/**
 * Versions: comparing them, reading an npm package's own, and asking for the latest at most once a day
 * (issue #433), and the notice for a chat whose agent process is older than what is installed now.
 *
 * **Why an adapter's version matters.** `claude-agent-acp` ships its own copy of the Claude Agent SDK, and
 * that copy holds the model list. Updating Claude Code does not touch it, so new models stay invisible in
 * lotsman until the adapter itself is updated. What is offered and run: `program-update.ts` (ADR 0054).
 */

import { _, fmt } from '../i18n.ts';
import { adapterSetupFor } from './host-agents.ts';
import { agentLabel } from './new-chat.ts';
import type { AgentProcess } from '../agent-session.ts';

/** The npm package of this agent's adapter, or `null` when it has none (opencode speaks ACP itself). */
export function adapterPackageFor(agentId: string): string | null {
  return adapterSetupFor(agentId)?.packages[0] ?? null;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/**
 * Whether `candidate` is a later semver than `current`. Anything that is not `x.y.z[-pre]` on either side
 * answers `false`: an unreadable version never earns an update offer.
 */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = VERSION.exec(candidate.trim());
  const b = VERSION.exec(current.trim());
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff > 0;
  }
  // Same x.y.z: a release is later than any of its prereleases; two prereleases are not ranked.
  return a[4] === undefined && b[4] !== undefined;
}

function parentOf(path: string): string | null {
  const cut = path.replace(/\/+$/, '').lastIndexOf('/');
  return cut <= 0 ? (path === '/' ? null : '/') : path.slice(0, cut);
}

/**
 * The version in the nearest `package.json` named `packageName`, walking up from `resolvedBin` (the bin
 * with its symlinks resolved). `read` returns a file's text or `null`; a package.json of another name, or
 * one that does not parse, is passed by. `null` when none is found.
 */
export function installedPackageVersion(
  resolvedBin: string,
  packageName: string,
  read: (path: string) => string | null,
): string | null {
  return installedPackage(resolvedBin, packageName, read)?.version ?? null;
}

/** Like `installedPackageVersion`, with the path of the `package.json` it was read from. */
export function installedPackage(
  resolvedBin: string,
  packageName: string,
  read: (path: string) => string | null,
): { readonly version: string; readonly manifest: string } | null {
  for (let dir = parentOf(resolvedBin); dir !== null; dir = parentOf(dir)) {
    const manifest = dir === '/' ? '/package.json' : `${dir}/package.json`;
    const text = read(manifest);
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text) as { name?: unknown; version?: unknown };
      if (parsed.name === packageName && typeof parsed.version === 'string') {
        return { version: parsed.version, manifest };
      }
    } catch {
      // Not the adapter's manifest; keep walking.
    }
  }
  return null;
}

/** One release, with the time its source gave it. */
export interface Release {
  readonly version: string;
  /** Epoch ms. */
  readonly at: number;
}

/** A source's releases, newest last, and when it was asked for them. */
export interface KnownReleases {
  readonly askedAt: number;
  readonly list: readonly Release[];
}

/** What the last check found, by package name or by the updater's address (`latest-versions.ts`). */
export interface LatestVersionsCache {
  readonly checkedAt: number;
  readonly versions: Readonly<Record<string, string>>;
  /** The releases whose age is known, by the same name; asked only for updates "by itself" (ADR 0054). */
  readonly releases?: Readonly<Record<string, KnownReleases>>;
}

export interface LatestVersionsDeps {
  readonly now: number;
  readonly readCache: () => LatestVersionsCache | null;
  readonly writeCache: (entry: LatestVersionsCache) => void;
  /** Ask whatever the cache says: the person pressed "Check now". */
  readonly force?: boolean;
  /** The latest version of one name; rejects when its source cannot be reached. */
  readonly fetchLatest: (packageName: string) => Promise<string | null>;
}

/** A day: a new adapter release is not urgent, and only the package name leaves the machine. */
export const LATEST_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The registry's latest version of each package, asked at most once a day. A failed check keeps the
 * previous answer and is not written, so the next start asks again instead of waiting a day.
 */
export async function latestAdapterVersions(
  packageNames: readonly string[],
  deps: LatestVersionsDeps,
): Promise<Map<string, string>> {
  const cache = deps.readCache();
  const known = new Map(Object.entries(cache?.versions ?? {}));
  // Fresh only when it answers every package asked for (an adapter installed since is checked now) and
  // was written in the past (a clock set back would otherwise keep it fresh until it caught up).
  const age = cache === null ? -1 : deps.now - cache.checkedAt;
  const fresh =
    !deps.force &&
    age >= 0 &&
    age < LATEST_CHECK_INTERVAL_MS &&
    packageNames.every((name) => known.has(name));
  if (fresh) return known;
  let complete = true;
  await Promise.all(
    packageNames.map(async (name) => {
      try {
        const version = await deps.fetchLatest(name);
        if (version !== null) known.set(name, version);
        else complete = false;
      } catch {
        complete = false;
      }
    }),
  );
  if (complete) {
    const { releases } = cache ?? {};
    deps.writeCache({
      checkedAt: deps.now,
      versions: Object.fromEntries(known),
      ...(releases ? { releases } : {}),
    });
  }
  return known;
}

/** What a chat running an adapter older than the installed one shows; see `staleAdapterNotice`. */
export interface StaleAdapterView {
  readonly heading: string;
  readonly body: string;
  readonly button: string;
}

/**
 * The notice for a chat whose running agent process started before that agent or its adapter last changed
 * (`changes`: ISO time by agent id), else `null`. Every chat spawns its own adapter, so a running chat
 * keeps the old one, and with it the old model list, until its agent restarts (issue #433). The process's
 * own agent id is compared, not the one picked for the next chat. `tasksRunning`: background work ends with
 * the process. It is said, not waited for: a watcher may never end, and the button would stay dead.
 */
export function staleAdapterNotice(
  process: AgentProcess | null | undefined,
  changes: ReadonlyMap<string, string>,
  tasksRunning = false,
): StaleAdapterView | null {
  if (!process) return null;
  const changedAt = changes.get(process.agentId);
  if (changedAt === undefined) return null;
  const since = Date.parse(process.since);
  const changed = Date.parse(changedAt);
  if (Number.isNaN(since) || Number.isNaN(changed) || since >= changed) return null;
  const agent = agentLabel(process.agentId);
  return {
    // "Another", not "newer": a change on disk may as well be a downgrade.
    heading:
      process.agentId === 'claude'
        ? fmt(_('Another version of the adapter for {agent} is installed'), { agent })
        : fmt(_('Another version of {agent} is installed'), { agent }),
    body: tasksRunning
      ? _(
          'This chat still runs the one it started with, so new models may be missing. Restarting the agent ' +
            'keeps the conversation, but ends its background scripts and watchers.',
        )
      : _(
          'This chat still runs the one it started with, so new models may be missing. Restarting the agent ' +
            'keeps the conversation.',
        ),
    button: _('Restart agent'),
  };
}

/** An adapter's version and when it was written; `adapterStamps` reads them. */
export interface AdapterVersionStamp {
  readonly version: string;
  readonly changedAt: string;
}

/**
 * Compare what was seen with what is on disk now. A version that differs is a change at the time its
 * manifest was written. A stamp missing now (unreadable during an npm run) keeps the one seen before, so
 * the change is still reported once it is readable again.
 */
export function compareAdapterStamps(
  seen: ReadonlyMap<string, AdapterVersionStamp>,
  now: ReadonlyMap<string, AdapterVersionStamp>,
): {
  readonly changed: readonly { agentId: string; at: string }[];
  readonly seen: Map<string, AdapterVersionStamp>;
} {
  const merged = new Map(seen);
  const changed: { agentId: string; at: string }[] = [];
  for (const [agentId, stamp] of now) {
    const before = seen.get(agentId);
    if (before !== undefined && before.version !== stamp.version)
      changed.push({ agentId, at: stamp.changedAt });
    merged.set(agentId, stamp);
  }
  return { changed, seen: merged };
}
