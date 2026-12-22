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

export interface AdapterUpdate {
  readonly id: string;
  readonly label: string;
  readonly packageName: string;
  readonly installed: string;
  readonly latest: string;
  /** The command as a person would type it, pinned to `latest`, so a yes installs what was shown. */
  readonly command: string;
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
  for (let dir = parentOf(resolvedBin); dir !== null; dir = parentOf(dir)) {
    const text = read(dir === '/' ? '/package.json' : `${dir}/package.json`);
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text) as { name?: unknown; version?: unknown };
      if (parsed.name === packageName && typeof parsed.version === 'string') return parsed.version;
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
    if (detection.source !== 'host') continue;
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
    });
  }
  return out;
}

/** Update one adapter to the version that was shown. Same run and same classification as the install. */
export function updateAdapter(
  update: AdapterUpdate,
  options: AdapterInstallOptions,
): Promise<AdapterInstallResult> {
  return runNpmInstall([`${update.packageName}@${update.latest}`], options);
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
  if (cache !== null && deps.now - cache.checkedAt < LATEST_CHECK_INTERVAL_MS) return known;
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
