/**
 * Gather the facts `detectAgents` reasons about. This is the impure half: it walks PATH, asks the host,
 * spawns `--version` and stats a file. Nothing here decides anything.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUNDLED_AGENTS, bundledProgram, type BundledAgent } from './catalog.ts';
import { detectAgents, parseVersionOutput, type AgentFacts } from './detect.ts';
import { parseNodeMajor } from '../failure.ts';
import { effectiveCatalog } from './install.ts';
import { adapterSetupFor } from './host-agents.ts';
import { isolationDirs } from './isolation.ts';
import { LAUNCHERS } from './launcher.ts';
import { inLinkedWorktree, shortLived, type CwdFacts, type ShortLived } from '../cwd.ts';
import type { LotsmanPaths } from '../paths.ts';
import type { ResolveContext } from './resolve.ts';
import {
  FLATPAK_SPAWN,
  currentSandboxFacts,
  hostCwdArgv,
  isSandboxed,
  toHostCommand,
  type SandboxFacts,
} from './sandbox.ts';
import { parseHostProbeOutput, which, whichAsync, type AgentCommand } from './stdio.ts';

const VERSION_TIMEOUT_MS = 5000;

/** First non-empty line of `<program> --version`, or `null` for any failure. */
function readVersion(launcher: AgentCommand, program: string): string | null {
  // Inside a Flatpak the found path is a host path, so the call is routed through the same rewrite the
  // agent itself goes through; outside one `toHostCommand` returns the command unchanged.
  const command = toHostCommand({ ...launcher, program, args: ['--version'] }, currentSandboxFacts());
  const result = spawnSync(command.program, command.args, {
    env: { ...process.env, ...command.env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: VERSION_TIMEOUT_MS,
  });
  if (result.status !== 0) return null;
  return parseVersionOutput(result.stdout ?? '');
}

const NO_HOST: SandboxFacts = { flatpakInfoExists: false };

/**
 * `readVersions: false` skips the `--version` spawn (up to 5 s per launcher). Detection needs only the
 * path; the version is cosmetic, so the preferences dialog asks for none.
 *
 * `probeHost: false` also skips the one other child: inside a Flatpak, `which` asks the host's shell
 * (`flatpak-spawn`, up to 5 s per launcher) when the sandbox's own PATH has nothing. Outside a Flatpak
 * there is no such question, so the flag changes nothing there.
 */
export function gatherAgentFacts(
  launchers: readonly AgentCommand[] = LAUNCHERS,
  readVersions = true,
  probeHost = true,
  catalog: readonly BundledAgent[] = BUNDLED_AGENTS,
): AgentFacts[] {
  return launchers.map((launcher): AgentFacts => {
    const hostPath = which(launcher.program, process.env, probeHost ? currentSandboxFacts() : NO_HOST);
    const entry = catalog.find((candidate) => candidate.id === launcher.id);
    // Only when the adapter is missing: is the agent itself there, so its adapter can be offered (ADR 0038)?
    const companion = hostPath === null ? adapterSetupFor(launcher.id)?.companion : undefined;
    return {
      id: launcher.id,
      hostPath,
      ...(companion
        ? { companionPath: which(companion, process.env, probeHost ? currentSandboxFacts() : NO_HOST) }
        : {}),
      hostVersion: hostPath === null || !readVersions ? null : readVersion(launcher, hostPath),
      bundledExists: entry !== undefined && existsSync(bundledProgram(entry)),
    };
  });
}

/**
 * The facts without a blocking child: every host question is awaited, and no `--version` is read. The
 * answer a surface shows after the cheap `gatherResolveContext(paths, false, false)` has been drawn.
 */
export async function gatherAgentFactsAsync(
  launchers: readonly AgentCommand[] = LAUNCHERS,
  catalog: readonly BundledAgent[] = BUNDLED_AGENTS,
): Promise<AgentFacts[]> {
  return Promise.all(
    launchers.map(async (launcher): Promise<AgentFacts> => {
      const entry = catalog.find((candidate) => candidate.id === launcher.id);
      const hostPath = await whichAsync(launcher.program);
      const companion = hostPath === null ? adapterSetupFor(launcher.id)?.companion : undefined;
      return {
        id: launcher.id,
        hostPath,
        ...(companion ? { companionPath: await whichAsync(companion) } : {}),
        hostVersion: null,
        bundledExists: entry !== undefined && existsSync(bundledProgram(entry)),
      };
    }),
  );
}

export async function gatherResolveContextAsync(paths: LotsmanPaths): Promise<ResolveContext> {
  const catalog = effectiveCatalog(paths.dataDir);
  return resolveContextFrom(paths, await gatherAgentFactsAsync(LAUNCHERS, catalog), catalog);
}

/** The impure half of resolution: probe this machine once, and say where a bundled copy keeps its state. */
export function gatherResolveContext(
  paths: LotsmanPaths,
  readVersions = true,
  probeHost = true,
): ResolveContext {
  const catalog = effectiveCatalog(paths.dataDir);
  return resolveContextFrom(paths, gatherAgentFacts(LAUNCHERS, readVersions, probeHost, catalog), catalog);
}

function resolveContextFrom(
  paths: LotsmanPaths,
  facts: readonly AgentFacts[],
  catalog: readonly BundledAgent[],
): ResolveContext {
  return {
    detections: detectAgents(facts, catalog),
    catalog,
    isolationFor: (id) => isolationDirs(paths.dataDir, id),
    bundledAvailable: (id) => {
      const entry = catalog.find((candidate) => candidate.id === id);
      return entry !== undefined && existsSync(bundledProgram(entry));
    },
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The facts `resolveCwd` reasons about. Inside a Flatpak the host is asked once, synchronously and
 * bounded, like the agent probe — it runs before the window exists, so nothing is drawn yet to freeze.
 * An unanswered host is `null`, and `resolveCwd` falls through to `$HOME`.
 */
export function gatherCwdFacts(env: NodeJS.ProcessEnv = process.env): CwdFacts {
  const sandbox = currentSandboxFacts();
  const argv = hostCwdArgv(sandbox);
  let hostCwd: string | null = null;
  if (argv) {
    const result = spawnSync(FLATPAK_SPAWN, argv, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: VERSION_TIMEOUT_MS,
    });
    if (result.status === 0) hostCwd = parseHostProbeOutput(result.stdout ?? '');
  }
  return {
    sandboxed: isSandboxed(sandbox),
    processCwd: process.cwd(),
    hostCwd,
    home: env['HOME']?.trim() || homedir() || null,
    exists: isDirectory,
  };
}

/**
 * Whether `path` is surely no folder on this machine. **Only a plain "not there" counts**: a disk that does
 * not answer or a folder that may not be read is no reason to say it was deleted. In a Flatpak only the home
 * folder is seen as the host sees it, so nothing is claimed about the rest.
 */
export function folderGone(
  path: string,
  facts: SandboxFacts = currentSandboxFacts(),
  home: string = homedir(),
): boolean {
  if (isSandboxed(facts) && path !== home && !path.startsWith(`${home}/`)) return false;
  try {
    return !statSync(path).isDirectory();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
}

/** Make the folder of a session again, with the ones above it. Only for a tap of the person's (ADR 0045). */
export function makeFolder(path: string): void {
  mkdirSync(path, { recursive: true });
}

/** The `.git` in `dir`: `'folder'`, what the file says, or `null`. */
function gitAt(dir: string): string | null {
  const git = join(dir, '.git');
  try {
    return statSync(git).isDirectory() ? 'folder' : readFileSync(git, 'utf8');
  } catch {
    return null;
  }
}

/**
 * `inLinkedWorktree` on this machine. Such a folder belongs to one piece of work, so no new chat starts there by
 * itself (ADR 0068). By git alone, whatever `shortLived` says of the place it is in.
 */
export const isLinkedWorktree = (path: string): boolean => inLinkedWorktree(path, gitAt);

/** `shortLived` on this machine. */
export function shortLivedFolder(path: string, env: NodeJS.ProcessEnv = process.env): ShortLived | null {
  return shortLived(path, {
    temporary: [tmpdir(), '/tmp', '/var/tmp', env['XDG_CACHE_HOME'] || join(homedir(), '.cache')],
    gitAt,
  });
}

/** Node's major version on this machine, `null` when `node` is not found or answers nothing readable. */
export function gatherNodeMajor(): number | null {
  const result = spawnSync('node', ['--version'], { encoding: 'utf8', timeout: VERSION_TIMEOUT_MS });
  if (result.error || result.status !== 0) return null;
  return parseNodeMajor(result.stdout ?? '');
}
