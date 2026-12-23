/**
 * Look at the agents' programs on this machine: where they are, which version, who installed them and
 * what is newer (ADR 0054). The impure half of `program-install.ts` and `program-update.ts`; it decides
 * nothing and installs nothing.
 *
 * Inside a Flatpak a program under the host's `/usr` cannot be read; what cannot be read earns no offer,
 * never a wrong one.
 */

import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { installedPackage } from './adapter-update.ts';
import { agentVersion } from './agent-version.ts';
import { bundledProgram, type BundledAgent } from './catalog.ts';
import {
  hasOwnAgeRule,
  latestVersions,
  readText,
  releasesFor,
  sourceName,
  type LatestLookup,
  type ReleaseLookup,
} from './latest-versions.ts';
import { classifyInstall, KNOWN_PROGRAMS, type KnownProgram, type ProgramFacts } from './program-install.ts';
import {
  unattendedPlan,
  updatePlan,
  updatesItself,
  versionIn,
  versionSource,
  type ProgramState,
  type VersionSource,
} from './program-update.ts';
import { whichAsync } from './stdio.ts';

function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** A launcher script is small; a program of 300 MB is not read to find that out. */
const SCRIPT_MAX_BYTES = 64 * 1024;

/** What a pnpm (or other cmd-shim) launcher script starts, or `null`. */
export function shimTarget(shim: string, text: string): string | null {
  const named = /^# cmd-shim-target=(.+)$/m.exec(text)?.[1]?.trim();
  if (named) return named;
  const relative = /"\$basedir\/([^"]*node_modules\/[^"]+)"/.exec(text)?.[1];
  return relative ? resolve(dirname(shim), relative) : null;
}

/** The npm package of one of `names` behind the program at `path`, through links, shims and Volta. */
export function packageBehind(
  path: string,
  names: readonly string[],
): { readonly name: string; readonly version: string; readonly manifest: string } | null {
  const real = attempt(() => realpathSync(path));
  if (real === null) return null;
  const starts = [real];
  if ((attempt(() => statSync(real).size) ?? Infinity) <= SCRIPT_MAX_BYTES) {
    const target = shimTarget(real, readText(real) ?? '');
    if (target) starts.push(target);
  }
  for (const name of names) {
    if (/[/\\]volta-shim$/.test(real)) {
      // One shim program stands for every tool; the packages lie beside it.
      const root = join(dirname(dirname(real)), 'tools', 'image', 'packages', name, 'lib', 'node_modules');
      starts.push(join(root, name, 'bin'));
    }
    for (const start of starts) {
      const found = installedPackage(start, name, readText);
      if (found) return { name, ...found };
    }
  }
  return null;
}

/** The version Pi's own installer has active, when `real` is its launcher (`<dir>/bin/pi`). */
function managedPi(known: KnownProgram, real: string | null): string | null {
  if (known.key !== 'pi' || real === null) return null;
  const text = readText(join(dirname(dirname(real)), 'install', 'current-version'));
  return text === null ? null : versionIn(text);
}

function mayWrite(directory: string): boolean {
  return attempt(() => (accessSync(directory, constants.W_OK), true)) ?? false;
}

/** The Claude Code version the adapter's SDK carries, looked for where Node would find the SDK. */
function carriedClaude(manifest: string): string | null {
  const real = attempt(() => realpathSync(manifest)) ?? manifest;
  for (let dir = dirname(real); dir !== dirname(dir); dir = dirname(dir)) {
    const text = readText(join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'));
    if (text === null) continue;
    const version = attempt(() => (JSON.parse(text) as { claudeCodeVersion?: unknown }).claudeCodeVersion);
    return typeof version === 'string' ? version : null;
  }
  return null;
}

export interface ProgramReader {
  readonly which?: (program: string) => Promise<string | null>;
  /** What `--version` prints. */
  readonly printed?: (known: KnownProgram, path: string) => Promise<string | null>;
}

const printedVersion = (known: KnownProgram, path: string): Promise<string | null> =>
  agentVersion({ id: known.agentId, title: known.program, program: path, args: [] }, path);

interface Found {
  readonly facts: ProgramFacts;
  readonly version: string | null;
}

async function find(known: KnownProgram, reader: ProgramReader): Promise<Found | null> {
  const path = await (reader.which ?? whichAsync)(known.program);
  if (path === null) return null;
  const real = attempt(() => realpathSync(path));
  const behind = packageBehind(path, known.packages);
  const managed = managedPi(known, real);
  const facts: ProgramFacts = {
    path,
    real,
    package: behind,
    managedPi: managed,
    writable: mayWrite(dirname(behind ? dirname(behind.manifest) : (real ?? path))),
  };
  const version =
    managed ?? behind?.version ?? versionIn((await (reader.printed ?? printedVersion)(known, path)) ?? '');
  return { facts, version };
}

/** The version of one program now, for the look after an update. */
export async function programVersion(
  known: KnownProgram,
  reader: ProgramReader = {},
): Promise<string | null> {
  const found = await find(known, reader);
  if (found === null) return null;
  // A manifest says what npm wrote; only running it says that it starts.
  const printed = versionIn((await (reader.printed ?? spokenVersion)(known, found.facts.path)) ?? '');
  // `pi-acp --version` prints nothing: for an adapter the handshake is what proves it.
  return known.part === 'adapter' ? found.version : printed;
}

/** `--version` of the program itself, never the manifest beside it. */
const spokenVersion = (known: KnownProgram, path: string): Promise<string | null> =>
  agentVersion({ id: known.agentId, title: known.program, program: path, args: [] }, path, false);

export interface ProgramLookup extends LatestLookup, ProgramReader, Pick<ReleaseLookup, 'releases'> {
  /** Lotsman's own copies (`effectiveCatalog`); those that exist are listed. */
  readonly bundled?: readonly BundledAgent[];
  readonly home?: string | null;
  /** Ask nobody for newer versions: only what is installed. */
  readonly offline?: boolean;
  /** Also look up how old the newer releases are, for updates "by itself". */
  readonly ages?: boolean;
}

/** Every known program that is installed. Never rejects. */
export async function gatherPrograms(lookup: ProgramLookup): Promise<ProgramState[]> {
  const found = await Promise.all(
    KNOWN_PROGRAMS.map(async (known) => ({ known, found: await find(known, lookup).catch(() => null) })),
  );
  const installed = found.flatMap(({ known, found: it }) =>
    it === null ? [] : [{ known, ...it, install: classifyInstall(known, it.facts) }],
  );
  const sources = installed.map((it) => versionSource(it.known, it.install, it.facts.package?.name ?? null));
  const latest = lookup.offline
    ? new Map<string, string>()
    : await latestVersions(
        sources.filter((source) => source !== null),
        lookup,
      ).catch(() => new Map<string, string>());
  const home = lookup.home === undefined ? homedir() : lookup.home;
  const states = installed.map(({ known, facts, version, install }, index): ProgramState => {
    const source = sources[index] ?? null;
    const newest = source === null ? null : (latest.get(sourceName(source)) ?? null);
    const packageName = facts.package?.name ?? null;
    return {
      known,
      path: facts.path,
      version,
      install,
      latest: newest,
      carries: known.key === 'claude:adapter' && facts.package ? carriedClaude(facts.package.manifest) : null,
      updatesItself: updatesItself(known, install),
      plan: updatePlan({ known, path: facts.path, version, install, packageName, latest: newest, home }),
      packageName,
      ...(install.owner === 'npm' && hasOwnAgeRule(install.prefix, lookup.env) ? { ownAgeRule: true } : {}),
    };
  });
  const aged = lookup.ages ? await withReleases(states, sources, lookup) : states;
  return [...aged, ...bundledStates(lookup.bundled ?? [])];
}

/** With the releases of every program Lotsman could update by itself to the newest one. */
async function withReleases(
  states: readonly ProgramState[],
  sources: readonly (VersionSource | null)[],
  lookup: ProgramLookup,
): Promise<ProgramState[]> {
  const wanted = states.map((state, index) => {
    const source = sources[index] ?? null;
    const { latest } = state;
    return source !== null && latest !== null && unattendedPlan(state, latest) !== null
      ? { source, latest }
      : null;
  });
  const releases = await releasesFor(
    wanted.filter((it) => it !== null),
    lookup,
  ).catch(() => new Map<string, never>());
  return states.map((state, index) => {
    const it = wanted[index];
    const found = it ? releases.get(sourceName(it.source)) : undefined;
    return found ? { ...state, releases: found } : state;
  });
}

function bundledStates(catalog: readonly BundledAgent[]): ProgramState[] {
  return catalog.flatMap((entry) => {
    const known = KNOWN_PROGRAMS.find((candidate) => candidate.key === entry.id);
    const path = bundledProgram(entry);
    if (!known || !existsSync(path)) return [];
    return [
      {
        known: { ...known, key: `${known.key}:bundled` },
        path,
        version: entry.version,
        install: { owner: 'bundled', manager: null, prefix: null },
        latest: null,
        carries: null,
        updatesItself: false,
        plan: null,
      } satisfies ProgramState,
    ];
  });
}

/** What a program looked like and when it was put there; see `programStamps`. */
export interface AdapterStamp {
  readonly version: string;
  readonly changedAt: string;
}

/**
 * By agent id, what a window compares to notice that a program its chats run changed on disk, and when:
 * the installer writes the file, so its time is the change, not the time of the look. A package has its
 * manifest's version and time; a single binary its inode and the time that inode appeared, because an
 * unpacked archive carries an mtime of its own. Two programs of one agent (Pi and its adapter) are one
 * stamp with the later time.
 */
export function programStamps(
  programs: readonly { readonly known: KnownProgram; readonly path: string }[],
): Map<string, AdapterStamp> {
  const out = new Map<string, AdapterStamp>();
  const unreadable = new Set<string>();
  for (const { known, path } of programs) {
    if (!known.inChats || known.key.endsWith(':bundled')) continue;
    const stamp = attempt((): AdapterStamp => {
      const behind = packageBehind(path, known.packages);
      if (behind)
        return { version: behind.version, changedAt: statSync(behind.manifest).mtime.toISOString() };
      const file = statSync(path);
      return { version: `${file.ino}:${file.size}`, changedAt: file.ctime.toISOString() };
    });
    if (stamp === null) {
      // An npm run in progress: no stamp for this agent now, which is not a change.
      unreadable.add(known.agentId);
      continue;
    }
    const other = out.get(known.agentId);
    out.set(
      known.agentId,
      other === undefined
        ? stamp
        : {
            version: `${other.version}, ${stamp.version}`,
            changedAt: other.changedAt > stamp.changedAt ? other.changedAt : stamp.changedAt,
          },
    );
  }
  for (const id of unreadable) out.delete(id);
  return out;
}
