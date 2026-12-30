/**
 * How the state of a worktree Lotsman made is saved to a file, and how it comes back (ADR 0060, points 12 to 20).
 * Pure: the app runs the scripts and hands their output over.
 *
 * **What cannot be told or saved keeps the folder.** Every script says `end` as its last line; without it nothing it
 * said counts. The person's own git settings are asked for lists only (what is ignored, which attributes hold). Every
 * content is read by a repository of Lotsman's own that borrows the objects, so no hook, filter, monitor, signing or
 * external program of the person's repository runs while something is saved.
 */

import { _, _n, fmt } from '../i18n.ts';
import { diskText } from './space.ts';
import { REBUILT } from './worktrees.ts';

/** More than this is not saved, and the folder stays. */
export const MOST_SAVED_BYTES = 200_000_000;

/** The one ref in the bundle: a commit in the shape of a `git stash`. */
export const SAVED_REF = 'refs/lotsman/saved';

const rebuilt = [...REBUILT];

/** `scratch <dir> <objects>…`: an empty repository without any setting of the person's, that borrows objects. */
export const SCRATCH = `
LC_ALL=C; GIT_NO_REPLACE_OBJECTS=1; export LC_ALL GIT_NO_REPLACE_OBJECTS
unset GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_NAMESPACE \\
  GIT_ATTR_SOURCE GIT_EXTERNAL_DIFF GIT_TEMPLATE_DIR GIT_REPLACE_REF_BASE
# No index: git fails on an empty file, and not on one that is not there.
I=/nowhere/index
bare() { # with the index \$I
  env GIT_INDEX_FILE="$I" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ATTR_NOSYSTEM=1 git \\
    -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.autocrlf=false -c core.compression=1 \\
    -c core.protectHFS=false -c core.protectNTFS=false -c core.logAllRefUpdates=false -c gc.auto=0 "$@"
}
scratch() {
  at=$1; shift
  bare init -q --bare --object-format="$fmt" --template= "$at" >/dev/null 2>&1 || return 1
  mkdir -p "$at/info" "$at/objects/info" || return 1
  # Above every .gitattributes: a file is what it is, byte for byte.
  echo '* -text -ident -filter -working-tree-encoding' >"$at/info/attributes"
  printf '%s\\n' "$@" >"$at/objects/info/alternates"
  [ ! -s "$common/shallow" ] || cp -- "$common/shallow" "$at/shallow"
}
lf() { tr '\\0\\n' '\\n\\001'; } # a name per line, and back
nul() { tr '\\n\\001' '\\0\\n'; }
there() { xargs -0 -r sh -c 'for p do { [ -e "./$p" ] || [ -L "./$p" ]; } && printf "%s\\\\0" "$p"; done; :' sh; }`;

/** `owned`: whether the worktree at $w is the one with $mark that git knows as $path, checked both ways; sets $dir. */
const OWNED = `
owned() {
  dir=$(sed -n '1s/^gitdir: //p' "$w/.git" 2>/dev/null)
  case $dir in '') return 1 ;; /*) ;; *) dir=$w/$dir ;; esac
  dir=$(cd "$dir" 2>/dev/null && pwd -P) || return 1
  [ "$(cd "$common/worktrees" 2>/dev/null && pwd -P)" = "\${dir%/*}" ] || return 1
  [ "$(cat "$dir/lotsman" 2>/dev/null)" = "$mark" ] || return 1
  back=$(cat "$dir/gitdir" 2>/dev/null)
  case $back in /*) ;; *) back=$(realpath -m -- "$dir/$back") ;; esac
  [ "$back" = "$path/.git" ]
}`;

/**
 * `own_tree`: git's folder `$dir` of the worktree at `$path` names it, where git would go by somebody else's
 * `core.worktree`. With `extensions.worktreeConfig` on, one in the shared settings (every submodule has it) counts
 * for each worktree: git then looks at the wrong folder and takes every file for deleted, and `git add -A` commits
 * that. `g` is git in the repository `$common`.
 */
export const OWN_TREE = `
own_tree() {
  [ "$(g config --type=bool extensions.worktreeConfig 2>/dev/null)" = true ] || return 0
  g config --file "$common/config" core.worktree >/dev/null 2>&1 || return 0
  g config --file "$dir/config.worktree" core.worktree "$path"
}`;

/**
 * Files as git has them, those named in `$s/same`, with the person's filters; then what of `same`, `raw` and `new` is
 * not there, and git's own note of where the worktree is. `f`: git in the worktree `$new`, whose git folder is `$dir`.
 */
export const CHECK_OUT_AND_NAME = `${OWN_TREE}
own_tree || stop failed
# The unchanged ones last: their line ends and filters go by the .gitattributes that is there now, as they did before.
if ! f checkout-index -q -u -z --stdin <"$s/same" >/dev/null 2>&1; then
  # A filter that fails ends it all. So the files with a filter one by one, and the others without them.
  there <"$s/same" | sort -zu | comm -z -23 "$s/same" - >"$s/rest"
  f check-attr -z --stdin filter <"$s/rest" 2>/dev/null | lf |
    awk 'NR % 3 == 1 { name = $0 } NR % 3 == 0 && $0 != "unspecified" && $0 != "unset" { print name }' | nul >"$s/filtered"
  sort -zu "$s/filtered" | comm -z -13 - "$s/rest" | f checkout-index -q -z --stdin >/dev/null 2>&1
  export dir new
  xargs -0 -r -n 1 -P 4 sh -c 'exec git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$dir" --work-tree="$new" \\
    checkout-index -q -- "$1" </dev/null >/dev/null 2>&1 || :' sh <"$s/filtered"
fi
at checked-out
# What has to be there and is not: a filter of the person's that failed.
cat "$s/same" "$s/raw" "$s/new" >"$s/all" || stop failed
sort -zu "$s/all" >"$s/want"
there <"$s/want" | sort -zu | comm -z -23 "$s/want" - | tr '\\0\\n' '\\n ' | head -200 | sed 's/^/missing /'
place=\${path%/*/*}; place=\${path#"$place"}
case $(cat "$dir/gitdir") in /*) printf '%s\\n' "$path/.git" >"$dir/gitdir" ;;
  *) sed "s|/[^/]*/[^/]*/[.]git$|$place/.git|" "$dir/gitdir" >"$s/gitdir" && cat "$s/gitdir" >"$dir/gitdir" ;; esac`;

/**
 * Says `own` when the folder `w` is the worktree, `other` when it is none or another one, and `unknown` when that
 * cannot be told: it cannot be read, or its repository is not there to be asked.
 */
export const WHOSE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r w; IFS= read -r mark
${OWNED}
if [ ! -d "$w" ] || [ -L "$w" ]; then echo other
elif [ ! -r "$w" ] || [ ! -x "$w" ]; then echo unknown
elif [ ! -e "$w/.git" ]; then echo other
elif [ ! -d "$common/objects" ]; then echo unknown
elif owned; then echo own
else echo other; fi`;

/**
 * One look at a worktree. The input: the repository's git folder, the path git knows, where the folder is right now,
 * the mark, the checkout the copies came from, the mode, an empty folder for the work, the limit in bytes, and then a
 * line \`<hash> <path>\` per copy. \`dir\` is taken from the folder and checked both ways (point 9). Git is never left to
 * find it: for a folder with another name it could write that name down.
 *
 * - \`look\`: only why it stays, and the ignored files nobody could make again.
 * - \`save\`: the bundle too, as \`part\`, read back by a repository that knows only what the person's has.
 * - \`count\`: how many commits and files are nowhere else, without a bundle.
 * - \`again\`: the state once more. **The same state always makes the same commit**, so its name says whether anything
 *   changed, whatever the clock does.
 */
export const SAVE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r w; IFS= read -r mark; IFS= read -r checkout; IFS= read -r mode
IFS= read -r s; IFS= read -r most
copies=$(cat)
${SCRATCH}
${OWNED}
no=
why() { no=1; printf 'why %s\\n' "$1"; }
stop() { why "$1"; [ -z "$2" ] || printf 'at %s\\n' "$2"; echo end; exit 0; }
[ -e "$w" ] || [ -L "$w" ] || stop lost
[ -d "$common/objects" ] || stop repository
[ -d "$w" ] && [ ! -L "$w" ] && owned || stop foreign
cd "$w" || stop gone
qi() {
  git -c core.fsmonitor=false -c core.untrackedCache=false -c core.hooksPath=/dev/null -c core.quotePath=false \\
    --git-dir="$dir" --work-tree="$w" "$@" 2>/dev/null
}
q() { qi "$@" </dev/null; }

[ ! -e "$dir/index.lock" ] || why program
for one in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG BISECT_START rebase-merge rebase-apply sequencer; do
  [ ! -e "$dir/$one" ] || { why unfinished; break; }
done
head=$(q rev-parse -q --verify 'HEAD^{commit}') || stop no-commit
[ -f "$dir/index" ] && q ls-files >/dev/null || stop unknown
[ -z "$(q ls-files -u | head -c1)" ] || why unfinished
[ -z "$(q for-each-ref --count=1 refs/worktree)" ] || why unknown
sub=
if [ -n "$(ls -A "$dir/modules" 2>/dev/null)" ] || q ls-files -s -z | grep -z '^160000 ' | cut -z -f2- |
  xargs -0 -r sh -c 'for p do [ -z "$(ls -A "./$p" 2>/dev/null)" ] || echo full; done' sh | grep -q full; then
  sub=1; why submodules
fi
# Git passes over a folder it may not read without a word, and an ignored one can hold a repository.
M=$(id -u)
found=$(find . -xdev -mindepth 1 \\( -type d ! \\( -readable -executable \\) -printf 'closed\\n' -prune \\) \\
  -o \\( -type d ! -uid "$M" -printf 'user\\n' -prune \\) -o \\( -name .git -printf '/%P\\n' -prune \\) 2>/dev/null) || why unreadable
! printf '%s\\n' "$found" | grep -qx closed || why unreadable
! printf '%s\\n' "$found" | grep -qx user || why other-user
if [ -n "$sub" ]; then :; elif printf '%s\\n' "$found" | grep '^/' | grep -vx '/\\.git' |
  grep -qvE '/(${rebuilt.map((name) => name.replaceAll('.', '\\\\.')).join('|')})/' ||
  q ls-files -z -o --exclude-standard | grep -qz '/$'; then
  why holds-another
fi
if q worktree list --porcelain | sed -n 's/^worktree //p' | awk -v p="$path/" 'index($0, p) == 1 { f = 1 } END { exit !f }'; then
  why holds-another
fi
esc=$(printf %s "$w" | sed 's/ /\\\\040/g')
! awk -v p="$esc/" 'index($5, p) == 1 { f = 1 } END { exit !f }' /proc/self/mountinfo 2>/dev/null || why other-disk

# The last first, so that a folder comes after what is in it: one that only holds ignored files is named by them.
ours() { # <path>: a copy from .worktreeinclude as it was made, whose original is still there
  [ -f "$1" ] && [ ! -L "$1" ] && [ -f "$checkout/$1" ] &&
    printf '%s\\n' "$copies" | grep -qxF "$(bare hash-object --no-filters -- "$1" 2>/dev/null) $1"
}
left=$(q ls-files -z -o -i --exclude-standard --directory | sort -zr | tr '\\0\\n' '\\n\\001' | {
  last=
  while IFS= read -r one; do
    case $one in */)
      case $last in "$one"*) continue ;; esac
      last=$one
      case "/\${one%/}" in ${rebuilt.map((name) => `*/${name}`).join(' | ')}) continue ;; esac
      find "./\${one%/}" ! -type d </dev/null 2>/dev/null | while IFS= read -r file; do
        ours "\${file#./}" </dev/null || { echo other; break; }
      done | grep -q other || continue ;;
    *) last=$one; ! ours "$one" </dev/null || continue ;;
    esac
    printf '%s\\n' "$one"
  done
} | sort)
if [ -n "$left" ]; then
  printf '%s\\n' "$left" | head -200 | sed 's/^/ignored /'
  printf 'ignored-all %s %s\\n' "$(printf '%s\\n' "$left" | bare hash-object --stdin)" "$(printf '%s\\n' "$left" | grep -c '')"
fi
branch=$(q symbolic-ref -q HEAD)
printf 'head %s\\nbranch %s\\n' "$head" "$branch"
if [ "$mode" = look ] || [ -n "$no" ]; then echo end; exit 0; fi

fmt=$(q rev-parse --show-object-format) || stop unknown
if [ "$mode" != again ]; then
  R=$s/repo; scratch "$R" "$common/objects" || stop failed borrow
else
  R=$s/again; scratch "$R" "$common/objects" "$s/repo/objects" || stop failed borrow-again
fi
r() { # <index> …
  I=$R/$1; shift
  bare -c core.bare=false -c user.name=Lotsman -c user.email=lotsman@localhost --git-dir="$R" --work-tree="$w" "$@" 2>/dev/null
}
at listing
# With its time, or a file changed right after it was written would pass for unchanged.
cp -p -- "$dir/index" "$R/now" || stop unknown
for one in "$dir"/sharedindex.*; do [ ! -e "$one" ] || cp -p -- "$one" "$R/" || stop unknown; done
# Files somebody told git not to look at: look. One that is left out of a sparse checkout is no deletion.
r now ls-files -v -z | grep -zE '^[a-z] ' | cut -z -c3- >"$R/hidden"
r now ls-files -v -z | grep -zE '^[Ss] ' | cut -z -c3- | there >"$R/kept"
[ ! -s "$R/hidden" ] || r now update-index --no-assume-unchanged -z --stdin <"$R/hidden" || stop failed marks-hidden
[ ! -s "$R/kept" ] || r now update-index --no-skip-worktree -z --stdin <"$R/kept" || stop failed marks-kept
r now diff-files -z --name-only --no-renames --diff-filter=D --ignore-submodules=all >"$R/deleted" || stop failed deleted
r now diff-files -z --name-only --no-renames --diff-filter=d --ignore-submodules=all >"$R/changed" || stop failed changed
# Unchanged for git, but a checkout would write other bytes: $Id$, encodings, line ends, and what a filter did not do.
q ls-files -z >"$R/names" && qi check-attr -z --stdin ident working-tree-encoding filter text eol crlf <"$R/names" >"$R/attributes" || stop failed attributes
lf <"$R/attributes" | awk 'NR % 3 == 1 { name = $0 } NR % 3 == 2 { attr = $0 }
  NR % 3 == 0 && $0 != "unspecified" && $0 != "unset" {
    print (attr == "filter" ? "filter " : attr ~ /^(text|eol|crlf)$/ ? "ends " : "other ") name }' >"$R/special"
sed -n 's/^other //p' "$R/special" | nul | there >"$R/converted"
crlf=$(q config core.autocrlf)
case $crlf in [Tt][Rr][Uu][Ee] | [Yy][Ee][Ss] | [Oo][Nn] | 1) crlf=true ;; esac
: >"$R/ends"
# Reads every file twice, so only where git changes line ends at all.
if grep -q '^ends ' "$R/special" || case $crlf in '' | [Ff][Aa][Ll][Ss][Ee] | [Nn][Oo] | [Oo][Ff][Ff] | 0) false ;; esac; then
  q ls-files --eol -z >"$R/ends" || stop failed line-ends
fi
lf <"$R/ends" | CRLF=$crlf awk '{
  tab = index($0, "\\t"); split(substr($0, 1, tab - 1), a, " "); name = substr($0, tab + 1)
  i = substr(a[1], 3); w = substr(a[2], 3); attr = substr($0, 1, tab - 1); if (w == "") next
  ends = attr ~ /eol=crlf/ || (ENVIRON["CRLF"] == "true" && attr !~ /attr\\/-text/ && attr !~ /eol=lf/)
  plain = i == w && (!ends || i == "-text" || i == "none")
  if (!plain && !(ends && i == "lf" && w == "crlf")) print name
}' | nul | there >>"$R/converted"
sed -n 's/^filter //p' "$R/special" >"$R/filtered"
if [ -s "$R/filtered" ]; then
  q ls-files -s -z >"$R/entries" || stop failed filtered
  lf <"$R/entries" | awk 'NR == FNR { want[$0]; next } substr($0, index($0, "\\t") + 1) in want' "$R/filtered" - >"$R/few"
  cut -f2- "$R/few" >"$R/few-names"
  sed 's/^[0-9]* \\([0-9a-f]*\\) .*/\\1/' "$R/few" >"$R/few-blobs"
  r now cat-file --batch-check='%(objectsize)' <"$R/few-blobs" >"$R/few-sizes" || stop failed filtered-sizes
  # As large as in git: it is what git has, and no filter ran on it.
  nul <"$R/few-names" | xargs -0 -r stat --printf '%s %n\\0' -- 2>/dev/null | lf | sort >"$R/have"
  paste -d' ' "$R/few-sizes" "$R/few-names" | sort | comm -12 - "$R/have" | cut -d' ' -f2- | nul >>"$R/converted"
  # A file of Git LFS whose content is not in the repository's own store would come back as a pointer.
  store=$(q config --type=path lfs.storage); case $store in '') store=$common/lfs ;; /*) ;; *) store=$common/$store ;; esac
  paste -d' ' "$R/few-sizes" "$R/few-blobs" | awk '$1 < 1024 { print $2 }' | sort -u | r now cat-file --batch |
    awk '/^[0-9a-f]+ blob [0-9]+$/ { blob = $1 } /^oid sha256:[0-9a-f]+$/ { print blob, substr($0, 12) }' |
    while read -r blob oid; do
      rest=\${oid#??}
      [ -f "$store/objects/\${oid%"$rest"}/\${rest%"\${rest#??}"}/$oid" ] || printf '%s\\n' "$blob"
    done >"$R/lost"
  awk 'NR == FNR { lost[$1]; next } $2 in lost' "$R/lost" "$R/few" | cut -f2- | nul | there >>"$R/converted"
fi
cat "$R/converted" >>"$R/changed" || stop failed converted
sort -zu -o "$R/deleted" "$R/deleted"
sort -zu "$R/changed" | comm -z -23 - "$R/deleted" >"$R/raw"
q ls-files -z -o --exclude-standard >"$R/untracked" || stop failed untracked

# The branch every other one starts from: what it has needs no saving.
base=
remotes=$(q remote)
for remote in $remotes; do
  ref=$(q symbolic-ref -q "refs/remotes/$remote/HEAD") || ref=
  for name in main master; do
    [ -n "$ref" ] || ! q show-ref -q --verify "refs/remotes/$remote/$name" || ref="refs/remotes/$remote/$name"
  done
  [ -z "$ref" ] || base="$base ^$(q rev-parse -q --verify "$ref^{commit}")"
done
if [ -z "$base" ]; then
  for name in $(q config init.defaultBranch) main master; do
    ! q show-ref -q --verify "refs/heads/$name" || { base="^$(q rev-parse -q --verify "refs/heads/$name^{commit}")"; break; }
  done
fi
if [ "$mode" != again ]; then
  bytes=$(cat "$R/raw" "$R/untracked" | xargs -0 -r stat --printf '%s\\n' -- 2>/dev/null | awk '{ s += $1 } END { printf "%.0f", s }')
  packed=$(q rev-list --disk-usage --objects "$head" $base)
  bytes=$((bytes + \${packed:-0}))
  printf 'bytes %s\\n' "$bytes"
  [ "$bytes" -le "$most" ] || stop size
  # Once as objects and once as the bundle, and some air.
  free=$(df -Pk "$s" | awk 'NR == 2 { print $4 }')
  [ "\${free:-0}" -gt $((bytes / 512 + 65536)) ] || stop space
fi
at hashing
# Not the index itself, which can name files somebody only meant to add.
r now hash-object -w -t blob /dev/null >/dev/null && none=$(r now hash-object -w -t tree /dev/null) || stop failed empty
r now ls-files -s -z | r i update-index -z --index-info || stop failed index
[ -e "$R/i" ] || r i read-tree --empty || stop failed empty-index
index=$(r i write-tree) || stop unfinished
cp -- "$R/i" "$R/w" || stop failed copy-index
r w update-index -z --force-remove --stdin <"$R/deleted" || stop failed tree-deleted
r w update-index -z --add --replace --stdin <"$R/raw" || stop unreadable
tree=$(r w write-tree) || stop failed tree
# Those of them that are the same as in git. The trees do not tell them from the others, so the commit names them.
r now diff-tree -r -z --name-only --no-renames "$index" "$tree" >"$R/differs" || stop failed differs
sort -zu -o "$R/differs" "$R/differs"
sort -zu "$R/converted" | comm -z -12 - "$R/raw" | comm -z -23 - "$R/differs" | lf >"$R/exact"
new=$none
if [ -s "$R/untracked" ]; then
  r u update-index -z --add --stdin <"$R/untracked" || stop unreadable
  new=$(r u write-tree) || stop failed new-tree
fi
when=$(r now show -s --format=%ct "$head"); case $when in '' | *[!0-9]*) when=1000000000 ;; esac
GIT_AUTHOR_DATE="@$when +0000"; GIT_COMMITTER_DATE=$GIT_AUTHOR_DATE; export GIT_AUTHOR_DATE GIT_COMMITTER_DATE
a=$(echo 'Lotsman: what was staged' | r now commit-tree "$index" -p "$head") &&
  b=$(echo 'Lotsman: what git did not know' | r now commit-tree "$new") &&
  saved=$({ echo 'Lotsman: the working folder'; [ ! -s "$R/exact" ] || { echo; cat "$R/exact"; }; } | r now commit-tree "$tree" -p "$head" -p "$a" -p "$b") || stop failed commit
if [ "$mode" = save ]; then
  at bundling
  r now update-ref ${SAVED_REF} "$saved" && r now bundle create -q "$s/part" ${SAVED_REF} $base >/dev/null || stop failed bundle
  at checking
  # As it will be read one day: into an empty repository that has what the person's has, and nothing of Lotsman's.
  scratch "$s/check" "$common/objects" || stop failed check-repository
  c() { bare --git-dir="$s/check" "$@" 2>/dev/null; }
  c -c fetch.unpackLimit=1 fetch -q "$s/part" ${SAVED_REF}:${SAVED_REF} && [ "$(c rev-parse ${SAVED_REF})" = "$saved" ] || stop failed check-fetch
  for one in "$s"/check/objects/pack/*.idx; do c show-index --object-format="$fmt" <"$one"; done | cut -d' ' -f2 | sort -u >"$s/has"
  r now rev-list --objects "$saved" $base | cut -d' ' -f1 | sort -u >"$s/needs"
  [ -s "$s/needs" ] && [ -z "$(comm -13 "$s/has" "$s/needs")" ] || stop failed check-objects
  sync -- "$s/part" || stop failed check-disk
fi
if [ "$mode" != again ]; then
  printf 'commits %s\\n' "$(r now rev-list --count "$head" $base)"
  printf 'files %s\\n' "$({ cat "$R/differs" "$R/untracked"; r now diff-index --cached -z --name-only --no-renames "$head"; } | sort -zu | tr -cd '\\0' | wc -c)"
fi
at saved
printf 'saved %s\\n' "$saved"
echo end`;

/**
 * Puts a saved state into \`new\`, a folder beside its place, which gets its name when all is there. The branch is
 * never moved: it is taken when it is where it was, made again when it is gone, and else the state gets one beside it.
 *
 * Into the person's repository go only the commits and what was staged, as they were before. Untracked files never do.
 * Unchanged files come out of git with the person's filters; what one of them fails on is named. The others are
 * written byte for byte.
 */
export const RESTORE_SCRIPT = `
IFS= read -r common; IFS= read -r path; IFS= read -r new; IFS= read -r mark; IFS= read -r lock; IFS= read -r bundle
IFS= read -r saved; IFS= read -r branch; IFS= read -r s
${SCRATCH}
stop() { printf 'why %s\\n' "$1"; [ -z "$2" ] || printf 'said %s\\n' "$(printf %s "$2" | tr '\\n' ' ' | cut -c1-300)"; echo end; exit 0; }
[ -d "$common/objects" ] || stop repository
[ -s "$bundle" ] || stop bundle
[ ! -e "$path" ] || [ -z "$(ls -A "$path" 2>/dev/null)" ] && [ ! -L "$path" ] || stop place
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$common" "$@" </dev/null; }
fmt=$(g rev-parse --show-object-format 2>/dev/null) || stop repository
R=$s/repo; scratch "$R" "$common/objects" || stop failed
n() { bare --git-dir="$R" "$@"; }
n bundle list-heads "$bundle" 2>/dev/null | grep -qx "$saved ${SAVED_REF}" || stop bundle
n bundle verify -q "$bundle" >/dev/null 2>&1 || stop lacks
out=$(n fetch -q "$bundle" ${SAVED_REF}:${SAVED_REF} 2>&1) || stop bundle "$out"
head=$(n rev-parse "$saved^1") && index=$(n rev-parse "$saved^2^{tree}") && tree=$(n rev-parse "$saved^{tree}") &&
  other=$(n rev-parse "$saved^3^{tree}") || stop bundle
at fetched
listed() { g worktree list --porcelain | grep -qxF "$1"; }
taken() {
  above=$1
  while :; do
    ! g show-ref -q --verify "refs/heads/$above" || return 0
    case $above in */*) above=\${above%/*} ;; *) break ;; esac
  done
  [ -n "$(g for-each-ref --count=1 "refs/heads/$1/")" ]
}
usable() { [ "$(g rev-parse -q --verify "refs/heads/$1^{commit}" 2>/dev/null)" = "$head" ] && ! listed "branch refs/heads/$1"; }
name=\${branch#refs/heads/}
if [ -n "$name" ] && ! usable "$name" && taken "$name"; then
  beside=$name-restored; nr=1
  while ! usable "$beside" && taken "$beside"; do nr=$((nr + 1)); beside=$name-restored-$nr; done
  name=$beside
fi
# Only what is missing there: the commits, and what was staged.
n rev-list --objects "$head" "$index" >/dev/null 2>&1 || stop lacks
for one in "$head" "$index"; do printf '%s\\n' "$one"; done >"$s/want"
g for-each-ref --format='^%(objectname)' | sort -u >>"$s/want"
{ n rev-list --objects --ignore-missing --stdin <"$s/want" 2>/dev/null || n rev-list --objects "$head" "$index"; } | cut -d' ' -f1 |
  git --git-dir="$common" cat-file --batch-check 2>/dev/null | sed -n 's/ missing$//p' >"$s/missing"
if [ -s "$s/missing" ]; then
  n pack-objects -q --stdout <"$s/missing" >"$s/pack" 2>/dev/null &&
    out=$(git --git-dir="$common" unpack-objects -q <"$s/pack" 2>&1) || stop failed "$out"
fi
at unpacked
unset GIT_NO_LAZY_FETCH
GIT_TERMINAL_PROMPT=0; GIT_ASKPASS=/bin/false; SSH_ASKPASS=/bin/false; export GIT_TERMINAL_PROMPT GIT_ASKPASS SSH_ASKPASS
if [ -z "$name" ]; then
  out=$(g worktree add -q --no-checkout --lock --reason "$lock" --detach -- "$new" "$head" 2>&1) || stop failed "$out"
elif g show-ref -q --verify "refs/heads/$name"; then
  out=$(g worktree add -q --no-checkout --lock --reason "$lock" -- "$new" "$name" 2>&1) || stop failed "$out"
else
  out=$(g worktree add -q --no-checkout --lock --reason "$lock" --no-track -b "$name" -- "$new" "$head" 2>&1) || stop failed "$out"
fi
dir=$(sed -n '1s/^gitdir: //p' "$new/.git"); case $dir in /*) ;; *) dir=$new/$dir ;; esac
dir=$(cd "$dir" && pwd -P) && printf '%s\\n' "$mark" >"$dir/lotsman" || stop failed
at added
cd "$new" || stop failed
f() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$dir" --work-tree="$new" "$@"; }
r() { I=$R/$1; shift; bare -c core.bare=false --git-dir="$R" --work-tree="$new" "$@"; }
# Into a file first: what fails in a pipe goes unseen, and a list that is too short loses changes.
f read-tree "$index" </dev/null 2>/dev/null || stop failed
n diff-tree -r -z --name-only --no-renames "$index" "$tree" >"$s/changed" 2>/dev/null || stop failed
f ls-files -z </dev/null >"$s/staged" 2>/dev/null || stop failed
n cat-file commit "$saved" >"$s/commit" 2>/dev/null || stop failed
sed '1,/^$/d' "$s/commit" | sed '1,2d' | nul >>"$s/changed"
sort -zu -o "$s/changed" "$s/changed" && sort -zu "$s/staged" | comm -z -23 - "$s/changed" >"$s/same" || stop failed
r w read-tree "$tree" 2>/dev/null || stop failed
r w ls-files -z >"$s/all" 2>/dev/null || stop failed
sort -zu "$s/all" | comm -z -12 "$s/changed" - >"$s/raw"
out=$(r w checkout-index -f -z --stdin <"$s/raw" 2>&1) || stop failed "$out"
r u read-tree "$other" 2>/dev/null || stop failed
out=$(r u checkout-index -a -f 2>&1) || stop failed "$out"
# Read back from the disk: it makes the same trees again, or it is not what was saved.
cp -- "$R/w" "$R/v" && r v update-index -z --add --stdin <"$s/raw" 2>/dev/null &&
  [ "$(r v write-tree 2>/dev/null)" = "$tree" ] || stop failed
r u ls-files -z >"$s/new" 2>/dev/null && r x update-index -z --add --stdin <"$s/new" 2>/dev/null || stop failed
[ ! -s "$s/new" ] || [ "$(r x write-tree 2>/dev/null)" = "$other" ] || stop failed
at written
${CHECK_OUT_AND_NAME}
printf 'on %s\\nend\\n' "$name"`;

/**
 * Deletes a folder that has left its place already, and nothing with another name: \`<root>/<six>.old/<name>\` or
 * \`….new/…\`. Follows no link, stays on its disk, and opens the read-only folders of a package manager first.
 */
export const DELETE_SCRIPT = `
IFS= read -r p
up=\${p%/*}
case $up in /*/??????.old | /*/??????.new) ;; *) exit 1 ;; esac
[ "$(cd "$up" 2>/dev/null && pwd -P)" = "$up" ] || { [ ! -e "$up" ] && [ ! -L "$up" ] && echo gone; exit; }
if [ -d "$p" ] && [ ! -L "$p" ]; then
  nice -n 19 find "$p" -xdev -type d ! -perm -u=rwx -exec chmod u+rwx {} + 2>/dev/null
  at deleting
  nice -n 19 rm -rf --one-file-system -- "$p" 2>/dev/null
fi
[ ! -e "$p" ] && [ ! -L "$p" ] && { rmdir -- "$up" 2>/dev/null; echo gone; }`;

/**
 * Lets git forget the worktree with \`mark\`, whose folder is gone. By the mark, because another folder may be at its
 * path by now. The branch goes only when Lotsman named it, nobody used it, and it still is where it began.
 */
export const FORGET_SCRIPT = `
IFS= read -r common; IFS= read -r mark; IFS= read -r branch; IFS= read -r start
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$common" "$@" </dev/null 2>/dev/null; }
[ -n "$mark" ] || exit 1
for dir in "$common"/worktrees/*/; do
  [ "$(cat "$dir/lotsman" 2>/dev/null)" = "$mark" ] && [ ! -L "\${dir%/}" ] || continue
  rm -rf -- "\${dir%/}" || exit 1
done
rmdir "$common/worktrees" 2>/dev/null
[ -z "$branch" ] || g worktree list --porcelain | grep -qxF "branch refs/heads/$branch" ||
  g update-ref -d "refs/heads/$branch" "$start"
echo forgotten`;

/** Why the folder of a chat stays, in the order a person should read it. */
export type FolderStays =
  | 'session'
  | 'program'
  | 'closed-program'
  | 'unfinished'
  | 'no-commit'
  | 'submodules'
  | 'holds-another'
  | 'size'
  | 'space'
  | 'other-disk'
  | 'other-user'
  | 'unreadable'
  | 'recent'
  | 'changed'
  | 'lost'
  | 'repository'
  | 'foreign'
  | 'aside'
  | 'rest'
  | 'busy'
  | 'gone'
  | 'failed'
  | 'unknown';

const ORDER: readonly FolderStays[] = [
  'session',
  'program',
  'closed-program',
  'unfinished',
  'no-commit',
  'submodules',
  'holds-another',
  'size',
  'space',
  'other-disk',
  'other-user',
  'unreadable',
  'recent',
  'changed',
  'lost',
  'repository',
  'foreign',
  'aside',
  'rest',
  'busy',
  'gone',
  'failed',
  'unknown',
];

/** One this version does not know, off a link, is `unknown`. */
export const folderStaysFrom = (value: unknown): FolderStays =>
  ORDER.find((why) => why === value) ?? 'unknown';

/** The ignored files in it that nobody can make again. */
export interface IgnoredFiles {
  /** For show; of very many, the first ones. */
  readonly names: readonly string[];
  readonly count: number;
  /** Stands for exactly these: a person's yes is to them and to no others. */
  readonly key: string;
}

/** What one run of `SAVE_SCRIPT` says. */
export interface FolderState {
  readonly stays: readonly FolderStays[];
  readonly ignored: IgnoredFiles | null;
  readonly head: string;
  readonly branch: string | null;
  /** What had to be saved, in bytes; `null` when it did not get that far. */
  readonly bytes: number | null;
  /** The commit that stands for the whole state; `null` when it was only looked at. */
  readonly saved: string | null;
  readonly commits: number;
  readonly files: number;
  /** The step that failed, for the log. */
  readonly failedAt: string | null;
}

export const wordsOf = (output: string): ((word: string) => string[]) => {
  const lines = output.split('\n');
  return (word) =>
    lines.filter((line) => line.startsWith(`${word} `)).map((line) => line.slice(word.length + 1));
};
export const isDone = (output: string): boolean => output.trimEnd().split('\n').at(-1) === 'end';

/** `null`: it was cut off, so nothing it said counts. */
export function folderStateFrom(output: string): FolderState | null {
  if (!isDone(output)) return null;
  const all = wordsOf(output);
  const said = new Set(all('why'));
  const stays = ORDER.filter((why) => said.has(why));
  if (said.size > stays.length) stays.push('unknown');
  const [key, count] = (all('ignored-all')[0] ?? '').split(' ');
  const number = (word: string): number => Number(all(word)[0] ?? 0) || 0;
  const hash = (word: string): string => (/^[0-9a-f]{40,64}$/.exec(all(word)[0] ?? '') ?? [''])[0];
  if (stays.length === 0 && hash('head') === '') return null;
  return {
    stays,
    ignored: key
      ? {
          names: all('ignored').map((name) => name.replaceAll('\u0001', ' ')),
          count: Number(count),
          key,
        }
      : null,
    head: hash('head'),
    branch: all('branch')[0] || null,
    bytes: all('bytes').length > 0 ? number('bytes') : null,
    saved: hash('saved') || null,
    commits: number('commits'),
    files: number('files'),
    failedAt: all('at')[0] ?? null,
  };
}

/** What is written down about a state that is in a bundle. */
export interface SavedState {
  readonly commit: string;
  /** The branch it was on, `refs/heads/…`; `null`: on none. */
  readonly branch: string | null;
  readonly at: number;
  readonly commits: number;
  readonly files: number;
}

export function isSavedState(value: unknown): value is SavedState {
  const { commit, branch, at, commits, files } = (value ?? {}) as Record<string, unknown>;
  return (
    typeof commit === 'string' &&
    /^[0-9a-f]{40,64}$/.test(commit) &&
    (branch === null || (typeof branch === 'string' && !branch.includes('\n'))) &&
    [at, commits, files].every((one) => typeof one === 'number')
  );
}

/** Why a saved folder does not come back. The bundle stays in every case. */
export type NotRestored =
  | { readonly why: 'repository' | 'lacks' | 'bundle' | 'place' | 'busy' }
  | { readonly why: 'failed'; readonly said: string };

export type RestoreAnswer =
  | NotRestored
  | { readonly branch: string | null; readonly missing: readonly string[]; readonly why?: undefined };

export function restoredFrom(output: string): RestoreAnswer {
  if (!isDone(output)) return { why: 'failed', said: '' };
  const all = wordsOf(output);
  const why = all('why')[0];
  if (why === 'repository' || why === 'lacks' || why === 'bundle' || why === 'place') return { why };
  const on = all('on')[0];
  if (why !== undefined || on === undefined) return { why: 'failed', said: all('said')[0] ?? '' };
  return { branch: on || null, missing: all('missing') };
}

/** A sentence each, for *Disk Use*. `bytes` is what would have to be saved. */
export function folderStaysText(why: FolderStays, bytes: number | null = null): string {
  switch (why) {
    case 'session':
      return _('A session works in it');
    case 'program':
      return _('A program works in it');
    case 'closed-program':
      return _('A program that cannot be looked into may work in it');
    case 'unfinished':
      return _('A merge or rebase is not finished');
    case 'no-commit':
      return _('Its branch has no commit yet');
    case 'submodules':
      return _('It has submodules, which cannot be saved');
    case 'holds-another':
      return _('Another repository or worktree is inside');
    case 'size':
      return fmt(_('{size} would have to be saved, and {most} is the most'), {
        size: diskText(bytes ?? 0),
        most: diskText(MOST_SAVED_BYTES),
      });
    case 'space':
      return _('There is not enough disk space to save it');
    case 'other-disk':
      return _('Another disk or folder is mounted in it');
    case 'other-user':
      return _('It holds folders of another user');
    case 'unreadable':
      return _('Something in it cannot be read');
    case 'recent':
      return _('Something in it changed within the last hour');
    case 'changed':
      return _('Something in it changed meanwhile');
    case 'lost':
      return _('It was removed, and not by Lotsman');
    case 'repository':
      return _('Its repository is not where it was');
    case 'foreign':
      return _('It is not the worktree Lotsman made any more');
    case 'aside':
      return _('Something else is at its place, so it waits beside it');
    case 'rest':
      return _('What is left of an earlier removal cannot be deleted');
    case 'busy':
      return _('Lotsman is at work on it already');
    case 'gone':
      return _('It is not there any more');
    case 'failed':
      return _('It could not be saved');
    case 'unknown':
      return _('Not everything could be checked');
  }
}

export function notRestoredText(problem: NotRestored): string {
  switch (problem.why) {
    case 'repository':
      return _('Its repository is not where it was. Everything that was saved is still there.');
    case 'lacks':
      return _(
        'The repository does not have the commit that the saved state builds on. Everything that was saved is still there.',
      );
    case 'bundle':
      return _('The file with the saved state is not there or is damaged.');
    case 'place':
      return _('Something else is at its place now. Everything that was saved is still there.');
    case 'busy':
      return _('Lotsman is at work on this folder already. Try again in a moment.');
    case 'failed':
      return problem.said === ''
        ? _('The folder could not be brought back. Everything that was saved is still there.')
        : fmt(
            _('The folder could not be brought back: {reason}. Everything that was saved is still there.'),
            {
              reason: problem.said.replace(/^(fatal|error): /, '').replace(/[.\s]+$/, ''),
            },
          );
  }
}

/** Thrown by the way back. The sentence is for the person. */
export class NotRestoredError extends Error {
  readonly problem: NotRestored;

  constructor(problem: NotRestored) {
    super(notRestoredText(problem));
    this.name = 'NotRestoredError';
    this.problem = problem;
  }
}

/** What there was to save, in few words: “2 commits and 5 files”. */
export function savedSummary({ commits, files }: Pick<SavedState, 'commits' | 'files'>): string {
  const some = fmt(_n('{count} commit', '{count} commits', commits), { count: String(commits) });
  const changed = fmt(_n('{count} changed file', '{count} changed files', files), { count: String(files) });
  if (commits > 0 && files > 0) return fmt(_('{commits} and {files}'), { commits: some, files: changed });
  if (commits > 0) return some;
  return files > 0 ? changed : _('no changes');
}
