/**
 * Gather the facts `adapterUpdates` reasons about (issue #433): the installed adapter's version from its
 * own `package.json`, and the registry's latest version, asked at most once a day. Nothing here decides.
 *
 * Only the package names leave the machine. The registry is the one the person's npm would use (a scope's
 * registry and the default from the user config, `npm_config_registry`), so a mirror or a private registry
 * is asked instead of npmjs.org. Project and global npmrc files are not read.
 * Inside a Flatpak the host's adapter path may not be readable; its version then reads as unknown and no
 * update is offered, never a wrong one.
 */

import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { fetchPackument, parseNpmrc, registryFor, type NpmrcConfig } from '@gjsify/npm-registry';

import {
  adapterPackageFor,
  adapterUpdates,
  installedPackage,
  installedPackageVersion,
  latestAdapterVersions,
  type AdapterUpdate,
  type LatestVersionsCache,
} from './adapter-update.ts';
import type { AgentDetection } from './detect.ts';

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** The version of the adapter package behind `bin` (symlinks resolved), or `null` when unreadable. */
export function readAdapterVersion(bin: string, packageName: string): string | null {
  try {
    return installedPackageVersion(realpathSync(bin), packageName, readText);
  } catch {
    return null;
  }
}

/** Installed adapter versions by agent id, for the host adapters lotsman knows a package for. */
export function installedAdapterVersions(detections: readonly AgentDetection[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const detection of detections) {
    const packageName = adapterPackageFor(detection.id);
    if (detection.source !== 'host' || detection.path === null || packageName === null) continue;
    const version = readAdapterVersion(detection.path, packageName);
    if (version !== null) out.set(detection.id, version);
  }
  return out;
}

/** An installed adapter's version and when its `package.json` was last written (ISO), the install's time. */
export interface AdapterStamp {
  readonly version: string;
  readonly changedAt: string;
}

/**
 * The host adapters' stamps by agent id: what a window compares to notice an adapter changed on disk, and
 * when (`npm` writes the manifest on install, so its mtime is the change, not the time of the look).
 */
export function adapterStamps(detections: readonly AgentDetection[]): Map<string, AdapterStamp> {
  const out = new Map<string, AdapterStamp>();
  for (const detection of detections) {
    const packageName = adapterPackageFor(detection.id);
    if (detection.source !== 'host' || detection.path === null || packageName === null) continue;
    try {
      const found = installedPackage(realpathSync(detection.path), packageName, readText);
      if (found === null) continue;
      out.set(detection.id, {
        version: found.version,
        changedAt: statSync(found.manifest).mtime.toISOString(),
      });
    } catch {
      // Unreadable now (an npm run in progress, a Flatpak without the host path): no stamp, not a change.
    }
  }
  return out;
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

/** Atomic and quiet: a cache that cannot be written only means the registry is asked again next time. */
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

/** One quick try: a silent network must not hold up `lotsman agents`; tomorrow's check tries again. */
const REGISTRY_TIMEOUT_MS = 5000;

/**
 * The adapter updates to offer. Never rejects: an unreachable registry, an unreadable cache or adapter
 * reads as "nothing to offer".
 */
export async function gatherAdapterUpdates(
  detections: readonly AgentDetection[],
  cacheFile: string,
  now: number = Date.now(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AdapterUpdate[]> {
  try {
    const installed = installedAdapterVersions(detections);
    const packages = [...installed.keys()].map((id) => adapterPackageFor(id)!);
    if (packages.length === 0) return [];
    const npmrc = userNpmrc(env);
    const latest = await latestAdapterVersions(packages, {
      now,
      readCache: () => readCache(cacheFile),
      writeCache: (entry) => writeCache(cacheFile, entry),
      fetchLatest: async (name) => {
        const packument = await fetchPackument(name, {
          npmrc,
          registry: registryOf(name, npmrc, env),
          retries: 0,
          timeoutMs: REGISTRY_TIMEOUT_MS,
        });
        return packument['dist-tags']['latest'] ?? null;
      },
    });
    return adapterUpdates(detections, installed, latest);
  } catch {
    return [];
  }
}
