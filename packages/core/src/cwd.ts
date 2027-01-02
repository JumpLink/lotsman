/**
 * Where a new conversation runs — pure over facts, like `agents/detect.ts`.
 *
 * `LOTSMAN_CWD` wins, then the directory the person started lotsman from, then `$HOME`. "The directory
 * lotsman was started from" is two different questions: outside a Flatpak it is `process.cwd()`; inside
 * one the sandbox's own cwd is the app's, not the person's, so the host is asked (`hostCwd`, gathered by
 * `probe.ts`). A candidate that is not an absolute path to something that exists falls through to the
 * next one: a session whose `cwd` is gone would fail at `session/new` with a message about a path the
 * person never typed.
 */

import { envKnob } from './env.ts';

export interface CwdFacts {
  /** Whether lotsman runs inside a Flatpak, i.e. whether `hostCwd` is the one to believe. */
  readonly sandboxed: boolean;
  /** `process.cwd()`. */
  readonly processCwd: string;
  /** The host shell's cwd, or `null` when it could not be asked. Only read when `sandboxed`. */
  readonly hostCwd: string | null;
  readonly home: string | null;
  /** Whether a directory exists. Injected so the rule is testable without a filesystem. */
  readonly exists: (path: string) => boolean;
}

/** The directory a new conversation starts in, or `null` when no candidate exists (no `$HOME` either). */
export function resolveCwd(env: Record<string, string | undefined>, facts: CwdFacts): string | null {
  const candidates = [envKnob(env, 'CWD'), facts.sandboxed ? facts.hostCwd : facts.processCwd, facts.home];
  for (const candidate of candidates) {
    if (candidate && candidate.startsWith('/') && facts.exists(candidate)) return candidate;
  }
  return null;
}

/** Why a folder may be gone before its chat is: it is temporary, or a linked git worktree. */
export type ShortLived = 'temporary' | 'worktree';

export interface ShortLivedFacts {
  /** Folders whose content something tidies up. */
  readonly temporary: readonly string[];
  /** `.git` in a folder: what the file says, `'folder'` for a folder, `null` when there is none. */
  readonly gitAt: (dir: string) => string | null;
}

/** Whether `path` is in a linked git worktree. The nearest `.git` decides. */
export function inLinkedWorktree(path: string, gitAt: ShortLivedFacts['gitAt']): boolean {
  for (let dir = path; dir !== ''; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    const git = gitAt(dir);
    // A submodule has such a file too, but it points to `modules`.
    if (git !== null) return /^gitdir:.*\/worktrees\/[^/]+\/?\s*$/.test(git);
  }
  return false;
}

/** Whether a chat in `path` is likely to lose its folder. Only a hint for the person: nothing is refused. */
export function shortLived(path: string, facts: ShortLivedFacts): ShortLived | null {
  if (facts.temporary.some((dir) => path === dir || path.startsWith(`${dir}/`))) return 'temporary';
  return inLinkedWorktree(path, facts.gitAt) ? 'worktree' : null;
}

/**
 * The path as a person reads it: home abbreviated to `~`. A path that merely starts with the same
 * letters (`/home/alice2`) is not under `/home/alice`, so the boundary is checked.
 */
export function displayCwd(cwd: string, home: string | null): string {
  if (!home || home === '/') return cwd;
  if (cwd === home) return '~';
  return cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
}
