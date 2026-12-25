/**
 * The git worktrees around the folders of Lotsman's sessions: find them, see what each still holds, measure
 * them, and remove one that is provably no longer needed (ADR 0057). The rules are `@lotsman/core`'s
 * `disk/worktrees.ts`; this file runs git, `du` and a look at `/proc` in processes of their own.
 */

import {
  isInside,
  keptBecause,
  OWN_FOLDER_LOCK,
  pathPatterns,
  pathsInUse,
  QUIET_MS,
  repositoryName,
  sizesFrom,
  worktreesFrom,
  worktreeStateFrom,
  type KeptReason,
  type ListedWorktree,
  type Worktree,
  type WorktreeSession,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';
import type { OwnFolders } from './own-folders.ts';

/** A session as far as a worktree is concerned. */
export interface SessionFolder extends WorktreeSession {
  readonly cwd: string;
}

/** A look stays small however long a person has used Lotsman. */
const FOLDERS_MOST = 500;
const WORKTREES_MOST = 200;
const AT_ONCE = 3;
const LOOK_MS = 120_000;
const ONE_MS = 20_000;
const SIZE_MS = 60_000;

/** `real` is the folder without symbolic links, as git names it; `common` the repository's git folder. */
const FOLDERS_SCRIPT = `
while IFS= read -r folder; do
  real=$(cd "$folder" 2>/dev/null && pwd -P) || continue
  printf 'folder %s\\nreal %s\\n' "$folder" "$real"
  git -C "$real" rev-parse --path-format=absolute --git-common-dir </dev/null 2>/dev/null | sed 's/^/common /'
done`;

/**
 * Everything git knows about one worktree, a word and its value per line; read by `worktreeStateFrom`. The
 * file system monitor stays off: it is a program the repository names, and its answer would be taken on trust.
 */
export const INSPECT_SCRIPT = `
IFS= read -r w
g() { git -c core.fsmonitor=false -c core.quotePath=false -C "$w" "$@" </dev/null 2>/dev/null; }
dir=$(g rev-parse --absolute-git-dir) || exit 1
echo "top $(g rev-parse --show-toplevel)"
echo "head $(g rev-parse -q --verify HEAD)"
echo "branch $(g symbolic-ref -q HEAD)"
remotes=$(g remote)
defaults=
if [ -n "$remotes" ]; then
  for remote in $remotes; do
    ref=$(g symbolic-ref -q "refs/remotes/$remote/HEAD") || ref=
    for name in main master; do
      [ -n "$ref" ] || ! g show-ref -q --verify "refs/remotes/$remote/$name" || ref="refs/remotes/$remote/$name"
    done
    defaults="$defaults $ref"
  done
  echo "unpushed $(g rev-list --count HEAD --not --remotes)"
  [ "$(g rev-parse --is-shallow-repository)" = false ] || echo shallow
  [ "$(g rev-list --count HEAD --not --remotes --tags)" != 0 ] || echo tagged
else
  for name in $(g config init.defaultBranch) main master; do
    if g show-ref -q --verify "refs/heads/$name"; then defaults="refs/heads/$name"; break; fi
  done
  echo 'unpushed none'
fi
for ref in $defaults; do
  echo "default $ref"
  g merge-base --is-ancestor HEAD "$ref"
  case $? in 0) echo 'merged yes' ;; 1) echo 'merged no' ;; esac
done
for mark in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG rebase-merge rebase-apply sequencer; do
  [ ! -e "$dir/$mark" ] || echo unfinished
done
[ -z "$(ls -A "$dir/modules" 2>/dev/null)" ] || echo submodules
g ls-files -s | grep '^160000 ' | cut -f2- | while IFS= read -r path; do
  [ ! -e "$w/$path/.git" ] || echo submodules
done
{ g ls-files -v && echo END; } | grep '^\\([a-zS] \\|END$\\)' | while IFS= read -r line; do
  case $line in
    END) echo 'files ok' ;;
    'S "'*) printf 'hidden %s\\n' "\${line#??}" ;;
    'S '*) [ ! -e "$w/\${line#??}" ] || printf 'hidden %s\\n' "\${line#??}" ;;
    *) printf 'hidden %s\\n' "\${line#??}" ;;
  esac
done
{ g status --porcelain=v1 --untracked-files=all --ignored=matching --ignore-submodules=none && echo END; } |
  sed 's/^/|/; s/^|END$/status ok/'
stat -c 'time %Y' "$w" "$dir/HEAD" "$dir/index" "$dir/logs/HEAD" 2>/dev/null
echo end`;

const IN_USE_SCRIPT = `ls -l /proc/[0-9]*/cwd 2>/dev/null; printf '\\n--\\n'; grep -sHazoE -f - /proc/[0-9]*/cmdline; printf '\\n--\\n'`;

const text = async (
  argv: readonly string[],
  input: string,
  limitMs: number,
  signal?: AbortSignal,
): Promise<string> => (await runQuietly(argv, { input, limitMs, ...(signal ? { signal } : {}) })).stdout;

const plain = (path: string): boolean => path.startsWith('/') && !path.includes('\n');

interface Known {
  /** A session's folder as it is written down → without symbolic links. */
  readonly real: ReadonlyMap<string, string>;
  readonly commons: readonly string[];
}

async function lookAtFolders(folders: readonly string[], signal?: AbortSignal): Promise<Known> {
  const real = new Map<string, string>();
  const commons = new Set<string>();
  if (folders.length === 0) return { real, commons: [] };
  let folder = '';
  const said = await text(['sh', '-c', FOLDERS_SCRIPT], `${folders.join('\n')}\n`, LOOK_MS, signal);
  for (const line of said.split('\n')) {
    const value = line.slice(line.indexOf(' ') + 1);
    if (line.startsWith('folder ')) folder = value;
    else if (line.startsWith('real ')) real.set(folder, value);
    else if (line.startsWith('common ') && value.startsWith('/')) commons.add(value);
  }
  return { real, commons: [...commons] };
}

/** `run` for each of `items`, a few at a time, the answers in the items' order. */
async function inTurns<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = [];
  let next = 0;
  const work = async (): Promise<void> => {
    for (let at = next++; at < items.length; at = next++) answers[at] = await run(items[at]!);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, work));
  return answers;
}

export interface WorktreeLookOptions {
  /** The newest first: of very many, those at the end are left out. */
  readonly sessions: readonly SessionFolder[];
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: number, total: number) => void;
  /** Look at this one alone; the others are only listed, for what lies in what. */
  readonly only?: string;
  /** Those Lotsman made for chats (ADR 0060): looked at whether or not a session still names their folder. */
  readonly own?: OwnFolders | null;
}

export interface WorktreeLook {
  readonly worktrees: readonly Worktree[];
  /** There are more than were looked at. */
  readonly more: boolean;
}

export async function lookAtWorktrees(options: WorktreeLookOptions): Promise<WorktreeLook> {
  const { sessions, signal, only } = options;
  const begun = Date.now();
  const all = [...new Set(sessions.map(({ cwd }) => cwd))].filter(plain);
  const [{ real, commons: used }, own] = await Promise.all([
    lookAtFolders(all.slice(0, FOLDERS_MOST), signal),
    options.own?.proven(signal) ?? new Map<string, never>(),
  ]);
  const commons = [...new Set([...used, ...[...own.values()].map(({ common }) => common)])];
  const listed = (
    await inTurns(commons, async (common) => {
      const said = await text(
        ['git', `--git-dir=${common}`, 'worktree', 'list', '--porcelain'],
        '',
        ONE_MS,
        signal,
      );
      const found = worktreesFrom(said);
      return (found?.linked ?? []).map((one) => ({
        ...one,
        common,
        repository: repositoryName(found!.main),
      }));
    })
  ).flat();
  const wanted = (only === undefined ? listed : listed.filter(({ path }) => path === only)).slice(
    0,
    WORKTREES_MOST,
  );
  const paths = wanted.map(({ path }) => path);
  const inUse =
    paths.length === 0
      ? null
      : pathsInUse(await text(['sh', '-c', IN_USE_SCRIPT], pathPatterns(paths), ONE_MS, signal), paths);

  let done = 0;
  const inspect = async (
    one: ListedWorktree & { readonly common: string; readonly repository: string },
  ): Promise<Worktree> => {
    const late = Date.now() - begun > LOOK_MS;
    const said = late ? '' : await text(['sh', '-c', INSPECT_SCRIPT], `${one.path}\n`, ONE_MS, signal);
    done += 1;
    options.onProgress?.(done, wanted.length);
    return {
      ...one,
      state: worktreeStateFrom(said, one.path),
      sessions: sessions
        .filter(({ cwd }) => isInside(cwd, one.path) || isInside(real.get(cwd) ?? cwd, one.path))
        .map(({ id, goesOn }) => ({ id, goesOn })),
      inUse: inUse === null ? null : inUse.has(one.path),
      holdsAnother: listed.some(({ path }) => path !== one.path && isInside(path, one.path)),
      ...(own.has(one.path) ? { own: true as const } : {}),
    };
  };
  return {
    worktrees: await inTurns(wanted, inspect),
    more: all.length > FOLDERS_MOST || (only === undefined && listed.length > WORKTREES_MOST),
  };
}

/** One after the other and with the lowest priority; what takes too long is left without a size. */
export async function measureWorktrees(
  paths: readonly string[],
  onSize: (path: string, bytes: number | null) => void,
  signal?: AbortSignal,
): Promise<void> {
  for (const path of paths) {
    if (signal?.aborted) return;
    const said = await text(['nice', '-n', '19', 'du', '-skx', '--files0-from=-'], path, SIZE_MS, signal);
    if (!signal?.aborted) onSize(path, sizesFrom(said).get(path) ?? null);
  }
}

export type RemoveResult =
  | { readonly removed: true }
  /** No reason: it is gone, it changed since it was shown, or git refused, which `refused` says. */
  | { readonly removed: false; readonly because: readonly KeptReason[]; readonly refused?: true };

/**
 * Remove `shown`, which a person said yes to. Everything is looked at again right before, and git looks once
 * more: never with `--force`. The branch stays.
 */
export async function removeWorktree(
  shown: Worktree,
  sessions: () => readonly SessionFolder[],
  own: OwnFolders | null = null,
): Promise<RemoveResult> {
  const { worktrees } = await lookAtWorktrees({ sessions: sessions(), only: shown.path, own });
  const now = worktrees[0];
  if (!now?.state || !shown.state) return { removed: false, because: now ? ['unknown'] : [] };
  const because = keptBecause(now, Date.now());
  if (because.length > 0) return { removed: false, because };
  if (now.state.head !== shown.state.head || now.branch !== shown.branch) return { removed: false, because };
  // No limit: ended halfway, half a folder would be left.
  const git = async (...rest: string[]): Promise<number | null> =>
    (await runQuietly(['git', `--git-dir=${now.common}`, 'worktree', ...rest], { limitMs: null })).code;
  const unlocked = now.own && now.locked && (await git('unlock', '--', now.path)) === 0;
  const code = await git('remove', '--', now.path);
  if (code === 0) own?.removed(now.path);
  else if (unlocked) await git('lock', '--reason', OWN_FOLDER_LOCK, '--', now.path);
  return code === 0 ? { removed: true } : { removed: false, because: [], refused: true };
}

/** Whether a session was used so lately that it counts as going on, whatever its agent does. */
export const usedLately = (updatedAt: string, now: number): boolean => {
  const at = Date.parse(updatedAt);
  return !(now - at >= QUIET_MS);
};
