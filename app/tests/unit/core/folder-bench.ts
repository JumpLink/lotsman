/** A repository of the test's own with a worktree Lotsman made, for the two tests of `FolderKeeper`. */

import { expect, it } from '@gjsify/unit';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { NotRestoredError, type FolderStays } from '@lotsman/core';

import {
  FolderKeeper,
  programsIn,
  type FolderKeeperOptions,
  type FolderUser,
  type RemovedFolder,
} from '../../../src/core/folder-keeper.ts';
import { OwnFolders } from '../../../src/core/own-folders.ts';
import { withFolder } from './disk-space.test.ts';
import { REPOSITORY, sh } from './worktrees.test.ts';

/** Most of it is git at work, on a computer that may be busy with something else. */
export const SLOW = 120_000;
export const never = new AbortController().signal;

/** Everything about a folder a person or git could tell apart: names, bytes, links, the executable bit, the index. */
export const STATE = `
state() { (
  cd "$1"
  find . -mindepth 1 -path ./.git -prune -o \\( -type f -o -type l \\) -print0 | sort -z | while IFS= read -r -d '' f; do
    printf '%q ' "$f"
    if [ -L "$f" ]; then echo "link $(readlink "$f")"; else [ ! -x "$f" ] || printf 'x '; sha256sum < "$f"; fi
  done
  echo "HEAD $(git rev-parse HEAD) $(git symbolic-ref -q HEAD)"
  git ls-files -s
  # Without the marks that hide a file: they do not come back.
  cp "$(git rev-parse --git-path index)" "$ROOT/look"; export GIT_INDEX_FILE="$ROOT/look"
  git ls-files -z | git update-index -z --no-assume-unchanged --stdin; git ls-files -z | git update-index -z --no-skip-worktree --stdin
  git -c core.fsmonitor=false -c filter.trap.clean= -c filter.trap.required=false status --porcelain=v1 --untracked-files=all
) }`;

export interface Bench {
  readonly root: string;
  readonly folders: OwnFolders;
  readonly cwd: string;
  readonly id: string;
  /** Bash, with \$W the worktree and \$ROOT the test's folder. */
  readonly run: (script: string) => Promise<string>;
  readonly state: () => Promise<string>;
  readonly keeper: (options?: Partial<FolderKeeperOptions>) => FolderKeeper;
  /** What the note says about it now. */
  readonly phase: () => string | undefined;
}

type Case = readonly [name: string, run: () => void | Promise<void>];

/** How many of them at once: what one waits for is git. */
const AT_ONCE = 4;

/**
 * Cases with a repository each, run side by side, because one after the other they would take a minute. Not for one
 * that looks at the programs of the whole computer: it would see those of the others.
 */
export function sideBySide(): { add: (...one: Case) => void; run: () => Promise<void> } {
  const cases: Case[] = [];
  return {
    add: (...one) => void cases.push(one),
    run: async () => {
      const free = Array.from({ length: AT_ONCE }, () => Promise.resolve());
      const results = cases.map(([, run], n) => {
        const result = free[n % AT_ONCE]!.then(run);
        free[n % AT_ONCE] = result.catch(() => undefined);
        return result;
      });
      for (const [n, [name]] of cases.entries()) await it(name, async () => results[n]!, SLOW);
    },
  };
}

const NO_PROGRAM = { has: () => false, blind: [] };

export const keeperOf = (folders: OwnFolders, options: Partial<FolderKeeperOptions> = {}): FolderKeeper =>
  new FolderKeeper({ folders, log: () => undefined, use: async () => NO_PROGRAM, ...options });

/** The name of this run's program that nobody can look into; the system keeps 15 characters of one. */
export const SHUT = `shut-${process.pid}`;

/**
 * The look at every program on the computer, as it is. Only one that cannot be looked into and is not this run's is
 * left out: the other runtime's run has one too, at the same time.
 */
export const LOOKING: Partial<FolderKeeperOptions> = {
  use: async (places) => {
    const use = await programsIn(places);
    return use && { ...use, blind: use.blind.filter((name) => name === SHUT) };
  },
};

export async function bench(
  setup: string,
  run: (bench: Bench) => Promise<void>,
  branch = 'feat/a',
): Promise<void> {
  await withFolder(async (root) => {
    await sh(root, `${REPOSITORY}\n${setup}`);
    const folders = new OwnFolders({ root: join(root, 'data', 'worktrees'), log: () => undefined });
    const made = await folders.make(join(root, 'main'), { branch }, never);
    made.keepFor('ses_1');
    const id = folders.ids()[0]!;
    const bash = (script: string): Promise<string> =>
      sh(root, `W="${made.cwd}"; ${STATE}\nset -e; cd "$W" 2>/dev/null || cd "$ROOT"\n${script}`);
    const one: Bench = {
      root,
      folders,
      cwd: made.cwd,
      id,
      run: bash,
      state: () => bash('state "$W"'),
      keeper: (options) => keeperOf(folders, options),
      phase: () => folders.note(id)?.state,
    };
    try {
      await run(one);
    } finally {
      // GJS's own way to delete a folder stops at a name that is no UTF-8.
      await sh(root, 'chmod -R u+rwX .; find . -mindepth 1 -delete');
    }
  });
}

export const nobody = { agreed: null, users: (): readonly FolderUser[] => [] };
export const staysOf = (answer: RemovedFolder): readonly FolderStays[] | 'removed' =>
  answer.removed ? 'removed' : answer.stays;

export async function problemOf(restored: Promise<unknown>): Promise<string> {
  try {
    await restored;
    return 'restored';
  } catch (error) {
    return error instanceof NotRestoredError ? error.problem.why : `another error: ${String(error)}`;
  }
}

/** Nothing reachable by nothing survives this. */
export const COLLECT = `git -C "$ROOT/main" reflog expire --expire=now --all; git -C "$ROOT/main" gc -q --prune=now`;

/** Everything at once, in a repository whose settings name a program at every place there is. */
export const HARD = `
cd main; printf 'a\\nb\\n' > both; for n in gone unindexed plain hidden skipped tofolder filtered.bin ident; do echo $n > $n; done
printf 'one\\r\\ntwo\\r\\n' > crlf.txt; mkdir dir tofile; echo d > dir/f; echo t > tofile/t; echo s > script; ln -s plain link
printf '*.txt text\\nident ident\\n*.bin filter=trap\\n' > .gitattributes; git add -A; git commit -qm more; git push -q
git remote set-head origin main; cd ..`;
export const TRAPS = `
printf '#!/bin/sh\\necho "$0 $*" >> "%s"\\nexit 1\\n' "$ROOT/ran" > "$ROOT/trap"; chmod +x "$ROOT/trap"; mkdir "$ROOT/hooks"
for h in pre-commit post-commit post-checkout reference-transaction post-index-change post-rewrite post-merge pre-auto-gc; do cp "$ROOT/trap" "$ROOT/hooks/$h"; done
cfg() { git -C "$ROOT/main" config "$@"; }
cfg core.hooksPath "$ROOT/hooks"; cfg core.fsmonitor "$ROOT/trap"; cfg commit.gpgSign true; cfg gpg.program "$ROOT/trap"
cfg log.showSignature true; cfg diff.external "$ROOT/trap"; cfg core.pager "$ROOT/trap"; cfg core.editor "$ROOT/trap"
cfg filter.trap.clean "$ROOT/trap"; cfg filter.trap.smudge "$ROOT/trap"; cfg filter.trap.required true`;
export const MESS = `
echo c > committed; git add -A; git commit -qm local
echo staged >> both; git add both; echo later >> both
echo new > newstaged; git add newstaged; rm gone; git rm -q --cached unindexed
chmod +x script; ln -sf both link; rm tofolder; mkdir tofolder; echo in > tofolder/in; rm -r tofile; echo now > tofile
echo changed >> hidden; git update-index --assume-unchanged hidden; echo ch >> skipped; git update-index --skip-worktree skipped
printf 'three\\r\\n' >> crlf.txt; echo more >> ident; echo raw >> filtered.bin
echo u > untracked; mkdir u2; echo x > "u2/with space"; printf z > $'u2/new\\nline'; printf q > $'u2/\\xff\\xfe'; echo dash > ./-dash; : > empty
printf 'bin\\0ary' > 'back\\slash'; echo tilde > 'git~1'; ln -s /nowhere/at/all dangling; ln -s u2 tolink; echo x > 'tab	name'`;

export const removedAndBack = async (
  { cwd, state, run, keeper, phase }: Bench,
  mess: string,
  meanwhile = COLLECT,
  agreed: string | null = null,
): Promise<{ before: string; after: string }> => {
  await run(mess);
  const before = await state();
  const answer = await keeper().remove(basename(resolve(cwd, '..')), { ...nobody, agreed });
  expect(staysOf(answer)).toBe('removed');
  expect([existsSync(cwd), phase()]).toStrictEqual([false, 'saved']);
  await run(meanwhile);
  await keeper().restore(cwd);
  expect(phase()).toBe('made');
  return { before, after: await state() };
};
