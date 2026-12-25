/**
 * Whether the temporary folder of a session may go (ADR 0057 point 18). Pure: the caller looks and hands over
 * what it saw.
 *
 * **Nobody is asked, so every rule here is one that must hold for sure.** The folder was made by Lotsman and its
 * owner is on record; what is left to find out is whether anything in it still matters. What cannot be told
 * keeps it.
 */

import { isInside, keptBecause, QUIET_MS, type KeptReason, type WorktreeState } from './worktrees.ts';

/** Six letters or digits; one that is on its way out has `x-` in front. Nothing else in the root is touched. */
const NAME = '[a-z0-9]{6}';
export const LEAVING = 'x-';
export const isFolderName = (name: string): boolean => new RegExp(`^${NAME}$`).test(name);

/**
 * Programs put sockets into `TMPDIR`, and a socket's path ends at 107 bytes. The longest below it that was
 * found where it matters is `ssh-agent`'s, 31 bytes; Claude Code's needs 22 and goes elsewhere from 84 on.
 */
export const FOLDER_PATH_MOST = 76;

/** Whether folders below `root` can be used: short enough, and with a name that no shell or `/proc` changes. */
export const isGoodRoot = (root: string, most: number = FOLDER_PATH_MOST): boolean =>
  /^\/[^\s\\'"`$*?[\]{}()|]+$/.test(root) && Buffer.byteLength(`${root}/xxxxxx`, 'utf8') <= most;

/** Why a session's folder stays. */
export type FolderKept =
  /** Its session, or one of them, has not ended. */
  'goes-on' | 'program' | 'recent' | 'work' | 'other-disk' | 'other-user' | 'unknown';

/** What `LOOK_SCRIPT` saw in one folder. */
export interface FolderLook {
  /** When anything in it last changed, in milliseconds; the folder itself does not count. `null`: empty. */
  readonly changedAt: number | null;
  readonly bytes: number;
  readonly otherUser: boolean;
  readonly otherDisk: boolean;
  /** Folders with a `.git` in them. */
  readonly checkouts: readonly string[];
  /** Files called `HEAD` elsewhere: next to `objects` and `refs` that is a bare repository. */
  readonly heads: readonly string[];
}

/**
 * Reads a folder and prints its times, owners and devices as three facts, and where git was. The time is the
 * one the kernel keeps (`ctime`): a program can set the other one, and unpacking an archive does. `-xdev` still
 * prints a folder where another file system begins, and does not go in.
 */
export const LOOK_SCRIPT = `
IFS= read -r p
[ -d "$p" ] && [ ! -L "$p" ] || exit 1
{ nice -n 19 find "$p" -xdev -mindepth 1 -printf '%C@ %U %D %k\\n' \\
    \\( -name .git -printf 'git %p\\n' -o -name HEAD -type f -printf 'head %p\\n' \\) && echo end; } |
  awk -v uid="$(id -u)" -v dev="$(stat -c %d "$p")" '
    /^[0-9.]+ [0-9]+ [0-9]+ [0-9]+$/ { n++; k += $4; if ($1 > t) t = $1; if ($2 != uid) u++; if ($3 != dev) d++; next }
    /^git \\// || /^head \\// || $0 == "end" { print; next }
    { odd = 1 }
    END { if (n) printf "changed %.0f\\nsize %.0f\\n", t * 1000, k * 1024; if (u) print "user"; if (d) print "disk"; if (odd) print "odd" }'
echo done`;

/** `null` when the look was cut off, or met something it could not read or name. */
export function folderLookFrom(output: string): FolderLook | null {
  const lines = output.split('\n');
  const has = (line: string): boolean => lines.includes(line);
  if (!has('end') || !has('done') || has('odd')) return null;
  const after = (word: string): string[] =>
    lines.filter((line) => line.startsWith(`${word} `)).map((line) => line.slice(word.length + 1));
  const changed = after('changed')[0];
  const inGit = (path: string): boolean => path.includes('/.git/');
  return {
    changedAt: changed === undefined ? null : Number(changed),
    bytes: Number(after('size')[0] ?? 0),
    otherUser: has('user'),
    otherDisk: has('disk'),
    checkouts: after('git')
      .filter((path) => !inGit(path))
      .map((path) => path.slice(0, -'/.git'.length)),
    heads: after('head').filter((path) => !inGit(path)),
  };
}

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Ends a folder that has left its name already, and nothing with another name. `rm` follows no links; a package
 * manager's read-only folders are opened first, or it could not empty them.
 */
export const REMOVE_SCRIPT = `
IFS= read -r p
case "$p" in /*/${LEAVING}??????) ;; *) exit 1 ;; esac
[ -d "$p" ] && [ ! -L "$p" ] || exit 1
nice -n 19 find "$p" -xdev -type d ! -perm -u=rwx -exec chmod u+rwx {} +
nice -n 19 rm -rf --one-file-system -- "$p"`;

/** What `USE_SCRIPT` looks for: any folder below `root`, by its name or by the one it has while it leaves. */
export const usePattern = (root: string): string => `${escaped(root)}/(${LEAVING})?${NAME}`;

/**
 * Every folder below the root that a program has in its environment, its command line, its working directory,
 * an open file, a mapped library, a socket or a mount; and the scopes in which anything still runs. `$1` is
 * the pattern, which does not match itself.
 */
export const USE_SCRIPT = `
IFS= read -r pattern
echo "seen $(ls -l /proc/[0-9]*/cwd 2>/dev/null | grep -c ' -> ')"
{ grep -shaoE -e "$pattern" /proc/[0-9]*/environ /proc/[0-9]*/cmdline /proc/[0-9]*/maps /proc/net/unix \\
    /proc/self/mountinfo
  ls -l /proc/[0-9]*/cwd /proc/[0-9]*/root /proc/[0-9]*/exe /proc/[0-9]*/fd 2>/dev/null | grep -aoE -e "$pattern"
} | sort -u | sed 's/^/used /'
grep -shoE 'lotsman-agent-[0-9a-z-]+\\.scope' /proc/[0-9]*/cgroup | sort -u | sed 's/^/scope /'
echo done`;

export interface InUse {
  /** Names of folders, without the `x-`. */
  readonly folders: ReadonlySet<string>;
  readonly scopes: ReadonlySet<string>;
}

/** `null` when it was cut off, or saw no program at all, which cannot be true. */
export function inUseFrom(output: string): InUse | null {
  const lines = output.split('\n');
  if (!lines.includes('done') || !(Number(/^seen (\d+)$/m.exec(output)?.[1] ?? 0) > 0)) return null;
  const after = (word: string): string[] =>
    lines.filter((line) => line.startsWith(`${word} `)).map((line) => line.slice(word.length + 1));
  return {
    folders: new Set(after('used').map((path) => (path.split('/').at(-1) ?? '').replace(LEAVING, ''))),
    scopes: new Set(after('scope')),
  };
}

/**
 * What a repository says before git is asked anything that could start a program. An unpacked archive can bring a
 * `.git` whose settings name programs (a filter, a monitor), and nobody is there to say yes to them.
 */
export const REPOSITORY_SCRIPT = `
IFS= read -r w
g() { git -c core.fsmonitor=false -C "$w" "$@" </dev/null 2>/dev/null; }
common=$(g rev-parse --path-format=absolute --git-common-dir) || exit 1
dir=$(g rev-parse --absolute-git-dir) || exit 1
echo "common $common"
echo "dir $dir"
for file in "$common/config" "$dir/config.worktree"; do
  [ ! -e "$file" ] || git config --file "$file" --no-includes --name-only --list </dev/null 2>/dev/null |
    sed 's/^/key /'
done
git config --file "$common/config" --no-includes --get-regexp '^remote\\..*url$' </dev/null 2>/dev/null |
  sed 's/^[^ ]* /url /'
[ -z "$(ls -A "$common/worktrees" 2>/dev/null)" ] || echo linked
[ ! -e "$dir/locked" ] || echo locked
echo done`;

export interface Repository {
  readonly common: string;
  /** A linked worktree: its commits are in `common`, not in its own folder. */
  readonly isLinked: boolean;
  /** Its settings name nothing but what every clone has. */
  readonly isPlain: boolean;
  readonly urls: readonly string[];
  /** The repository has linked worktrees. */
  readonly hasLinked: boolean;
  readonly isLocked: boolean;
}

/** Settings that cannot make git start a program, as `git clone` and ordinary use write them. */
const HARMLESS = new RegExp(
  [
    '^core\\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|abbrev|sparsecheckout(cone)?)$',
    '^(remote|branch)\\..*\\.(url|pushurl|fetch|push|mirror|promisor|partialclonefilter|tagopt|prune|remote|merge|rebase|vscode-merge-base|gh-merge-base)$',
    '^submodule\\.(active|.*\\.(url|active))$',
    '^(user|init|pull|push|gc)\\.[a-z]+$',
    '^extensions\\.(objectformat|partialclone|refstorage|worktreeconfig)$',
  ].join('|'),
);

export function repositoryFrom(output: string): Repository | null {
  const lines = output.split('\n');
  if (!lines.includes('done')) return null;
  const after = (word: string): string[] =>
    lines.filter((line) => line.startsWith(`${word} `)).map((line) => line.slice(word.length + 1));
  const [common, dir] = [after('common')[0], after('dir')[0]];
  if (!common?.startsWith('/') || !dir?.startsWith('/')) return null;
  return {
    common,
    isLinked: dir !== common,
    isPlain: after('key').every((key) => HARMLESS.test(key.toLowerCase())),
    urls: after('url'),
    hasLinked: lines.includes('linked'),
    isLocked: lines.includes('locked'),
  };
}

/**
 * For a repository that is all in the folder: how many commits no remote has, over all its branches, and what
 * else only it knows. A worktree's rules ask for its own branch only, because the others stay in the repository.
 */
export const COMMITS_SCRIPT = `
IFS= read -r w
g() { git -c core.fsmonitor=false -C "$w" "$@" </dev/null 2>/dev/null; }
echo "commits $(g rev-list --count HEAD --branches --not --remotes)"
echo "tags $(g rev-list --count --tags --not --remotes HEAD --branches)"
echo "refs $(g for-each-ref --format='%(refname)' | grep -cvE '^refs/(heads|remotes|tags)/')"
echo done`;

export function isAllPushed(output: string): boolean {
  return ['commits 0', 'tags 0', 'refs 0', 'done'].every((line) => output.split('\n').includes(line));
}

/** What stays true of a worktree wherever it is; the folder has its own rules for sessions, programs and time. */
const OF_THE_FOLDER: ReadonlySet<KeptReason> = new Set(['session', 'program', 'recent']);
/** These say that commits stay in the repository; a clone that goes whole is asked `isAllPushed` instead. */
const OF_A_WORKTREE: ReadonlySet<KeptReason> = new Set([
  'default-branch',
  'no-branch',
  'unmerged',
  'unknown',
]);

/** Whether everything in a checkout is kept somewhere else, by the rules for worktrees (point 9). */
export function isSafeCheckout(
  folder: string,
  checkout: {
    readonly path: string;
    readonly repository: Repository;
    readonly state: WorktreeState | null;
    readonly allPushed: boolean;
  },
  now: number,
): boolean {
  const { path, repository, state, allPushed } = checkout;
  if (state === null || repository.isLocked) return false;
  // Others hang on it, unless it is one of several worktrees of a repository that stays.
  const isOneOfThem = repository.isLinked && !isInside(repository.common, folder);
  if (repository.hasLinked && !isOneOfThem) return false;
  const because = keptBecause(
    {
      path,
      branch: state.branch,
      locked: false,
      repository: '',
      common: repository.common,
      state,
      sessions: [],
      inUse: false,
      holdsAnother: false,
    },
    now,
  ).filter((reason) => !OF_THE_FOLDER.has(reason));
  if (repository.isLinked) return because.length === 0;
  const root = folder.slice(0, folder.lastIndexOf('/'));
  // A remote in the folder itself goes with it, and one in another temporary folder is no safe place either.
  const away = (url: string): boolean => {
    const path = url.replace(/^file:\/\//, '');
    return !/^\.\.?(\/|$)/.test(path) && ![root, '/tmp', '/var/tmp'].some((place) => isInside(path, place));
  };
  return (
    because.every((reason) => OF_A_WORKTREE.has(reason)) &&
    allPushed &&
    repository.urls.length > 0 &&
    repository.urls.every(away)
  );
}

/** What is known of a folder's sessions. */
export interface FolderOwners {
  readonly sessions: readonly string[];
  readonly tasks: readonly string[];
  /** Sessions that the one which started them ended for good, and when, in milliseconds. */
  readonly ended?: Readonly<Record<string, number>>;
}

/**
 * When the last one the folder belongs to ended, in milliseconds; `null` while one goes on. A chat ends when it is
 * put into the archive (`archivedAt`), when its holder ended it (`owners.ended`), whichever came first, or when it
 * is deleted; a delete takes its name out of `owners`. One of which none of that is known goes on: the list may
 * not have been read. 0 for nobody: the agent never got as far as a session, or nobody wrote down when.
 */
export function folderEndedAt(
  owners: FolderOwners,
  about: {
    readonly archivedAt: (session: string) => number | null;
    readonly asks: (task: string) => boolean;
  },
): number | null {
  if (owners.tasks.some((id) => about.asks(id))) return null;
  let last = 0;
  for (const id of owners.sessions) {
    const ends = [about.archivedAt(id), owners.ended?.[id]].filter(
      (at): at is number => typeof at === 'number' && Number.isFinite(at),
    );
    if (ends.length === 0) return null;
    last = Math.max(last, Math.min(...ends));
  }
  return last;
}

/** A folder is made right before its agent starts, and is empty until that has written something. */
const NEW_MS = 60 * 60 * 1000;

/**
 * Every reason but work, which costs a look of its own. An empty folder needs neither an end nor a day: the next
 * start makes a new one. `lastAt`: when something last happened to the folder that is not to be seen in it.
 */
export function folderKeptBecause(
  look: FolderLook | null,
  about: { readonly goesOn: boolean; readonly used: boolean | null; readonly lastAt: number },
  now: number,
): readonly FolderKept[] {
  const reasons: FolderKept[] = [];
  const isEmpty = look !== null && look.changedAt === null;
  if (about.goesOn && !isEmpty) reasons.push('goes-on');
  if (about.used === true) reasons.push('program');
  if (look?.otherDisk) reasons.push('other-disk');
  if (look?.otherUser) reasons.push('other-user');
  const last = Math.max(look?.changedAt ?? 0, about.lastAt);
  if (now - last < (isEmpty ? NEW_MS : QUIET_MS)) reasons.push('recent');
  if (look === null || about.used === null) reasons.push('unknown');
  return reasons;
}
