/**
 * The worktrees Lotsman makes for chats (ADR 0060): make one, write down whose it is, and take back one that no
 * chat ever got. The rules are `@lotsman/core`'s `disk/own-folder.ts`; git runs in processes of its own.
 *
 * **The note comes first**, so that whatever a crash leaves can be told from a person's own worktree. What has no
 * note here is never touched: another Lotsman may keep its worktrees in the same place.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  chooseCopies,
  copiesLine,
  isBranchName,
  isInside,
  isOwnFolderId,
  isStartPoint,
  MOST_COPY_LIST,
  hasNoChat,
  neverUsed,
  notFetchedLine,
  OWN_FOLDER_LOCK,
  ownBranchName,
  OwnFolderError,
  OWN_TREE,
  ownFolderMade,
  ownFolderName,
  ownFolderNoteFrom,
  ownFolderOfferFrom,
  REBUILT_FOLDERS,
  type CopiedFile,
  type FolderLine,
  type MadeFolder,
  type OwnFolderNote,
  type OwnFolderOffer,
  type OwnFolderProblem,
  type OwnFolderWish,
  type SetupEnd,
  UNUSED_MS,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';
import { runFolderSetup, type FolderSetup } from './folder-setup.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

const LOOK_MS = 20_000;
/** As long as a first message may wait for a server that does not answer. */
const FETCH_MS = 10_000;
/** Well inside `UNUSED_MS`. */
const BEAT_MS = 60_000;

/** The start of every script: `g` asks the repository `$common`, without any program it names. */
const QUIET_GIT = `
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$common" "$@" </dev/null; }
said() { printf 'said %s\\n' "$(printf %s "$1" | tr '\\n' ' ' | cut -c1-300)"; }`;

/** Whether the branch `$1` cannot be made: it is there, or one above or below it stands in its way. */
const TAKEN = `
taken() {
  above=$1
  while :; do
    ! g show-ref -q --verify "refs/heads/$above" || return 0
    case $above in */*) above=\${above%/*} ;; *) break ;; esac
  done
  [ -n "$(g for-each-ref --count=1 "refs/heads/$1/")" ]
}`;

/**
 * What a worktree would start from; read by `ownFolderOfferFrom`. The second line is what somebody wants it to
 * start from, the third the branch they want, both empty when it is left to Lotsman. Nothing is fetched. The time
 * of the last fetch is that of the newest `FETCH_HEAD` (each worktree has its own) that brought this very commit,
 * or of the last change of the branch or its remote, a clone for example.
 */
export const LOOK_SCRIPT = `
IFS= read -r w; IFS= read -r wanted; IFS= read -r branch
g() { git -c core.fsmonitor=false -C "$w" "$@" </dev/null 2>/dev/null; }
${TAKEN}
[ "$(g rev-parse --is-inside-work-tree)" = true ] || exit 1
common=$(g rev-parse --path-format=absolute --git-common-dir) || exit 1
printf 'common %s\\ntop %s\\nprefix %s\\n' "$common" "$(g rev-parse --show-toplevel)" "$(g rev-parse --show-prefix)"
printf 'main %s\\n' "$(g worktree list --porcelain | sed -n '1s/^worktree //p')"
ref=; remotes=
if [ "$wanted" = HEAD ]; then
  ref=$(g symbolic-ref -q HEAD) || ref=HEAD
elif [ -n "$wanted" ]; then
  for name in "refs/heads/$wanted" "refs/remotes/$wanted" "refs/tags/$wanted"; do
    if g show-ref -q --verify "$name"; then ref=$name; break; fi
  done
  if [ -z "$ref" ]; then case $wanted in *[!0-9a-f]*) ;; ???????*) ref=$wanted ;; esac; fi
  [ -n "$ref" ] && g rev-parse -q --verify "$ref^{commit}" >/dev/null || { echo 'why from'; exit 1; }
fi
[ -z "$branch" ] || ! taken "$branch" || { echo 'why taken'; exit 1; }
[ -n "$ref" ] || remotes=$(g remote)
for remote in $(printf '%s\\n' "$remotes" | grep -x origin) $remotes; do
  ref=$(g symbolic-ref -q "refs/remotes/$remote/HEAD") && g show-ref -q --verify "$ref" || ref=
  for name in main master; do
    [ -n "$ref" ] || ! g show-ref -q --verify "refs/remotes/$remote/$name" || ref="refs/remotes/$remote/$name"
  done
  [ -z "$ref" ] || break
done
if [ -z "$ref" ]; then
  for name in $(g config init.defaultBranch) main master; do
    if g show-ref -q --verify "refs/heads/$name"; then ref="refs/heads/$name"; break; fi
  done
  [ -n "$ref" ] || ref=$(g symbolic-ref -q HEAD) || ref=HEAD
fi
start=$(g rev-parse -q --verify "$ref^{commit}") || exit 1
prefix=$(g rev-parse --show-prefix)
[ -z "$prefix" ] || [ "$(g cat-file -t "$start:\${prefix%/}")" = tree ] || exit 1
printf 'start %s\\nfrom %s\\n' "$start" "$ref"
for remote in $(g remote); do
  case $ref in "refs/remotes/$remote/"*)
    printf 'remote %s\\nbranch %s\\n' "$remote" "\${ref#"refs/remotes/$remote/"}"; break ;;
  esac
done
for file in "$common/FETCH_HEAD" "$common"/worktrees/*/FETCH_HEAD; do
  ! grep -q "^$start" "$file" 2>/dev/null || stat -c 'fetched %Y' "$file" 2>/dev/null
done
stat -c 'fetched %Y' "$common/logs/$ref" "$common/logs/\${ref%/*}/HEAD" 2>/dev/null
echo end`;

/**
 * Fetch one branch, and nothing beside it: no tags, no other branch, no clean-up, no hook. What the person's own
 * settings say about where it lands holds. **It asks nobody anything**: no terminal, no window for a password, and ssh
 * only with what needs none. Ended early, git takes its lock files along.
 */
export const FETCH_SCRIPT = `
IFS= read -r common; IFS= read -r remote; IFS= read -r branch
${QUIET_GIT}
ssh=\${GIT_SSH_COMMAND:-$(g config core.sshCommand)}
[ -n "$ssh" ] || [ -z "$GIT_SSH" ] || ssh="'$GIT_SSH'"
export GIT_SSH_COMMAND="\${ssh:-ssh} -o BatchMode=yes -o ConnectTimeout=8"
export GIT_ASKPASS=false SSH_ASKPASS=false SSH_ASKPASS_REQUIRE=never GCM_INTERACTIVE=never
g -c credential.interactive=never fetch -q --no-tags --no-prune --no-recurse-submodules --no-write-fetch-head \\
  --no-auto-maintenance -- "$remote" "refs/heads/$branch" >/dev/null 2>&1 && echo fetched`;

/**
 * What `.worktreeinclude` of the chosen checkout names and git ignores there, as `chooseCopies` reads it. Its patterns
 * are those of a `.gitignore`. Git goes into no link and no other repository, and `stat` follows none.
 */
export const LIST_SCRIPT = `
IFS= read -r from
file=$from/.worktreeinclude
[ -f "$file" ] && [ ! -L "$file" ] && cd "$from" || exit 0
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
g ls-files -z --others --ignored --exclude-from="$file" </dev/null | g check-ignore -z --stdin |
  xargs -0 -r stat --printf '%s %F/%n\\0' -- | head -c ${MOST_COPY_LIST}`;

/**
 * Copy the files named after the first two lines. One goes only where git ignores it in the new worktree too: that
 * branch may have other rules, and then the agent's next `git add` would take a secret along. Nothing is read or
 * written through a link, not even one in a folder above, and nothing that is there is replaced.
 */
export const COPY_SCRIPT = `
IFS= read -r from; IFS= read -r to
set -f
real=$(cd -P -- "$from" && pwd -P) && cd "$to" || exit 1
tr '\\n' '\\0' | git -c core.fsmonitor=false check-ignore -z --stdin | tr '\\0' '\\n' | while IFS= read -r name; do
  case "/$name/" in */../* | */./* | *//*) continue ;; esac
  base=\${name##*/}; dir=\${name%"$base"}; dir=\${dir%/}
  at=$to; rest=$dir; ok=1
  while [ -n "$rest" ]; do
    at=$at/\${rest%%/*}
    case $rest in */*) rest=\${rest#*/} ;; *) rest= ;; esac
    if [ -L "$at" ]; then ok=; break; fi
    [ -d "$at" ] || mkdir -- "$at" 2>/dev/null || { ok=; break; }
  done
  [ -n "$ok" ] && [ ! -e "$to/$name" ] && [ ! -L "$to/$name" ] || continue
  (
    cd -P -- "$real\${dir:+/$dir}" && [ "$(pwd -P)" = "$real\${dir:+/$dir}" ] || exit 1
    [ -f "./$base" ] && [ ! -L "./$base" ] && cp -Pp -- "./$base" "$to/$name" </dev/null
  ) 2>/dev/null || { rm -f -- "$to/$name"; continue; }
  [ ! -L "$to/$name" ] || { rm -f -- "$to/$name"; continue; }
  hash=$(git hash-object --no-filters -- "$to/$name" </dev/null) && printf 'copied %s %s\\n' "$hash" "$name"
done
echo end`;

/**
 * Hooks stay off, filters run (point 6). The branch is made from the commit and not from a remote's branch, or git
 * would push it there. `GIT_NO_LAZY_FETCH` goes, because a partial clone has to fetch the files it lacks.
 */
export const MAKE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r branch; IFS= read -r start; IFS= read -r mark; IFS= read -r lock
IFS= read -r fetched
${QUIET_GIT}${OWN_TREE}
${TAKEN}
git check-ref-format --branch "$branch" >/dev/null 2>&1 || { echo 'why name'; exit 1; }
! taken "$branch" || { echo 'why taken'; exit 1; }
out=$(g branch --no-track -- "$branch" "$start" 2>&1) || { said "$out"; exit 1; }
echo branched
unset GIT_NO_LAZY_FETCH
out=$(g worktree add -q --lock --reason "$lock" -- "$path" "$branch" 2>&1) || { said "$out"; exit 1; }
dir=$(git -C "$path" rev-parse --absolute-git-dir) && printf '%s\\n' "$mark" >"$dir/lotsman" && own_tree || exit 1
# What a fetch in this worktree would have left, and where LOOK_SCRIPT reads when it was.
[ -z "$fetched" ] || printf '%s\\tnot-for-merge\\tbranch %s\\n' "$start" "$fetched" >"$dir/FETCH_HEAD"
echo made`;

/**
 * Take one back that no chat got. `half` is one that was cut off while git made it: nobody ever worked in it, and
 * what is there came out of git, so only that one goes by force. The branch goes only where it still is at its start.
 * A whole one stays when it holds anything but what git has, the unchanged copies and the folders a build makes again.
 */
const UNDO_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r branch; IFS= read -r start; IFS= read -r mark; IFS= read -r lock
IFS= read -r half
copies=$(cat)
${QUIET_GIT}
ours() { printf '%s\\n' "$copies" | grep -qxF "$(git hash-object --no-filters -- "$path/$1" 2>/dev/null) $1"; }
left() {
  { git -c core.fsmonitor=false -C "$path" status --porcelain -z --ignored </dev/null 2>/dev/null && printf '= end\\0'; } |
    tr '\\0\\n' '\\n\\001' | {
      while IFS= read -r line; do
        one=\${line#???}
        case $line in
          '= end') exit 1 ;;
          '!! '*/)
            case "/\${one%/}" in ${[...REBUILT_FOLDERS].map((name) => `*/${name}`).join(' | ')}) continue ;; esac
            find "$path/\${one%/}" ! -type d </dev/null | while IFS= read -r file; do
              ours "\${file#"$path/"}" </dev/null || { echo other; break; }
            done | grep -q other && exit 0 ;;
          '!! '*) ours "$one" </dev/null || exit 0 ;;
          *) exit 0 ;;
        esac
      done
      exit 0
    }
}
listed() { g worktree list --porcelain | grep -qxF "$1"; }
if [ "$half" = half ]; then
  # By force only in the folder the note names, not where a link in its place leads.
  [ ! -e "\${path%/*}" ] || [ "$(cd "\${path%/*}" && pwd -P)" = "\${path%/*}" ] || exit 1
  # Git may still be taking its own beginning back.
  for try in 1 2 3 4 5 6 7 8 9 10; do
    rm -rf -- "$path"
    ! listed "worktree $path" || g worktree remove --force --force -- "$path" 2>/dev/null
    [ -e "$path" ] || listed "worktree $path" || break
    sleep 0.3
  done
  ! listed "worktree $path" || exit 1
elif listed "worktree $path"; then
  dir=$(git -C "$path" rev-parse --absolute-git-dir 2>/dev/null) || exit 1
  [ "$(cat "$dir/lotsman" 2>/dev/null)" = "$mark" ] || exit 1
  ! left || exit 1
  g worktree unlock "$path" 2>/dev/null
  g worktree remove -- "$path" 2>/dev/null || { g worktree lock --reason "$lock" "$path" 2>/dev/null; exit 1; }
fi
[ ! -e "$path" ] || exit 1
[ -z "$branch" ] || listed "branch refs/heads/$branch" || g update-ref -d "refs/heads/$branch" "$start" 2>/dev/null
echo gone`;

/**
 * Whether the worktree at `path` is still the one with `mark`: its git folder is in `common`, that one leads back to
 * it, and the number is the same (point 9). Not `git`'s word alone: a worktree made again at the path would pass.
 */
export const PROVE_SCRIPT = `
while IFS= read -r common && IFS= read -r path && IFS= read -r mark; do
  dir=$(sed -n '1s/^gitdir: //p' "$path/.git" 2>/dev/null)
  case $dir in /*) ;; *) dir=$path/$dir ;; esac
  [ "$(cd "$dir/../.." 2>/dev/null && pwd -P)" = "$(cd "$common" 2>/dev/null && pwd -P)" ] || continue
  back=$(cat "$dir/gitdir" 2>/dev/null)
  case $back in /*) ;; *) back=$dir/$back ;; esac
  [ "$(cd "\${back%/.git}" 2>/dev/null && pwd -P)" = "$path" ] || continue
  [ "$(cat "$dir/lotsman" 2>/dev/null)" = "$mark" ] || continue
  printf 'own %s\\n' "$path"
done`;

const lines = (...all: readonly string[]): string => `${all.join('\n')}\n`;
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `note` without what it says of the ends of `ids`. */
export function without(note: OwnFolderNote, ids: ReadonlySet<string>): OwnFolderNote {
  const { ended, replaced, ...rest } = note;
  const ends = Object.entries(ended ?? {}).filter(([id]) => !ids.has(id));
  const others = (replaced ?? []).filter((id) => !ids.has(id));
  return {
    ...rest,
    ...(ends.length > 0 ? { ended: Object.fromEntries(ends) } : {}),
    ...(others.length > 0 ? { replaced: others } : {}),
  };
}

export interface OwnFoldersOptions {
  /** Where the worktrees are, `…/worktrees`; the notes are in `…/worktrees.d`. */
  readonly root: string;
  readonly log: (line: string) => void;
  /**
   * The setup command the person gave the repository `common`, read when a worktree is made. **From their settings
   * file and nowhere else**; absent or `null`: nothing runs.
   */
  readonly setup?: (common: string) => string | null;
  readonly now?: () => number;
  readonly fetchMs?: number;
}

export class OwnFolders {
  readonly #options: OwnFoldersOptions;
  readonly #notes: string;
  readonly #now: () => number;

  constructor(options: OwnFoldersOptions) {
    this.#options = options;
    this.#notes = `${options.root}.d`;
    this.#now = options.now ?? Date.now;
  }

  /** Without links, as git writes a path down and a session's record has it. */
  get root(): string {
    try {
      return realpathSync(this.#options.root);
    } catch {
      return this.#options.root;
    }
  }

  /**
   * What a new chat in `cwd` could start from, `from` when that is said; `null`: it is in no repository with a
   * commit, or git did not say.
   */
  async look(cwd: string, from?: string): Promise<OwnFolderOffer | null> {
    const offer = await this.check(cwd, { branch: null, ...(from === undefined ? {} : { from }) });
    return 'why' in offer ? null : offer;
  }

  /** The same for a wish, and why it cannot be: before anything is made, and again when it is. */
  async check(
    cwd: string,
    { branch, from, common }: OwnFolderWish,
    signal?: AbortSignal,
  ): Promise<OwnFolderOffer | OwnFolderProblem> {
    // Before git: a line break would be two lines of the script's input, and `@{-1}` another branch's name.
    if (branch !== null && !isBranchName(branch)) return { why: 'name', branch };
    if (from !== undefined && !isStartPoint(from)) return { why: 'from', from };
    if (!cwd.startsWith('/') || cwd.includes('\n')) return { why: 'no-repository' };
    const { code, stdout } = await runQuietly(['sh', '-c', LOOK_SCRIPT], {
      input: lines(cwd, from ?? '', branch ?? ''),
      limitMs: LOOK_MS,
      ...(signal ? { signal } : {}),
    });
    const offer = code === 0 ? ownFolderOfferFrom(stdout) : null;
    if (offer !== null && (common === undefined || offer.common === common)) return offer;
    const said = stdout.split('\n');
    if (branch !== null && said.includes('why taken')) return { why: 'taken', branch };
    if (from !== undefined && said.includes('why from')) return { why: 'from', from };
    return { why: 'no-repository' };
  }

  /** Rejects with an `OwnFolderError`, and then nothing of it is left. */
  async make(cwd: string, wish: OwnFolderWish, signal: AbortSignal): Promise<MadeFolder> {
    // Again, and not what New Chat showed: a fetch may have come in between.
    let offer = await this.check(cwd, wish, signal);
    if ('why' in offer) throw new OwnFolderError(offer);
    let fetched: boolean | null = null;
    if (offer.remote !== null) {
      fetched = await this.#fetch(offer, signal);
      if (fetched) offer = await this.check(cwd, { ...wish, common: offer.common }, signal);
      if ('why' in offer) throw new OwnFolderError(offer);
    }
    const { checkout, subfolder, from, fetchedAt, remote } = offer;
    let id: string;
    let note: OwnFolderNote;
    try {
      ensureDir(this.#options.root);
      const root = this.root;
      id = this.#freeId();
      ensureDir(join(root, id));
      note = {
        state: 'making',
        repository: offer.repository,
        common: offer.common,
        path: join(root, id, ownFolderName(offer.repository)),
        branch: wish.branch ?? ownBranchName(id),
        start: offer.start,
        mark: this.newMark(),
        checkout: offer.checkout,
        madeAt: this.#now(),
        sessions: [],
      };
      this.write(id, note);
    } catch (error) {
      throw new OwnFolderError({ why: 'other', said: reasonOf(error) });
    }
    // Still at it, for another Lotsman that looks for what was left behind (`tidy`).
    const beat = setInterval(() => {
      try {
        this.write(id, { ...note, madeAt: this.#now() });
      } catch {
        // The next one, or the end, says it.
      }
    }, BEAT_MS);
    // No limit: a big repository takes its time, and the person has Stop.
    const { stdout } = await runQuietly(['sh', '-c', MAKE_SCRIPT], {
      input: lines(
        note.common,
        note.path,
        note.branch,
        note.start,
        note.mark,
        OWN_FOLDER_LOCK,
        fetched && remote ? `'${remote.branch}' of ${remote.name}` : '',
      ),
      limitMs: null,
      signal,
    });
    const problem = ownFolderMade(stdout, note.branch);
    if (problem !== null) {
      clearInterval(beat);
      const branched = wish.branch === null || stdout.split('\n').includes('branched');
      await this.#undo(id, note, 'half', branched);
      throw new OwnFolderError(problem);
    }
    const { copied, line } = await this.#copy(checkout, note.path, signal);
    const made: OwnFolderNote = { ...note, state: 'made', ...(copied.length > 0 ? { copied } : {}) };
    try {
      if (signal.aborted) throw new Error('stopped');
      this.write(id, { ...made, madeAt: this.#now() });
    } catch (error) {
      clearInterval(beat);
      await this.#undo(id, note, 'half', true);
      throw new OwnFolderError({ why: 'other', said: reasonOf(error) });
    }
    clearInterval(beat);
    const ending = new AbortController();
    const { setup, over } = this.#setupOf(id, note, ending.signal);
    return {
      cwd: join(note.path, subfolder),
      news: { how: 'own', branch: note.branch, checkout },
      lines: [
        ...(fetched === false ? [notFetchedLine(from, fetchedAt, new Date(this.#now()))] : []),
        ...(line ? [line] : []),
      ],
      ...(setup ? { setup } : {}),
      keepFor: (session) => this.#join(id, session),
      discard: async () => {
        ending.abort();
        await over();
        await this.#undo(id, made, 'whole', true);
      },
    };
  }

  /**
   * What makes a folder that came back ready to work, as at its beginning: the copies, and the setup command. Files
   * that are there already, because they were saved, stay as they are.
   */
  async readyAgain(id: string, signal: AbortSignal): Promise<Pick<MadeFolder, 'lines' | 'setup'>> {
    const note = this.note(id);
    if (note?.state !== 'made') return {};
    const { copied, line } = note.checkout
      ? await this.#copy(note.checkout, note.path, signal)
      : { copied: [], line: null };
    if (copied.length > 0) this.write(id, { ...(this.note(id) ?? note), copied });
    const { setup } = this.#setupOf(id, note, new AbortController().signal);
    return { ...(line ? { lines: [line] } : {}), ...(setup ? { setup } : {}) };
  }

  /** The person's command for this repository, to run in the worktree; `over` settles when none of it runs. */
  #setupOf(
    id: string,
    note: OwnFolderNote,
    ending: AbortSignal,
  ): { readonly setup: MadeFolder['setup']; readonly over: () => Promise<unknown> } {
    const command = this.#options.setup?.(note.common) ?? null;
    const log = this.#log(id);
    let running: Promise<unknown> = Promise.resolve();
    const run = (stop: AbortSignal): Promise<SetupEnd> => {
      const one = this.#setUp(
        id,
        { command: command!, cwd: note.path, log },
        AbortSignal.any([stop, ending]),
      );
      running = one;
      return one;
    };
    return { setup: command === null ? undefined : { command, log, run }, over: () => running };
  }

  /** While it runs the note stays young, or another Lotsman would take the worktree for one left behind. */
  async #setUp(id: string, setup: FolderSetup, signal: AbortSignal): Promise<SetupEnd> {
    const beat = setInterval(() => {
      try {
        const note = this.note(id);
        if (note?.sessions.length === 0) this.write(id, { ...note, madeAt: this.#now() });
      } catch {
        // The next one.
      }
    }, BEAT_MS);
    try {
      return await runFolderSetup(setup, signal);
    } finally {
      clearInterval(beat);
    }
  }

  async #fetch({ common, remote }: OwnFolderOffer, signal: AbortSignal): Promise<boolean> {
    const { stdout } = await runQuietly(['sh', '-c', FETCH_SCRIPT], {
      input: lines(common, remote!.name, remote!.branch),
      limitMs: this.#options.fetchMs ?? FETCH_MS,
      signal,
    });
    return stdout.includes('fetched');
  }

  /** What `.worktreeinclude` names. No limit on the time, but on the amount; the person has Stop. */
  async #copy(
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<{ readonly copied: readonly CopiedFile[]; readonly line: FolderLine | null }> {
    const list = await runQuietly(['sh', '-c', LIST_SCRIPT], { input: lines(from), limitMs: null, signal });
    const { take, left, more } = chooseCopies(list.stdout);
    if (take.length === 0) return { copied: [], line: copiesLine([], left, more) };
    const { stdout } = await runQuietly(['sh', '-c', COPY_SCRIPT], {
      input: lines(from, to, ...take),
      limitMs: null,
      signal,
    });
    const copied = stdout.split('\n').flatMap((line): CopiedFile[] => {
      const [, hash, path] = /^copied ([0-9a-f]+) (.+)$/.exec(line) ?? [];
      return hash && path ? [{ path, hash }] : [];
    });
    const there = new Set(copied.map(({ path }) => path));
    return { copied, line: copiesLine(copied, [...take.filter((path) => !there.has(path)), ...left], more) };
  }

  ids(): string[] {
    try {
      return readdirSync(this.#notes)
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length))
        .filter(isOwnFolderId);
    } catch {
      return [];
    }
  }

  /**
   * `null`: not there, not to be read, or its folder is not `<root>/<id>/<name>` of this very root. Then nothing is
   * done on its word: what a note names can go by force (`UNDO_SCRIPT`).
   */
  note(id: string): OwnFolderNote | null {
    try {
      const note = ownFolderNoteFrom(JSON.parse(readFileSync(this.#file(id), 'utf8')));
      return note !== null && note.path === join(this.root, id, basename(note.path)) ? note : null;
    } catch {
      return null;
    }
  }

  /** The worktree each session has, with its branch as it was made. */
  bySession(): ReadonlyMap<string, { readonly path: string; readonly branch: string }> {
    const all = new Map<string, { path: string; branch: string }>();
    for (const id of this.ids()) {
      const note = this.note(id);
      if (note?.state === 'made')
        for (const session of note.sessions) all.set(session, { path: note.path, branch: note.branch });
    }
    return all;
  }

  /** `cwd` is in the worktree that is `session`'s own, not in one of another chat where it is a guest. */
  isOwnOf(cwd: string, session: string): boolean {
    const id = this.idOf(cwd);
    return id !== null && this.note(id)?.sessions.includes(session) === true;
  }

  /** The worktree of `session` was saved and removed, or is about to be gone. */
  isAway(session: string): boolean {
    return this.ids().some((id) => {
      const note = this.note(id);
      return (
        note !== null && note.state !== 'made' && note.state !== 'making' && note.sessions.includes(session)
      );
    });
  }

  /** `session` works where `other` does: it took that one's place (ADR 0029), which counts for nothing from now on. */
  joinAs(other: string, session: string): void {
    for (const id of this.ids()) {
      if (!this.note(id)?.sessions.includes(other)) continue;
      this.#join(id, session);
      this.#change(id, (note) => ({ ...note, replaced: [...new Set([...(note.replaced ?? []), other])] }));
    }
  }

  /**
   * Whoever started `session` ended it for good. `cwd`: where it works, for one that is a guest in the worktree of
   * another. Not for a stop, and not for an agent that rests.
   */
  end(session: string, cwd: string | null): void {
    for (const id of this.ids())
      this.#change(id, (note) =>
        note.sessions.includes(session) || (cwd !== null && isInside(cwd, note.path))
          ? { ...note, ended: { ...note.ended, [session]: this.#now() } }
          : null,
      );
  }

  /** `session` got a message: whoever ended it or started it over, it goes on. */
  goesOn(session: string): void {
    for (const id of this.ids())
      this.#change(id, (note) =>
        note.ended?.[session] === undefined && !note.replaced?.includes(session)
          ? null
          : without(note, new Set([session])),
      );
  }

  /** Change what is written down; `null` leaves it. Not for its state, which is for whoever has the lock. */
  #change(id: string, change: (note: OwnFolderNote) => OwnFolderNote | null): void {
    try {
      const note = this.note(id);
      const next = note && change(note);
      if (next) this.write(id, next);
    } catch (error) {
      this.#options.log(`a chat's working folder was not written down: ${reasonOf(error)}`);
    }
  }

  /** Nothing of it is left: neither a folder nor a saved state that anybody wants. */
  drop(id: string): void {
    const note = this.note(id);
    if (note !== null) this.#forget(id, note);
  }

  /** The six characters of the worktree that `cwd` is or was in, by the notes. */
  idOf(cwd: string): string | null {
    const root = this.root;
    if (!isInside(cwd, root)) return null;
    const id = cwd.slice(root.length + 1).split('/')[0]!;
    const note = isOwnFolderId(id) ? this.note(id) : null;
    return note !== null && isInside(cwd, note.path) ? id : null;
  }

  /** Those of `notes` whose worktree is provably still the one Lotsman made, by its path. */
  async proven(
    signal?: AbortSignal,
    notes: readonly (OwnFolderNote | null)[] = this.ids().map((id) => this.note(id)),
  ): Promise<ReadonlyMap<string, OwnFolderNote>> {
    const made = notes.flatMap((note) => (note?.state === 'made' ? [note] : []));
    if (made.length === 0) return new Map();
    const { stdout } = await runQuietly(['sh', '-c', PROVE_SCRIPT], {
      input: made.map(({ common, path, mark }) => lines(common, path, mark)).join(''),
      limitMs: LOOK_MS,
      ...(signal ? { signal } : {}),
    });
    const own = new Set(stdout.split('\n').map((line) => line.replace(/^own /, '')));
    return new Map(made.filter(({ path }) => own.has(path)).map((note) => [note.path, note]));
  }

  /**
   * What a crash or a start that failed left behind, ten minutes later. `folders`: where sessions work, for the case
   * that one got its folder and the note did not hear of it. `only`: these alone.
   */
  async tidy(folders: readonly string[], only: readonly string[] = this.ids()): Promise<void> {
    for (const id of only) {
      const note = this.note(id);
      if (note === null || (note.state !== 'making' && note.state !== 'made')) continue;
      if (!neverUsed(note, this.#now())) continue;
      if (folders.some((cwd) => isInside(cwd, note.path))) continue;
      const ours = note.branch === ownBranchName(id);
      const how = note.state === 'making' ? 'half' : 'whole';
      if (!(await this.#undo(id, note, how, ours || note.state === 'made')))
        this.#options.log(`a working folder no chat uses was kept: ${note.path}`);
    }
  }

  /** Those that no chat has. */
  unused(): string[] {
    return this.ids().filter((id) => {
      const note = this.note(id);
      return note !== null && hasNoChat(note);
    });
  }

  async #undo(id: string, note: OwnFolderNote, how: 'half' | 'whole', branch: boolean): Promise<boolean> {
    const { code } = await runQuietly(['sh', '-c', UNDO_SCRIPT], {
      input: lines(
        note.common,
        note.path,
        branch ? note.branch : '',
        note.start,
        note.mark,
        OWN_FOLDER_LOCK,
        how,
        ...(note.copied ?? []).map(({ path, hash }) => `${hash} ${path}`),
      ),
      limitMs: null,
    });
    // The repository itself is gone: there is nothing left to tell git, and nothing of the folder either.
    if (code !== 0 && (existsSync(note.path) || existsSync(note.common))) return false;
    this.#forget(id, note);
    return true;
  }

  /** The note, and the folder with the six characters when nothing else is in it. */
  #forget(id: string, note: OwnFolderNote): void {
    try {
      rmdirSync(dirname(note.path));
    } catch {
      // Not empty, or gone already.
    }
    rmSync(this.#log(id), { force: true });
    this.dropBundle(id);
    rmSync(this.#file(id), { force: true });
  }

  #join(id: string, session: string): void {
    try {
      const note = this.note(id);
      if (note === null || note.sessions.includes(session)) return;
      this.write(id, { ...note, sessions: [...note.sessions, session] });
    } catch (error) {
      this.#options.log(`a chat's working folder was not written down: ${reasonOf(error)}`);
    }
  }

  #freeId(): string {
    for (let tries = 0; tries < 20; tries++) {
      const id = Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
      if (!existsSync(join(this.root, id)) && !existsSync(this.#file(id))) return id;
    }
    throw new Error('no free name');
  }

  newMark(): string {
    return randomBytes(16).toString('hex');
  }

  /** For whoever holds the note: a chat that is being made, or `FolderKeeper` with its lock. */
  write(id: string, note: OwnFolderNote): void {
    writePrivateFile(this.#file(id), `${JSON.stringify(note)}\n`, 'own');
  }

  #file(id: string): string {
    return join(this.#notes, `${id}.json`);
  }

  get notesDir(): string {
    return this.#notes;
  }

  /** The saved state of one whose folder is gone, or came back from it. */
  bundle(id: string): string {
    return join(this.#notes, `${id}.bundle`);
  }

  dropBundle(id: string): void {
    rmSync(this.bundle(id), { force: true });
  }

  /** What the setup command wrote. */
  #log(id: string): string {
    return join(this.#notes, `${id}.log`);
  }
}

/**
 * `tidy`, once, for the process that hosts the sessions: at its start, and again when what is there now has got old
 * enough to tell. After a crash the service is back within seconds, and then runs for weeks. `cwds`: where sessions
 * work; read only when there is something to tidy.
 */
export function tidyOwnFolders(
  folders: OwnFolders,
  cwds: () => readonly string[],
  log: (line: string) => void,
  againMs = UNUSED_MS + BEAT_MS,
): { close(): void } {
  const left = folders.unused();
  const look = async (): Promise<void> => {
    try {
      await folders.tidy(cwds(), left);
    } catch (error) {
      log(`working folders: not tidied: ${reasonOf(error)}`);
    }
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (left.length > 0) {
    timer = setTimeout(() => void look(), againMs);
    void look();
  }
  return { close: () => void (timer && clearTimeout(timer)) };
}
