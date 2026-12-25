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
  isBranchName,
  isInside,
  isOwnFolderId,
  isStartPoint,
  neverUsed,
  OWN_FOLDER_LOCK,
  ownBranchName,
  OwnFolderError,
  ownFolderMade,
  ownFolderName,
  ownFolderNoteFrom,
  ownFolderOfferFrom,
  type MadeFolder,
  type OwnFolderNote,
  type OwnFolderOffer,
  type OwnFolderProblem,
  type OwnFolderWish,
  UNUSED_MS,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

const LOOK_MS = 20_000;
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
for file in "$common/FETCH_HEAD" "$common"/worktrees/*/FETCH_HEAD; do
  ! grep -q "^$start" "$file" 2>/dev/null || stat -c 'fetched %Y' "$file" 2>/dev/null
done
stat -c 'fetched %Y' "$common/logs/$ref" "$common/logs/\${ref%/*}/HEAD" 2>/dev/null
echo end`;

/**
 * Hooks stay off, filters run (point 6). The branch is made from the commit and not from a remote's branch, or git
 * would push it there. `GIT_NO_LAZY_FETCH` goes, because a partial clone has to fetch the files it lacks.
 */
export const MAKE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r branch; IFS= read -r start; IFS= read -r mark; IFS= read -r lock
${QUIET_GIT}
${TAKEN}
git check-ref-format --branch "$branch" >/dev/null 2>&1 || { echo 'why name'; exit 1; }
! taken "$branch" || { echo 'why taken'; exit 1; }
out=$(g branch --no-track -- "$branch" "$start" 2>&1) || { said "$out"; exit 1; }
echo branched
unset GIT_NO_LAZY_FETCH
out=$(g worktree add -q --lock --reason "$lock" -- "$path" "$branch" 2>&1) || { said "$out"; exit 1; }
dir=$(git -C "$path" rev-parse --absolute-git-dir) && printf '%s\\n' "$mark" >"$dir/lotsman" || exit 1
echo made`;

/**
 * Take one back that no chat got. `half` is one that was cut off while git made it: nobody ever worked in it, and
 * what is there came out of git, so only that one goes by force. The branch goes only where it still is at its start.
 */
const UNDO_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r branch; IFS= read -r start; IFS= read -r mark; IFS= read -r lock
IFS= read -r half
${QUIET_GIT}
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
  left=$(git -c core.fsmonitor=false -C "$path" status --porcelain --ignored 2>/dev/null) && [ -z "$left" ] || exit 1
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

export interface OwnFoldersOptions {
  /** Where the worktrees are, `…/worktrees`; the notes are in `…/worktrees.d`. */
  readonly root: string;
  readonly log: (line: string) => void;
  readonly now?: () => number;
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
    const offer = await this.check(cwd, wish, signal);
    if ('why' in offer) throw new OwnFolderError(offer);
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
        mark: randomBytes(16).toString('hex'),
        madeAt: this.#now(),
        sessions: [],
      };
      this.#write(id, note);
    } catch (error) {
      throw new OwnFolderError({ why: 'other', said: reasonOf(error) });
    }
    // Still at it, for another Lotsman that looks for what was left behind (`tidy`).
    const beat = setInterval(() => {
      try {
        this.#write(id, { ...note, madeAt: this.#now() });
      } catch {
        // The next one, or the end, says it.
      }
    }, BEAT_MS);
    // No limit: a big repository takes its time, and the person has Stop.
    const { stdout } = await runQuietly(['sh', '-c', MAKE_SCRIPT], {
      input: lines(note.common, note.path, note.branch, note.start, note.mark, OWN_FOLDER_LOCK),
      limitMs: null,
      signal,
    });
    clearInterval(beat);
    const problem = ownFolderMade(stdout, note.branch);
    if (problem !== null) {
      const branched = wish.branch === null || stdout.split('\n').includes('branched');
      await this.#undo(id, note, 'half', branched);
      throw new OwnFolderError(problem);
    }
    try {
      this.#write(id, { ...note, state: 'made' });
    } catch (error) {
      await this.#undo(id, note, 'half', true);
      throw new OwnFolderError({ why: 'other', said: reasonOf(error) });
    }
    return {
      cwd: join(note.path, offer.subfolder),
      news: { how: 'own', branch: note.branch, checkout: offer.checkout },
      keepFor: (session) => this.#join(id, session),
      discard: async () => void (await this.#undo(id, note, 'whole', true)),
    };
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

  /** `session` works where `other` does: it took that one's place (ADR 0029). */
  joinAs(other: string, session: string): void {
    for (const id of this.ids()) if (this.note(id)?.sessions.includes(other)) this.#join(id, session);
  }

  /** Those of the notes whose worktree is provably still the one Lotsman made, by its path. */
  async proven(signal?: AbortSignal): Promise<ReadonlyMap<string, OwnFolderNote>> {
    const made = this.ids().flatMap((id) => {
      const note = this.note(id);
      return note?.state === 'made' ? [note] : [];
    });
    if (made.length === 0) return new Map();
    const { stdout } = await runQuietly(['sh', '-c', PROVE_SCRIPT], {
      input: made.map(({ common, path, mark }) => lines(common, path, mark)).join(''),
      limitMs: LOOK_MS,
      ...(signal ? { signal } : {}),
    });
    const own = new Set(stdout.split('\n').map((line) => line.replace(/^own /, '')));
    return new Map(made.filter(({ path }) => own.has(path)).map((note) => [note.path, note]));
  }

  /** The worktree at `path` was removed; its note says nothing any more. */
  removed(path: string): void {
    for (const id of this.ids()) {
      const note = this.note(id);
      if (note?.path === path) this.#forget(id, note);
    }
  }

  /**
   * What a crash or a start that failed left behind, ten minutes later. `folders`: where sessions work, for the case
   * that one got its folder and the note did not hear of it. `only`: these alone.
   */
  async tidy(folders: readonly string[], only: readonly string[] = this.ids()): Promise<void> {
    for (const id of only) {
      const note = this.note(id);
      if (note === null || !neverUsed(note, this.#now())) continue;
      if (folders.some((cwd) => isInside(cwd, note.path))) continue;
      const ours = note.branch === ownBranchName(id);
      const how = note.state === 'making' ? 'half' : 'whole';
      if (!(await this.#undo(id, note, how, ours || note.state === 'made')))
        this.#options.log(`a working folder no chat uses was kept: ${note.path}`);
    }
  }

  /** Those that no chat has. */
  unused(): string[] {
    return this.ids().filter((id) => this.note(id)?.sessions.length === 0);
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
    rmSync(this.#file(id), { force: true });
  }

  #join(id: string, session: string): void {
    try {
      const note = this.note(id);
      if (note === null || note.sessions.includes(session)) return;
      this.#write(id, { ...note, sessions: [...note.sessions, session] });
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

  #write(id: string, note: OwnFolderNote): void {
    writePrivateFile(this.#file(id), `${JSON.stringify(note)}\n`, 'own');
  }

  #file(id: string): string {
    return join(this.#notes, `${id}.json`);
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
