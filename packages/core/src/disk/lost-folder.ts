/**
 * A chat's own worktree that somebody removed, and not Lotsman (ADR 0060, point 24): `rm -rf`, `git worktree remove`, a
 * repository that is not where it was. **Nothing of it was saved**, and nobody says it was. It can be made again on its
 * branch, when the person says so. Pure: the app runs the script.
 */

import { _, fmt } from '../i18n.ts';
import { CHECK_OUT_AND_NAME, isDone, SCRATCH, wordsOf } from './saved-folder.ts';

/** A folder that is gone, in the card of its chat. */
export interface LostFolderView {
  /** It is being made again right now. */
  readonly coming?: true;
  /** The last try failed. */
  readonly stuck?: true;
}

/**
 * Makes the worktree with `mark` again in \`new\`, a folder beside its place, which gets its name when all is there.
 *
 * What git still knows of it is used as it is, so a branch it changed to and what was staged come back too. Once git
 * has forgotten it, it is made on `branch`. **No branch is made or moved**, and a worktree somebody moved is left alone.
 */
export const REMAKE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r new; IFS= read -r mark; IFS= read -r lock; IFS= read -r branch
IFS= read -r s
${SCRATCH}
made=
stop() {
  [ -z "$made" ] || rm -rf -- "$dir"
  printf 'why %s\\n' "$1"; [ -z "$2" ] || printf 'said %s\\n' "$(printf %s "$2" | tr '\\n' ' ' | cut -c1-300)"; echo end; exit 0
}
[ -n "$mark" ] && [ -d "$common/objects" ] || stop repository
[ ! -e "$path" ] && [ ! -L "$path" ] || stop place
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$common" "$@" </dev/null; }
f() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$dir" --work-tree="$new" "$@"; }
dir=
for one in "$common"/worktrees/*/; do
  one=\${one%/}; [ -f "$one/gitdir" ] && [ ! -L "$one" ] || continue
  back=$(cat "$one/gitdir"); case $back in /*) ;; *) back=$(realpath -m -- "$one/$back") ;; esac
  if [ "$(cat "$one/lotsman" 2>/dev/null)" = "$mark" ]; then
    case $back in "$path/.git" | "$new/.git") dir=$one ;; *) stop moved ;; esac
  elif [ "$back" = "$new/.git" ]; then
    # Of a try that was cut off before it had its mark.
    rm -rf -- "$one"
  fi
done
unset GIT_NO_LAZY_FETCH
GIT_TERMINAL_PROMPT=0; GIT_ASKPASS=/bin/false; SSH_ASKPASS=/bin/false; export GIT_TERMINAL_PROMPT GIT_ASKPASS SSH_ASKPASS
if [ -n "$dir" ]; then
  mkdir -- "$new" && printf 'gitdir: %s\\n' "$dir" >"$new/.git" || stop failed
else
  g show-ref -q --verify "refs/heads/$branch" || stop branch
  ! g worktree list --porcelain | grep -qxF "branch refs/heads/$branch" || stop elsewhere
  out=$(g worktree add -q --no-checkout --lock --reason "$lock" -- "$new" "$branch" 2>&1) || stop failed "$out"
  dir=$(sed -n '1s/^gitdir: //p' "$new/.git"); case $dir in /*) ;; *) dir=$new/$dir ;; esac
  dir=$(cd "$dir" && pwd -P) && [ "\${dir%/*}" = "$(cd "$common/worktrees" && pwd -P)" ] || { dir=; stop failed; }
  made=1
  printf '%s\\n' "$mark" >"$dir/lotsman" || stop failed
fi
at added
cd "$new" || stop failed
f rev-parse -q --verify 'HEAD^{commit}' </dev/null >/dev/null 2>&1 || stop branch
[ -f "$dir/index" ] || out=$(f read-tree HEAD </dev/null 2>&1) || stop failed "$out"
# Not what a sparse checkout leaves out, nor what a merge has not decided.
f ls-files -t -z </dev/null >"$s/tags" 2>/dev/null || stop failed
grep -z '^H ' "$s/tags" | cut -z -c3- >"$s/same"
: >"$s/raw"; : >"$s/new"
${CHECK_OUT_AND_NAME}
printf 'on %s\\nend\\n' "$(f symbolic-ref -q --short HEAD </dev/null)"`;

/** Why it is not made again. Nothing has changed in every case. */
export type NotRemade =
  | { readonly why: 'repository' | 'branch' | 'elsewhere' | 'moved' | 'place' | 'busy' }
  | { readonly why: 'failed'; readonly said: string };

const PLAIN = ['repository', 'branch', 'elsewhere', 'moved', 'place'] as const;

export type RemakeAnswer =
  | NotRemade
  | { readonly branch: string | null; readonly missing: readonly string[]; readonly why?: undefined };

export function remadeFrom(output: string): RemakeAnswer {
  if (!isDone(output)) return { why: 'failed', said: '' };
  const all = wordsOf(output);
  const why = all('why')[0];
  const plain = PLAIN.find((one) => one === why);
  if (plain !== undefined) return { why: plain };
  const on = all('on')[0];
  if (why !== undefined || on === undefined) return { why: 'failed', said: all('said')[0] ?? '' };
  return { branch: on || null, missing: all('missing') };
}

export function notRemadeText(problem: NotRemade): string {
  switch (problem.why) {
    case 'repository':
      return _('Its repository is not where it was, so the folder cannot be made again.');
    case 'branch':
      return _('Its branch is not there any more, so the folder cannot be made again.');
    case 'elsewhere':
      return _('Its branch is checked out in another folder, so the folder cannot be made again.');
    case 'moved':
      return _('Somebody moved this folder with git. It is left where it is now.');
    case 'place':
      return _('Something else is at its place now.');
    case 'busy':
      return _('Lotsman is at work on this folder already. Try again in a moment.');
    case 'failed':
      return problem.said === ''
        ? _('The folder could not be made again.')
        : fmt(_('The folder could not be made again: {reason}.'), {
            reason: problem.said.replace(/^(fatal|error): /, '').replace(/[.\s]+$/, ''),
          });
  }
}

/** The sentence is for the person. */
export class NotRemadeError extends Error {
  readonly problem: NotRemade;

  constructor(problem: NotRemade) {
    super(notRemadeText(problem));
    this.name = 'NotRemadeError';
    this.problem = problem;
  }
}
