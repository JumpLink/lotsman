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

import { latestAdapterVersions, type LatestVersionsCache } from './adapter-update.ts';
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
    return { checkedAt: parsed.checkedAt, versions };
  } catch {
    return null;
  }
}

/** Atomic and quiet: a cache that cannot be written only means the sources are asked again next time. */
function writeCache(file: string, entry: LatestVersionsCache): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.tmp`;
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
