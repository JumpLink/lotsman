/**
 * The git worktrees agents work in, and whether one is provably no longer needed (ADR 0057). Pure: the caller
 * runs git and hands its output over.
 *
 * **What cannot be told keeps a worktree.** Every reason to keep one is named, and only one without any reason
 * may be removed. Git's own check is not enough: `git worktree remove` deletes ignored files (a local settings
 * file, a data base) and edits hidden by `assume-unchanged` without a word.
 */

/** One entry of `git worktree list --porcelain`. */
export interface ListedWorktree {
  readonly path: string;
  readonly branch: string | null;
  readonly locked: boolean;
}

/** A repository's linked worktrees. Its main one, always the first, is never among them. */
export interface RepositoryWorktrees {
  readonly main: string;
  readonly linked: readonly ListedWorktree[];
}

export function worktreesFrom(porcelain: string): RepositoryWorktrees | null {
  const entries = porcelain
    .split(/\n\n+/)
    .map((block) => block.split('\n'))
    .flatMap((lines) => {
      const path = /^worktree (\/.*)$/.exec(lines[0] ?? '')?.[1];
      if (path === undefined) return [];
      const branch = lines.find((line) => line.startsWith('branch '))?.slice('branch '.length) ?? null;
      const has = (word: string): boolean =>
        lines.some((line) => line === word || line.startsWith(`${word} `));
      return [{ path, branch, locked: has('locked'), gone: has('prunable') }];
    });
  const [main, ...linked] = entries;
  if (!main) return null;
  return {
    main: main.path,
    linked: linked.filter(({ gone }) => !gone).map(({ path, branch, locked }) => ({ path, branch, locked })),
  };
}

/** The repository's name as a person knows it; a submodule's main one is `…/.git/modules/<name>`. */
export function repositoryName(main: string): string {
  const parts = main.split('/').filter((part) => part !== '' && part !== '.git');
  return (parts.at(-1) ?? main).replace(/\.git$/, '');
}

/** What git says about one worktree. */
export interface WorktreeState {
  readonly head: string;
  readonly branch: string | null;
  /** In the default branch, as far as was last fetched; `null` when no default branch is known. */
  readonly merged: boolean | null;
  readonly onDefaultBranch: boolean;
  /** Commits that no remote has; `null` when the repository has no remote, or that cannot be told. */
  readonly unpushed: number | null;
  /** Changed, staged or untracked files. */
  readonly changed: number;
  /** Ignored files and folders that no build makes again. */
  readonly localFiles: readonly string[];
  /** A merge, rebase or the like that is not finished. */
  readonly unfinished: boolean;
  readonly submodules: boolean;
  /** When git last wrote for it, in milliseconds. */
  readonly usedAt: number;
}

/** Folders that a build, a package manager or a test run makes again. Only as ignored folders, by exact name. */
export const REBUILT: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  'build',
  '_build',
  'builddir',
  'target',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.tox',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.cache',
  '.gjsify',
  '.flatpak-builder',
  '.gradle',
  '.next',
  '.nuxt',
  '.output',
  '.parcel-cache',
  '.svelte-kit',
  '.turbo',
  '.vite',
]);

const isRebuilt = (path: string): boolean =>
  path.endsWith('/') && REBUILT.has(path.slice(0, -1).split('/').at(-1) ?? '');

/** Git puts a name with unusual characters in quotes. For show, so what is inside stays as it is. */
const plainName = (path: string): string => (/^".*"$/.test(path) ? path.slice(1, -1) : path);

/**
 * `INSPECT_SCRIPT`'s output: a word and its value per line, git's status lines after a `|`. `null` when any part
 * is missing, the last line included, and when git answers for another folder than `path`: a `core.worktree` of
 * its own makes it look at a different tree and call that one clean.
 */
export function worktreeStateFrom(output: string, path: string): WorktreeState | null {
  const values = new Map<string, string[]>();
  let changed = 0;
  const localFiles: string[] = [];
  for (const line of output.split('\n')) {
    if (line.startsWith('|')) {
      const name = line.slice(4);
      if (!line.startsWith('|!! ')) changed += 1;
      else if (!isRebuilt(plainName(name))) localFiles.push(plainName(name));
      continue;
    }
    const space = line.indexOf(' ');
    const [word, value] = space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
    values.set(word, [...(values.get(word) ?? []), value]);
  }
  const one = (word: string): string | null => values.get(word)?.[0] ?? null;
  const head = one('head');
  const times = (values.get('time') ?? []).map(Number).filter((time) => time > 0);
  const status = one('status');
  if (!values.has('end') || status !== 'ok' || one('files') !== 'ok') return null;
  if (one('top') !== path || !head || times.length === 0) return null;
  const unpushed = one('unpushed');
  if (unpushed === null || !/^(none|\d+)$/.test(unpushed)) return null;
  const branch = one('branch') || null;
  const defaults = values.get('default') ?? [];
  const merges = values.get('merged') ?? [];
  // Cut off history, or a commit known by its tag: that no remote branch leads to it says nothing.
  const unclear = !merges.includes('yes') && (values.has('shallow') || values.has('tagged'));
  return {
    head,
    branch,
    merged: merges.includes('yes') ? true : merges.includes('no') && !unclear ? false : null,
    onDefaultBranch:
      branch !== null &&
      defaults.some(
        (ref) => ref === branch || ref.replace(/^refs\/remotes\/[^/]+\//, 'refs/heads/') === branch,
      ),
    unpushed: unpushed === 'none' || unclear ? null : Number(unpushed),
    changed,
    localFiles: [...localFiles, ...(values.get('hidden') ?? []).map(plainName)],
    unfinished: values.has('unfinished'),
    submodules: values.has('submodules'),
    usedAt: Math.max(...times) * 1000,
  };
}

/** A session whose folder is in a worktree. */
export interface WorktreeSession {
  readonly id: string;
  /** It works, waits, holds an agent, is about to be continued, or was used lately. */
  readonly goesOn: boolean;
}

export interface Worktree extends ListedWorktree {
  readonly repository: string;
  /** The repository's git folder, from where git removes it. */
  readonly common: string;
  /** `null` when git did not say, or not all of it. */
  readonly state: WorktreeState | null;
  readonly sessions: readonly WorktreeSession[];
  /** Whether a program works in it or was started from it; `null` when that cannot be told. */
  readonly inUse: boolean | null;
  /** Another worktree lies inside it. */
  readonly holdsAnother: boolean;
  /** Lotsman made it for a chat (ADR 0060), and it is provably still that one: saved before it goes (`saved-folder.ts`). */
  readonly own?: true;
}

/** Why a worktree stays, in the order a person should read it. */
export type KeptReason =
  | 'session'
  | 'program'
  | 'changed'
  | 'unfinished'
  | 'unmerged'
  | 'unpushed'
  | 'local-files'
  | 'default-branch'
  | 'no-branch'
  | 'locked'
  | 'submodules'
  | 'holds-another'
  | 'recent'
  | 'unknown';

/**
 * A worktree made a moment ago has no commit of its own, so its branch counts as merged, and the session that
 * works there may have its own folder elsewhere. A day without git tells the two apart.
 */
export const QUIET_MS = 24 * 60 * 60 * 1000;

/** Every reason to keep `worktree`. None: it may be removed. */
export function keptBecause(worktree: Worktree, now: number): readonly KeptReason[] {
  const { state, sessions, inUse, locked, holdsAnother } = worktree;
  const reasons: KeptReason[] = [];
  const keep = (when: boolean, reason: KeptReason): void => {
    if (when) reasons.push(reason);
  };
  keep(
    sessions.some(({ goesOn }) => goesOn),
    'session',
  );
  keep(inUse === true, 'program');
  if (state) {
    keep(state.changed > 0, 'changed');
    keep(state.unfinished, 'unfinished');
    keep(state.merged === false, 'unmerged');
    keep((state.unpushed ?? 0) > 0, 'unpushed');
    keep(state.localFiles.length > 0, 'local-files');
    keep(state.onDefaultBranch, 'default-branch');
    keep(state.branch === null, 'no-branch');
  }
  keep(locked, 'locked');
  keep(state?.submodules === true, 'submodules');
  keep(holdsAnother, 'holds-another');
  if (state) keep(now - state.usedAt < QUIET_MS, 'recent');
  keep(state === null || state.merged === null || inUse === null, 'unknown');
  return reasons;
}

export const isInside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/**
 * Which of `paths` a program works in or was started from, from `IN_USE_SCRIPT`'s output; `null` when it says
 * nothing about any program, which cannot be true, or when it was cut off.
 */
export function pathsInUse(output: string, paths: readonly string[]): ReadonlySet<string> | null {
  const [folders = '', started = '', end] = output.split('\n--\n');
  const places = [...folders.matchAll(/ \/proc\/\d+\/cwd -> (\/.*)$/gm)].map((match) => match[1]!);
  if (places.length === 0 || end === undefined) return null;
  for (const line of started.split('\0')) {
    const named = /^\/proc\/\d+\/cmdline:(\/.*)$/s.exec(line)?.[1];
    if (named !== undefined) places.push(named.replace(/\/$/, ''));
  }
  return new Set(
    paths.filter((path) => places.some((place) => isInside(place, path) || place === `${path} (deleted)`)),
  );
}

/** What `grep -E` looks for in command lines: any of `paths`, and what lies in them. */
export const pathPatterns = (paths: readonly string[]): string =>
  paths.map((path) => `${path.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(/|$)`).join('\n');

/** The sizes `du -k` printed, in bytes. */
export function sizesFrom(output: string): ReadonlyMap<string, number> {
  return new Map(
    [...output.matchAll(/^(\d+)\t(\/.*)$/gm)].map((match) => [match[2]!, Number(match[1]) * 1024]),
  );
}
