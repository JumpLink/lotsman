/**
 * Ask for the newest version, at the source that belongs to the way a program was installed (ADR 0054), at
 * most once a day.
 *
 * Only package names leave the machine. The npm registry is the one the person's npm would use (a scope's
 * registry and the default from the user config, `npm_config_registry`), so a mirror or a private registry
 * is asked instead of npmjs.org. Project and global npmrc files are not read. The other three addresses are
 * the ones the agents' own updaters ask; no installed version is sent along.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { fetchPackument, parseNpmrc, registryFor, type NpmrcConfig } from '@gjsify/npm-registry';

import {
  isNewerVersion,
  LATEST_CHECK_INTERVAL_MS,
  latestAdapterVersions,
  type KnownReleases,
  type LatestVersionsCache,
  type Release,
} from './adapter-update.ts';
import { versionIn, type VersionSource } from './program-update.ts';

const ADDRESS: Readonly<Record<'claude' | 'opencode' | 'pi', string>> = {
  claude: 'https://downloads.claude.ai/claude-code-releases/latest',
  opencode: 'https://opencode.ai/update/api/latest/cli/npm',
  pi: 'https://pi.dev/api/latest-version',
};

/** One quick try: a silent network must not hold up `lotsman agents`; tomorrow's check tries again. */
const TIMEOUT_MS = 5000;

/** What the cache files a source's answer under: the package's name, or the address. */
export function sourceName(source: VersionSource): string {
  return source.kind === 'package' ? source.name : ADDRESS[source.kind];
}

export function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readCache(file: string): LatestVersionsCache | null {
  const text = readText(file);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as Partial<LatestVersionsCache>;
    if (
      typeof parsed.checkedAt !== 'number' ||
      typeof parsed.versions !== 'object' ||
      parsed.versions === null
    ) {
      return null;
    }
    const versions: Record<string, string> = {};
    for (const [name, version] of Object.entries(parsed.versions)) {
      if (typeof version === 'string') versions[name] = version;
    }
    const releases = readReleases(parsed.releases);
    return { checkedAt: parsed.checkedAt, versions, ...(releases ? { releases } : {}) };
  } catch {
    return null;
  }
}

function readReleases(value: unknown): Record<string, KnownReleases> | null {
  if (typeof value !== 'object' || value === null) return null;
  const out: Record<string, KnownReleases> = {};
  for (const [name, entry] of Object.entries(value as Record<string, Partial<KnownReleases> | null>)) {
    if (typeof entry?.askedAt !== 'number' || !Array.isArray(entry.list)) continue;
    const list = (entry.list as Partial<Release>[]).flatMap(({ version, at }) =>
      typeof version === 'string' && typeof at === 'number' ? [{ version, at }] : [],
    );
    out[name] = { askedAt: entry.askedAt, list };
  }
  return out;
}

/** Atomic and quiet: a cache that cannot be written only means the sources are asked again next time. */
function writeCache(file: string, entry: LatestVersionsCache): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    // Regenerable; see above.
  }
}

/** The person's npm user config: `npm_config_userconfig` if set, else `~/.npmrc`. */
function userNpmrc(env: NodeJS.ProcessEnv): NpmrcConfig | undefined {
  const text = readText(env['npm_config_userconfig'] || join(homedir(), '.npmrc'));
  return text === null ? undefined : parseNpmrc(text);
}

/**
 * Whether the person's npm settings already say how old a release has to be (`before`, `min-release-age`), in
 * the environment, the user config or the global one of `prefix`. Only that is looked for.
 */
export function hasOwnAgeRule(prefix: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  // npm takes its variables in any case, and `-` for `_`.
  const set = new Map(
    Object.entries(env).map(([name, value]) => [name.toLowerCase().replaceAll('-', '_'), value]),
  );
  if (set.has('npm_config_before') || set.has('npm_config_min_release_age')) return true;
  const files = [
    set.get('npm_config_userconfig') || join(homedir(), '.npmrc'),
    set.get('npm_config_globalconfig') || (prefix === null ? null : join(prefix, 'etc', 'npmrc')),
  ].filter((file) => file !== null);
  return files.some((file) => /^[ \t]*(before|min-release-age)[ \t]*=/m.test(readText(file) ?? ''));
}

/**
 * The registry npm would ask for `name`: a scope's own registry from the user config first, then
 * `npm_config_registry`, then the config's default (npmjs.org when nothing is set).
 */
export function registryOf(name: string, npmrc: NpmrcConfig | undefined, env: NodeJS.ProcessEnv): string {
  const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')) : null;
  if (scope !== null && npmrc?.scopes[scope]) return registryFor(name, npmrc);
  const fromEnv = env['npm_config_registry']?.trim();
  if (fromEnv) return fromEnv.endsWith('/') ? fromEnv : `${fromEnv}/`;
  return registryFor(name, npmrc);
}

/** The version in an updater's answer: plain text (Claude Code), or JSON with a `version`. */
export function versionInAnswer(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { version?: unknown } | null;
    if (typeof parsed?.version === 'string') return versionIn(parsed.version);
  } catch {
    // Not JSON: the bare version.
  }
  return versionIn(text.slice(0, 64));
}

async function askAddress(address: string): Promise<string | null> {
  const response = await fetch(address, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return versionInAnswer(await response.text());
}

export interface LatestLookup {
  readonly cacheFile: string;
  readonly now?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly force?: boolean;
  /** Injected for tests. */
  readonly ask?: (source: VersionSource) => Promise<string | null>;
}

/** The newest version by `sourceName`. A source that did not answer keeps its earlier answer, if any. */
export async function latestVersions(
  sources: readonly VersionSource[],
  lookup: LatestLookup,
): Promise<Map<string, string>> {
  if (sources.length === 0) return new Map();
  const env = lookup.env ?? process.env;
  const npmrc = userNpmrc(env);
  const byName = new Map(sources.map((source) => [sourceName(source), source]));
  const ask =
    lookup.ask ??
    (async (source: VersionSource): Promise<string | null> => {
      if (source.kind !== 'package') return askAddress(ADDRESS[source.kind]);
      const packument = await fetchPackument(source.name, {
        npmrc,
        registry: registryOf(source.name, npmrc, env),
        retries: 0,
        timeoutMs: TIMEOUT_MS,
      });
      return packument['dist-tags']['latest'] ?? null;
    });
  return latestAdapterVersions([...byName.keys()], {
    now: lookup.now ?? Date.now(),
    readCache: () => readCache(lookup.cacheFile),
    writeCache: (entry) => writeCache(lookup.cacheFile, entry),
    fetchLatest: (name) => ask(byName.get(name)!),
    ...(lookup.force ? { force: true } : {}),
  });
}

/** When the sources were last asked, or `null`. */
export function lastChecked(cacheFile: string): number | null {
  return readCache(cacheFile)?.checkedAt ?? null;
}

/** How many releases per program are kept: enough to find one that is old enough. */
const RELEASES_KEPT = 20;

/** A registry's document with its times is megabytes for a package with many releases. */
const RELEASES_TIMEOUT_MS = 30_000;

/** The part of a registry's full document that is read. */
export interface PackageTimes {
  readonly versions: Readonly<Record<string, { readonly deprecated?: unknown }>>;
  readonly time?: Readonly<Record<string, string>>;
}

/** The finished releases of a package that were not withdrawn, newest last. */
export function releasesOf(document: PackageTimes): Release[] {
  return Object.entries(document.versions)
    .flatMap(([version, { deprecated }]) => {
      const at = Date.parse(document.time?.[version] ?? '');
      return deprecated || version.includes('-') || Number.isNaN(at) ? [] : [{ version, at }];
    })
    .sort((a, b) => (isNewerVersion(a.version, b.version) ? 1 : -1))
    .slice(-RELEASES_KEPT);
}

export interface ReleaseLookup {
  readonly cacheFile: string;
  readonly now?: number;
  readonly env?: NodeJS.ProcessEnv;
  /** Ask again, also about a release that is known: it may have been withdrawn since. */
  readonly force?: boolean;
  /** Injected for tests. */
  readonly releases?: (source: VersionSource) => Promise<readonly Release[]>;
}

/** OpenCode's service names only its newest release; the package it names there lists all, with their times. */
const OPENCODE_PACKAGE = '@opencode/cli';

/**
 * The releases with their times, for an update nobody presses a button for. Asked only for a program whose
 * newest version is newer than the installed one, and once per release: a list with its times is megabytes.
 *
 * The list is the whole truth: what it no longer holds was withdrawn. So with `force`, right before something
 * is installed, a source that does not answer has no releases, whatever was known before.
 */
export async function releasesFor(
  sources: readonly { readonly source: VersionSource; readonly latest: string }[],
  lookup: ReleaseLookup,
): Promise<Map<string, readonly Release[]>> {
  const env = lookup.env ?? process.env;
  const now = lookup.now ?? Date.now();
  const cache = readCache(lookup.cacheFile);
  const known: Record<string, KnownReleases> = { ...cache?.releases };
  const ask =
    lookup.releases ??
    (async (source: VersionSource): Promise<readonly Release[]> => {
      const name = source.kind === 'package' ? source.name : OPENCODE_PACKAGE;
      const npmrc = userNpmrc(env);
      const document = await fetchPackument(name, {
        npmrc,
        registry: registryOf(name, npmrc, env),
        retries: 0,
        timeoutMs: RELEASES_TIMEOUT_MS,
        fullMetadata: true,
      });
      return releasesOf(document as PackageTimes);
    });
  const out = new Map<string, readonly Release[]>();
  let changed = false;
  for (const { source, latest } of sources) {
    const name = sourceName(source);
    const before = known[name];
    // A list without the newest version is a registry that lags behind: asked again tomorrow, not every hour.
    const fresh =
      before !== undefined &&
      (before.list.some(({ version }) => version === latest) ||
        Math.abs(now - before.askedAt) < LATEST_CHECK_INTERVAL_MS);
    if (fresh && !lookup.force) {
      out.set(name, before.list);
      continue;
    }
    try {
      const list = await ask(source);
      out.set(name, list);
      known[name] = { askedAt: now, list };
      changed = true;
    } catch {
      // No age, no update by itself; asked again next time.
    }
  }
  if (changed && cache) writeCache(lookup.cacheFile, { ...cache, releases: known });
  return out;
}

/** Whether the daily question is due, for a window that stays open for days. */
export function checkIsDue(cacheFile: string, now: number = Date.now()): boolean {
  const at = lastChecked(cacheFile);
  return at === null || now - at >= LATEST_CHECK_INTERVAL_MS || at > now;
}
