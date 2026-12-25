/**
 * What programs left in `/tmp` and `/var/tmp`, and which of it a person may remove (ADR 0057 point 17). Pure: the
 * caller runs the scripts and hands their output over.
 *
 * **Nobody wrote down whose these are**, other than with a session's own folder. So it is only offered, and
 * every reason to keep something is named. What cannot be told keeps it.
 */

import { QUIET_MS } from './worktrees.ts';

/** Why something stays, in the order a person should read it. */
export type OldKept =
  /** Another user's, or something of theirs is in it. */
  | 'other-user'
  /** By its name it belongs to a program that expects to find it again. */
  | 'living'
  | 'program'
  | 'session'
  /** A socket, a pipe or a lock: made for a program that runs. */
  | 'socket'
  | 'git'
  | 'other-disk'
  | 'recent'
  | 'unknown';

/** What lies in one of the folders for temporary files, directly in it. */
export interface OldFile {
  readonly root: string;
  readonly name: string;
  readonly kind: 'folder' | 'file' | 'other';
  readonly bytes: number;
  /** How many files are in a folder. */
  readonly files: number;
  /** When anything in it last changed, in milliseconds. */
  readonly changedAt: number;
  /** Files as people write them by hand: how many, and the first few by name. */
  readonly byHand: number;
  readonly handNames: readonly string[];
  readonly because: readonly OldKept[];
}

/** A folder for temporary files. */
export interface OldRoot {
  readonly path: string;
  readonly inMemory: boolean;
}

/**
 * The folders without symbolic links, and the names in each. A name with a line break in it is printed with a
 * `\\001`, and is then only counted.
 */
export const OLD_LIST_SCRIPT = `
while IFS= read -r folder; do
  real=$(cd "$folder" 2>/dev/null && pwd -P) || continue
  printf 'root %s\\n' "$real"
  echo "type $(stat -f -c %T "$real" </dev/null)"
  nice -n 19 find "$real" -mindepth 1 -maxdepth 1 -print0 </dev/null 2>/dev/null | tr '\\n\\0' '\\001\\n' | sed 's/^/entry /'
done
echo done`;

export interface OldNames extends OldRoot {
  readonly names: readonly string[];
}

/** `null` when it was cut off. */
export function oldNamesFrom(output: string): readonly OldNames[] | null {
  const roots: { path: string; inMemory: boolean; names: string[] }[] = [];
  let isDone = false;
  for (const line of output.split('\n')) {
    const at = roots.at(-1);
    if (line === 'done') isDone = true;
    else if (line.startsWith('root ')) roots.push({ path: line.slice(5), inMemory: false, names: [] });
    else if (at && line === 'type tmpfs') at.inMemory = true;
    else if (at && line.startsWith(`entry ${at.path}/`)) at.names.push(line.slice(at.path.length + 7));
  }
  if (!isDone) return null;
  // `/` or a link to another of them would list things twice, or things that are no temporary files.
  return roots.filter(({ path }, at) => path !== '/' && roots.findIndex((one) => one.path === path) === at);
}

/** Whether a name survives being a line of text. One that does not is kept, not looked at. */
export const isPlainName = (name: string): boolean =>
  name !== '' && name !== '.' && name !== '..' && !/[\n\t\u0001/\uFFFD]/.test(name);

/** Files as people write them: scripts, notes, patches, drawings, documents. */
const BY_HAND =
  '[.](sh|bash|zsh|py|rb|pl|lua|js|mjs|cjs|ts|mts|tsx|jsx|vala|c|h|cc|cpp|rs|go|java|sql|css|scss|html|ui|blp|' +
  'md|txt|rst|org|tex|patch|diff|svg|xcf|kra|ora|blend|aseprite|drawio|odt|ods|odp|odg|docx|xlsx|pptx|pdf|csv|eml|' +
  'env|bak|orig)$';
/** In these every file was made by a build or a package manager. */
const BY_TOOLS =
  '(^|/)(node_modules|dist|build|target|coverage|__pycache__|site-packages|vendor|[.]venv|venv|[.]cache|[.]git)/';

/**
 * Looks at the names on its input, a few hundred at a time, and prints one line for each. The first two lines are
 * the folder they are in and nothing else. Another user's folder is not gone into.
 */
export const OLD_LOOK_SCRIPT = `
IFS= read -r R
D=$(stat -c %d "$R") || exit 1
M=$(id -u)
export R D M
{ while IFS= read -r name; do printf '%s/%s\\0' "$R" "$name"; done |
    nice -n 19 xargs -0 -r -n 200 sh -c 'find "$@" -xdev \\
      -printf "%C@\\\\t%U\\\\t%D\\\\t%k\\\\t%y\\\\t%s\\\\t%p\\\\n" , \\
      -type d \\( ! -readable -o ! -executable \\) -printf "!\\\\t%p\\\\n" , \\
      ! -user "$M" -prune' sh 2>/dev/null
  case $? in 0 | 123) echo end ;; esac
} | nice -n 19 awk '
  function entry(path,   rel, cut) {
    if (index(path, root) != 1) return ""
    rel = substr(path, length(root) + 1)
    cut = index(rel, "/")
    return cut ? substr(rel, 1, cut - 1) : rel
  }
  BEGIN { FS = "\\t"; root = ENVIRON["R"] "/"; me = ENVIRON["M"]; dev = ENVIRON["D"] }
  $0 == "end" { ended = 1; next }
  $1 == "!" { e = entry($2); if (e != "") flags[e] = flags[e] "x"; next }
  NF < 7 || (e = entry($7)) == "" { if (cur != "") flags[cur] = flags[cur] "x"; next }
  {
    cur = e
    if (NF > 7) flags[e] = flags[e] "x"
    rel = substr($7, length(root) + 1)
    base = rel; sub(/^.*[/]/, "", base)
    if (rel == e) type[e] = $5
    if ($1 > last[e]) last[e] = $1
    size[e] += $4
    if ($5 == "f") files[e]++
    if ($2 != me && flags[e] !~ /u/) flags[e] = flags[e] "u"
    if ($3 != dev && flags[e] !~ /m/) flags[e] = flags[e] "m"
    if ($5 !~ /^[fdl]$/ && flags[e] !~ /s/) flags[e] = flags[e] "s"
    if (base == ".git") git[e] = 1
    if (base == "HEAD" || base == "objects" || base == "refs") {
      dir = substr(rel, 1, length(rel) - length(base))
      if (++bare[dir] == 3) git[e] = 1
    }
    if ($5 == "f" && $6 > 0 && tolower(base) ~ /${BY_HAND.replaceAll('/', '[/]')}/ && rel !~ /${BY_TOOLS.replaceAll('/', '[/]')}/) {
      if (++hand[e] <= 5) names[e] = names[e] "/" base
    }
  }
  END {
    for (e in type)
      printf "%.0f\\t%.0f\\t%d\\t%s\\t%s%s\\t%d\\t%s\\t%s\\n", last[e] * 1000, size[e] * 1024, files[e], type[e], \\
        flags[e], (e in git) ? "g" : "", hand[e], names[e], e
    if (ended) print "done"
  }'`;

/** What a look found of one name. */
export interface OldLook {
  readonly name: string;
  readonly kind: OldFile['kind'];
  readonly bytes: number;
  readonly files: number;
  readonly changedAt: number;
  readonly byHand: number;
  readonly handNames: readonly string[];
  readonly otherUser: boolean;
  readonly otherDisk: boolean;
  readonly socket: boolean;
  readonly git: boolean;
  /** Not all of it could be read. */
  readonly unclear: boolean;
}

/** `null` when it was cut off. A name without an answer is gone. */
export function oldLooksFrom(output: string): readonly OldLook[] | null {
  const lines = output.split('\n');
  if (!lines.includes('done')) return null;
  return lines.flatMap((line) => {
    const [changed, bytes, files, type, flags = '', byHand, names = '', name] = line.split('\t');
    if (name === undefined) return [];
    return [
      {
        name,
        kind: type === 'd' ? 'folder' : type === 'f' ? 'file' : 'other',
        bytes: Number(bytes),
        files: Number(files),
        changedAt: Number(changed),
        byHand: Number(byHand),
        handNames: names.split('/').filter((one) => one !== ''),
        otherUser: flags.includes('u'),
        otherDisk: flags.includes('m'),
        socket: flags.includes('s'),
        git: flags.includes('g'),
        unclear: flags.includes('x') || !(Number(changed) > 0),
      } as const,
    ];
  });
}

/**
 * Programs of every desktop that hide what they have open, because they hold keys or rights. What they keep in a
 * folder for temporary files has a name of `LIVING`. Goldwarden (a password store) is a Flatpak without a right to any
 * folder: its `/tmp` is its own.
 */
const KNOWN_BLIND: ReadonlySet<string> = new Set([
  'systemd',
  '(sd-pam)',
  'ssh-agent',
  'gpg-agent',
  'gnome-keyring-d',
  'goldwarden',
  'fusermount',
  'fusermount3',
  'kwin_wayland',
]);

/**
 * What the programs that run have to do with the folders on its input: their environment, command line, mapped and
 * open files, working directory, sockets, and mounts, which also names what a container was given. Of other users'
 * programs only the command line and the mounts can be read. `blind`: a program of the person's own that lets
 * nobody read it, also not a second later: one that is just ending cannot be read for a moment either.
 */
export const OLD_USE_SCRIPT = `
P=
while IFS= read -r folder; do
  P="$P\${P:+|}$(printf '%s' "$folder" | sed 's/[][\\\\^$.*+?(){}|]/\\\\&/g')"
  F="$F$folder
"
done
export F
M=$(id -u)
any="($P)/[^/]{1,255}"
echo "seen $(ls -l /proc/[0-9]*/cwd 2>/dev/null | grep -c ' -> ')"
{ grep -shazoE -e "$any" /proc/[0-9]*/environ /proc/[0-9]*/cmdline | tr '\\n\\0' '\\001\\n'
  { cat /proc/[0-9]*/maps /proc/net/unix
    ls -l /proc/[0-9]*/cwd /proc/[0-9]*/root /proc/[0-9]*/exe /proc/[0-9]*/fd; } 2>/dev/null | grep -aoE -e "$any"
  cat /proc/[0-9]*/mountinfo 2>/dev/null | sort -u | grep -aoE -e "$any"
} | sort -u | sed 's/^/used /'
# A bind mount names its source below the file system it is on, not below the folder everybody knows.
{ sed 's/^/self /' /proc/self/mountinfo; cat /proc/[0-9]*/mountinfo 2>/dev/null | sort -u | sed 's/^/any /'; } | awk '
  function under(path, folder) { return folder == "/" || path == folder || index(path, folder "/") == 1 }
  BEGIN { n = split(ENVIRON["F"], folder, "\\n") }
  { gsub(/\\\\040/, " ", $5); gsub(/\\\\040/, " ", $6) }
  $1 == "self" {
    for (i = 1; i < n; i++) if (under(folder[i], $6) && length($6) >= length(at[i])) { at[i] = $6; dev[i] = $4; from[i] = $5 }
    next
  }
  {
    for (i = 1; i < n; i++) if ($4 == dev[i]) {
      inside = (from[i] == "/" ? "" : from[i]) (at[i] == "/" ? folder[i] : substr(folder[i], length(at[i]) + 1)) "/"
      if (index($5, inside) == 1 && length($5) > length(inside)) print "used " folder[i] "/" substr($5, length(inside) + 1)
    }
  }' | sort -u
# Whoever works in the folder itself may name things without it.
ls -l /proc/[0-9]*/cwd 2>/dev/null | sed -n 's/^.* \\/proc\\/\\([0-9]*\\)\\/cwd -> \\(\\/.*\\)$/\\1 \\2/p' |
  while read -r pid cwd; do
    case "$F" in *"$cwd
"*) tr '\\n\\0' '\\001\\n' < "/proc/$pid/cmdline" 2>/dev/null | sed "s|^\\(\\./\\)*|used $cwd/|" ;; esac
  done
closed() {
  name=; state=; user=
  while read -r key value rest; do
    case $key in Name:) name="$value\${rest:+ $rest}" ;; State:) state=$value ;; Uid:) user=$value; break ;; esac
  done 2>/dev/null < "$1/status"
  [ "$user" = "$M" ] && [ "$state" != Z ] && [ "$state" != X ] || return 1
  ! { true < "$1/environ"; } 2>/dev/null && [ -d "$1" ]
}
odd=
for p in /proc/[0-9]*; do
  closed "$p" || continue
  case $name in ${[...KNOWN_BLIND].map((name) => `'${name}'`).join(' | ')}) printf 'blind %s\\n' "$name" ;; *) odd="$odd $p" ;; esac
done
for again in 1 2 3 4 5; do
  [ -n "$odd" ] || break
  sleep 0.2
  still=
  for p in $odd; do ! closed "$p" || still="$still $p"; done
  odd=$still
done
for p in $odd; do ! closed "$p" || printf 'blind %s\\n' "$name"; done
echo done`;

export interface OldUse {
  /** Whether a program has something to do with it. */
  readonly has: (root: string, name: string) => boolean;
  /** Programs of the person's own that could not be looked into. With one of these nothing can be told. */
  readonly blind: readonly string[];
}

/** `null` when it was cut off, or saw no program at all, which cannot be true. */
export function oldUseFrom(output: string): OldUse | null {
  const lines = output.split('\n');
  if (!lines.includes('done') || !(Number(/^seen (\d+)$/m.exec(output)?.[1] ?? 0) > 0)) return null;
  const used = new Set<string>();
  for (const line of lines) {
    if (!line.startsWith('used ')) continue;
    const path = line.slice(5);
    used.add(path);
    // Where a name ends in a longer text cannot be told, so every place where one could end counts.
    for (const { index } of path.matchAll(/[^\w-]/g)) used.add(path.slice(0, index));
  }
  const blind = lines.filter((line) => line.startsWith('blind ')).map((line) => line.slice(6));
  return {
    has: (root, name) => used.has(`${root}/${name}`),
    blind: [...new Set(blind)].filter((name) => !KNOWN_BLIND.has(name)).sort(),
  };
}

/** Names that programs of a desktop look for again, however old they are; and locks. */
const LIVING = new RegExp(
  [
    '^\\.(X|ICE|XIM|font|Test)-?.*(unix|lock)$',
    '^(systemd-private-|snap-private-tmp|snap\\.|flatpak-|dbus-|\\.dbus|ssh-|gpg-|pulse-|\\.pulse|runtime-|xauth|\\.xauth)',
    '^(claude-|cc-socks|opencode-pty|codex-|lotsman-agent)',
    '^(tmux-|screens?$|uscreens$|S-|emacs\\d|vscode-|\\.vscode|hsperfdata_|\\.java_pid|\\.attach_pid)',
    '^(\\.mount_|\\.org\\.chromium|\\.com\\.google|containers|buildah|podman|storage-run|libpod|krb5cc_|\\.s\\.PGSQL|mysql)',
  ].join('|'),
  'i',
);
const LOCK = /(\.|-|_)(lock|lck|pid)$/i;

/** Every reason to keep what a look found. None: it is offered. */
export function oldKeptBecause(
  look: OldLook,
  about: { readonly used: boolean | null; readonly inSession: boolean },
  now: number,
): readonly OldKept[] {
  const reasons: OldKept[] = [];
  const keep = (when: boolean, reason: OldKept): void => {
    if (when) reasons.push(reason);
  };
  keep(look.otherUser, 'other-user');
  keep(LIVING.test(look.name), 'living');
  keep(about.used === true, 'program');
  keep(about.inSession, 'session');
  keep(look.socket || LOCK.test(look.name), 'socket');
  keep(look.git, 'git');
  keep(look.otherDisk, 'other-disk');
  // Also one from the future: a clock was set back, and then its age says nothing.
  keep(!(now - look.changedAt >= QUIET_MS), 'recent');
  keep(look.unclear || about.used === null, 'unknown');
  return reasons;
}

/**
 * Removes the names on its input from the folder on its first line; the second is a time, in seconds. Each is
 * looked at once more: whatever changed after that time, or holds what must stay, stays. Says which are still there.
 *
 * A hundred at a time, and one by one only where something in them is odd: a process of the lowest priority waits long
 * for its turn on a busy computer, so a few for each entry made 200 of them take half a minute there.
 */
export const OLD_REMOVE_SCRIPT = `
IFS= read -r root
IFS= read -r limit
me=$(id -u)
case "$root" in /?*) ;; *) exit 1 ;; esac
renice -n 19 -p $$ >/dev/null 2>&1
take() {
  odd=$(find "$@" -xdev \\( -newerct "@$limit" -o ! -user "$me" -o -name .git -o -type s -o -type p \\) -print -quit 2>&1 </dev/null)
  if [ -n "$odd" ]; then
    [ $# -gt 1 ] || return 0
    for one in "$@"; do take "$one"; done
    return 0
  fi
  rm -rf --one-file-system -- "$@" </dev/null 2>/dev/null
  # A package manager's read-only folders are opened first, or it could not empty them.
  for p in "$@"; do
    if [ -d "$p" ] && [ ! -L "$p" ]; then
      find "$p" -xdev -type d ! -perm -u=rwx -exec chmod u+rwx {} + </dev/null 2>/dev/null
      rm -rf --one-file-system -- "$p" </dev/null 2>/dev/null
    fi
  done
}
some() {
  [ $# -gt 0 ] || return 0
  take "$@"
  for p in "$@"; do
    [ ! -e "$p" ] && [ ! -L "$p" ] || printf 'left %s\\n' "\${p##*/}"
  done
}
set --
while IFS= read -r name; do
  case "$name" in '' | . | .. | */*) continue ;; esac
  p="$root/$name"
  [ -e "$p" ] || [ -L "$p" ] || continue
  set -- "$@" "$p"
  [ $# -lt 100 ] || { some "$@"; set --; }
done
some "$@"
echo done`;

/** The names that are still there; `null` when that was not said. */
export function oldLeftFrom(output: string): ReadonlySet<string> | null {
  const lines = output.split('\n');
  if (!lines.includes('done')) return null;
  return new Set(lines.filter((line) => line.startsWith('left ')).map((line) => line.slice(5)));
}

/** Things with the same name but for the part that a program made up. */
export interface OldFamily {
  readonly root: string;
  /** `lotsman-test-…`, or the whole name when there is only one. */
  readonly title: string;
  readonly files: readonly OldFile[];
  readonly bytes: number;
}

/** The part of a name that `mktemp` and its like make up: a number, or letters and digits mixed. */
function madeUp(name: string): { before: string; after: string } | null {
  const [, stem = name, extension = ''] = /^(.+?)(\.[A-Za-z][A-Za-z0-9]{0,7})$/.exec(name) ?? [];
  const python = /^(tmp)([a-z0-9_]{8})$/.exec(stem);
  if (python) return { before: 'tmp', after: extension };
  const [, before, part] =
    /^(.*[-_.])([A-Za-z0-9]{3,40})$/.exec(stem) ?? /^(.*[-_.])([A-Za-z0-9]{3,40})$/.exec(name) ?? [];
  if (before === undefined || part === undefined) return null;
  const isRandom = /^\d+$/.test(part) || (part.length >= 6 && (/\d/.test(part) || /[a-z][A-Z]/.test(part)));
  return isRandom ? { before, after: name.endsWith(part) ? '' : extension } : null;
}

/** By name, the largest first: thousands of folders of one test are one thing to decide. */
export function oldFamilies(files: readonly OldFile[]): readonly OldFamily[] {
  const families = new Map<string, { before: string; after: string; files: OldFile[] }>();
  // One in seven names of `mktemp` has letters only, so it is known by its neighbours.
  const known = new Set<string>();
  for (const { name } of files) {
    const cut = madeUp(name);
    if (cut) known.add(`${cut.before}\0${cut.after}`);
  }
  for (const file of files) {
    const letters = /^(.*[-_.])([A-Za-z]{6,12})(\.[A-Za-z][A-Za-z0-9]{0,7})?$/.exec(file.name);
    const near = letters ? { before: letters[1]!, after: letters[3] ?? '' } : null;
    const cut = madeUp(file.name) ?? (near && known.has(`${near.before}\0${near.after}`) ? near : null);
    const key = `${file.root}\0${file.kind}\0${cut ? `${cut.before}\0${cut.after}` : `${file.name}\0\0`}`;
    const family = families.get(key) ?? { before: cut?.before ?? '', after: cut?.after ?? '', files: [] };
    family.files.push(file);
    families.set(key, family);
  }
  return [...families.values()]
    .map(({ before, after, files: members }) => ({
      root: members[0]!.root,
      title: members.length === 1 ? members[0]!.name : `${before}…${after}`,
      files: members.sort((a, b) => b.bytes - a.bytes),
      bytes: members.reduce((sum, { bytes }) => sum + bytes, 0),
    }))
    .sort((a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title));
}
