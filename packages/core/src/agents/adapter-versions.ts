/**
 * Gather the facts `adapterUpdates` reasons about (issue #433): the installed adapter's version from its
 * own `package.json`, and the registry's latest version, asked at most once a day. Nothing here decides.
 *
 * Only the package names leave the machine. The registry is the one the person's npm would use
 * (`~/.npmrc`, `npm_config_registry`), so a mirror or a private registry is asked instead of npmjs.org.
 * Inside a Flatpak the host's adapter path may not be readable; its version then reads as unknown and no
 * update is offered, never a wrong one.
 */

import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { fetchPackument, parseNpmrc, type NpmrcConfig } from '@gjsify/npm-registry';

import {
  adapterPackageFor,
  adapterUpdates,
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

/** Installed adapter versions by agent id, for the host adapters lotsman knows a package for. */
export function installedAdapterVersions(detections: readonly AgentDetection[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const detection of detections) {
    const packageName = adapterPackageFor(detection.id);
    if (detection.source !== 'host' || detection.path === null || packageName === null) continue;
    let resolved: string;
    try {
      resolved = realpathSync(detection.path);
    } catch {
      continue;
    }
    const version = installedPackageVersion(resolved, packageName, readText);
    if (version !== null) out.set(detection.id, version);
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

function userNpmrc(): NpmrcConfig | undefined {
  const text = readText(join(homedir(), '.npmrc'));
  return text === null ? undefined : parseNpmrc(text);
}

/**
 * The adapter updates to offer. Never rejects: an unreachable registry, an unreadable cache or adapter
 * reads as "nothing to offer".
 */
export async function gatherAdapterUpdates(
  detections: readonly AgentDetection[],
  cacheFile: string,
  now: number = Date.now(),
): Promise<AdapterUpdate[]> {
  try {
    const installed = installedAdapterVersions(detections);
    const packages = [...installed.keys()].map((id) => adapterPackageFor(id)!);
    if (packages.length === 0) return [];
    const npmrc = userNpmrc();
    const latest = await latestAdapterVersions(packages, {
      now,
      readCache: () => readCache(cacheFile),
      writeCache: (entry) => writeCache(cacheFile, entry),
      fetchLatest: async (name) =>
        (await fetchPackument(name, { npmrc, retries: 1 }))['dist-tags']['latest'] ?? null,
    });
    return adapterUpdates(detections, installed, latest);
  } catch {
    return [];
  }
}
