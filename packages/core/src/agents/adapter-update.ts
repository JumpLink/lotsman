/**
 * Notice an ACP adapter that is behind the registry, and update it on the person's yes (issue #433).
 *
 * **Why this exists.** `claude-agent-acp` ships its own copy of the Claude Agent SDK, and that copy holds
 * the model list. Updating Claude Code does not touch it, so new models stay invisible in lotsman until the
 * adapter itself is updated, and nothing said so. The same holds for `pi-acp` and Pi.
 *
 * Pure over facts: the installed versions (read from the adapter's own `package.json`, since `pi-acp
 * --version` prints nothing) and the registry's latest versions are gathered by the caller. Like the
 * install (ADR 0038 point 2), this module never asks; the surface does, then calls {@link updateAdapter}.
 */

import { _, fmt } from '../i18n.ts';
import {
  npmArgv,
  runNpmInstall,
  type AdapterInstallOptions,
  type AdapterInstallResult,
  type AdapterOutcomeView,
  type AdapterQuestionView,
  type AdapterRowView,
  adapterOutcomeView,
} from './adapter-setup.ts';
import { adapterSetupFor } from './host-agents.ts';
import { agentLabel } from './new-chat.ts';
import type { AgentDetection } from './detect.ts';
import type { AgentProcess } from '../agent-session.ts';

export interface AdapterUpdate {
  readonly id: string;
  readonly label: string;
  readonly packageName: string;
  readonly installed: string;
  readonly latest: string;
  /** The command as a person would type it, pinned to `latest`, so a yes installs what was shown. */
  readonly command: string;
  /** The adapter program lotsman starts; read again after the run, to see whether npm reached it. */
  readonly path: string;
}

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

/**
 * The host adapters the registry is ahead of, in detection order. `installed` is keyed by agent id,
 * `latest` by package name. A bundled copy is lotsman's to pin, not the person's to update.
 */
export function adapterUpdates(
  detections: readonly AgentDetection[],
  installed: ReadonlyMap<string, string>,
  latest: ReadonlyMap<string, string>,
): AdapterUpdate[] {
  const out: AdapterUpdate[] = [];
  for (const detection of detections) {
    if (detection.source !== 'host' || detection.path === null) continue;
    const packageName = adapterPackageFor(detection.id);
    if (packageName === null) continue;
    const have = installed.get(detection.id);
    const offered = latest.get(packageName);
    if (have === undefined || offered === undefined || !isNewerVersion(offered, have)) continue;
    out.push({
      id: detection.id,
      label: agentLabel(detection.id),
      packageName,
      installed: have,
      latest: offered,
      command: npmArgv([`${packageName}@${offered}`]).join(' '),
      path: detection.path,
    });
  }
  return out;
}

export interface AdapterUpdateOptions extends AdapterInstallOptions {
  /**
   * The version of the adapter at `update.path` after the run, or `null` when unreadable. npm's global
   * prefix need not be where that adapter lives (pnpm, Volta, a distribution package, another Node), and
   * then npm succeeds without touching what lotsman starts.
   */
  readonly installedNow?: () => string | null;
}

/**
 * Update one adapter to the version that was shown. Same run and same classification as the install, plus
 * one check: a success that left lotsman's adapter at another version is `elsewhere`, not a success.
 */
export async function updateAdapter(
  update: AdapterUpdate,
  options: AdapterUpdateOptions,
): Promise<AdapterInstallResult> {
  const result = await runNpmInstall([`${update.packageName}@${update.latest}`], options);
  if (!result.ok || options.installedNow === undefined) return result;
  const now = options.installedNow();
  return now === null || now === update.latest ? result : { ok: false, kind: 'elsewhere', code: null };
}

/** The row on the new-chat card: the agent, both versions, and the button that asks. */
export function adapterUpdateRowView(update: AdapterUpdate): AdapterRowView {
  return {
    title: update.label,
    subtitle: fmt(_('Adapter {installed} → {latest}'), {
      installed: update.installed,
      latest: update.latest,
    }),
    button: _('Update…'),
  };
}

/** The question before the update runs, shaped like the install's so the same dialog shows it. */
export function adapterUpdateQuestionView(update: AdapterUpdate): AdapterQuestionView {
  return {
    heading: fmt(_('Update the adapter for {agent}?'), { agent: update.label }),
    body: fmt(
      _(
        'The adapter for {agent} is version {installed}; version {latest} is available. New models of ' +
          '{agent} only show up once its adapter knows them. Lotsman updates it with npm, with this command:',
      ),
      { agent: update.label, installed: update.installed, latest: update.latest },
    ),
    command: update.command,
    cancel: _('Cancel'),
    install: _('Update'),
  };
}

/**
 * After the update. A failure reads like the install's, with the command to copy. A success needs no
 * restart: every chat spawns its own adapter, so the next new chat already runs the new version.
 */
export function adapterUpdateOutcomeView(
  result: AdapterInstallResult,
  update: AdapterUpdate,
): AdapterOutcomeView {
  if (!result.ok && result.kind === 'elsewhere') {
    return {
      heading: _('The adapter Lotsman starts was not updated'),
      body: fmt(
        _(
          'npm finished, but Lotsman starts the adapter for {agent} from {path}, which npm did not change. ' +
            'Update it with the tool that installed it, or remove it so the npm copy is found.',
        ),
        { agent: update.label, path: update.path },
      ),
      command: null,
      restart: null,
    };
  }
  if (!result.ok) return adapterOutcomeView(result, update);
  return {
    heading: _('Adapter updated'),
    body: fmt(_('New chats with {agent} use adapter {latest}.'), {
      agent: update.label,
      latest: update.latest,
    }),
    command: null,
    restart: null,
  };
}

/** What the last registry check found, by package name. */
export interface LatestVersionsCache {
  readonly checkedAt: number;
  readonly versions: Readonly<Record<string, string>>;
}

export interface LatestVersionsDeps {
  readonly now: number;
  readonly readCache: () => LatestVersionsCache | null;
  readonly writeCache: (entry: LatestVersionsCache) => void;
  /** The registry's `latest` dist-tag of one package; rejects when the registry cannot be reached. */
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
  const fresh = age >= 0 && age < LATEST_CHECK_INTERVAL_MS && packageNames.every((name) => known.has(name));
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
  if (complete) deps.writeCache({ checkedAt: deps.now, versions: Object.fromEntries(known) });
  return known;
}

/** What a chat running an adapter older than the installed one shows; see `staleAdapterNotice`. */
export interface StaleAdapterView {
  readonly heading: string;
  readonly body: string;
  readonly button: string;
}

/**
 * The notice for a chat whose running agent process started before that agent's adapter last changed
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
  return {
    // "Another", not "newer": a change on disk may as well be a downgrade.
    heading: fmt(_('Another version of the adapter for {agent} is installed'), {
      agent: agentLabel(process.agentId),
    }),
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
