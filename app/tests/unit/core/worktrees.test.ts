import { describe, expect, it } from '@gjsify/unit';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  keptBecause,
  keptTexts,
  pathPatterns,
  pathsInUse,
  QUIET_MS,
  repositoryName,
  worktreesFrom,
  worktreeStateFrom,
  type KeptReason,
  type Worktree,
  type WorktreeState,
} from '@lotsman/core';

import { runQuietly } from '../../../src/core/disk-script.ts';
import {
  lookAtWorktrees,
  measureWorktrees,
  removeWorktree,
  usedLately,
  type SessionFolder,
} from '../../../src/core/worktree-desk.ts';
import { withFolder } from './disk-space.test.ts';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const STATE: WorktreeState = {
  head: 'a'.repeat(40),
  branch: 'refs/heads/feat/example',
  merged: true,
  onDefaultBranch: false,
  unpushed: 0,
  changed: 0,
  localFiles: [],
  unfinished: false,
  submodules: false,
  usedAt: NOW - 3 * QUIET_MS,
};
const TREE: Worktree = {
  path: '/work/tree',
  branch: STATE.branch,
  locked: false,
  repository: 'example',
  common: '/work/example/.git',
  state: STATE,
  sessions: [{ id: 'ses_1', goesOn: false }],
  inUse: false,
  holdsAnother: false,
};

const SAID = [
  'top /work/tree',
  `head ${STATE.head}`,
  'branch refs/heads/feat/example',
  'unpushed 0',
  'default refs/remotes/origin/main',
  'merged yes',
  'files ok',
  '|!! node_modules/',
  'status ok',
  'time 1767000000',
  'end',
  '',
];
const said = (change: (lines: string[]) => string[] = (lines) => lines): WorktreeState | null =>
  worktreeStateFrom(change([...SAID]).join('\n'), '/work/tree');

/** Synthetic repositories. `$ROOT` is the test's own folder; nothing outside it is touched. */
const SETUP = `
set -e
cd "$ROOT"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null HOME="$ROOT"
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.org
commit() { git -C "$1" add -A; git -C "$1" commit -qm "$2"; }
quiet() { for one in "$@"; do touch -d '3 days ago' "$one" "$(git -C "$one" rev-parse --absolute-git-dir)"/{HEAD,index} "$(git -C "$one" rev-parse --absolute-git-dir)/logs/HEAD"; done; }
`;

/** Run `script` in `root`, with git as if nobody had set anything up. */
export async function sh(root: string, script: string): Promise<string> {
  const {
    code,
    stdout,
    reason = '',
  } = await runQuietly(['env', `ROOT=${root}`, 'bash', '-c', `${SETUP}\n${script}`], {
    limitMs: 60_000,
  });
  if (code !== 0) throw new Error(`the test's own git failed with ${code} ${reason}: ${stdout}`);
  return stdout;
}

/** A repository with a remote, and one worktree per name of `REPOSITORY_TREES`. */
export const REPOSITORY = `
git init -q --bare -b main origin.git
git clone -q origin.git main 2>/dev/null
printf 'node_modules/\\ndist/\\n.env\\n*.db\\n' > main/.gitignore
echo one > main/one; echo two > main/two
commit main first; git -C main push -q origin main; git -C main remote set-head origin main
tree() { git -C main worktree add -q "$ROOT/$1" -b "feat/$1" origin/main; }
merged() { echo "$1" > "$1/$1"; commit "$1" "$1"; git -C main merge -q --no-ff "feat/$1" -m "merge $1"; git -C main push -q origin main; }
`;

const folder = (root: string, name: string, more: Partial<SessionFolder> = {}): SessionFolder => ({
  id: `ses_${name}`,
  cwd: join(root, name),
  goesOn: false,
  ...more,
});

const reasons = (worktrees: readonly Worktree[]): Record<string, readonly KeptReason[]> =>
  Object.fromEntries(
    worktrees.map((one) => [one.path.split('/').at(-1)!, keptBecause(one, Date.now())] as const),
  );

export default async () => {
  await describe('worktreesFrom', async () => {
    await it('leaves out the main one and those whose folder is gone', async () => {
      const found = worktreesFrom(
        [
          'worktree /work/example\nHEAD 1\nbranch refs/heads/main',
          'worktree /work/a b\nHEAD 2\nbranch refs/heads/feat/a',
          'worktree /work/c\nHEAD 3\ndetached\nlocked a reason',
          'worktree /work/gone\nHEAD 4\nbranch refs/heads/x\nprunable gitdir file points to non-existent location',
          '',
        ].join('\n\n'),
      );
      expect(found?.main).toBe('/work/example');
      expect(found?.linked).toStrictEqual([
        { path: '/work/a b', branch: 'refs/heads/feat/a', locked: false },
        { path: '/work/c', branch: null, locked: true },
      ]);
      expect(worktreesFrom('')).toBe(null);
    });

    await it('names a submodule by its own name', async () => {
      expect(repositoryName('/work/hub/.git/modules/projects/part')).toBe('part');
      expect(repositoryName('/work/example')).toBe('example');
      expect(repositoryName('/work/example.git')).toBe('example');
    });
  });

  await describe('worktreeStateFrom', async () => {
    await it('reads all of it', async () => {
      expect(said()).toStrictEqual({ ...STATE, usedAt: 1767000000000 });
    });

    await it('knows nothing when any part is missing or another folder answered', async () => {
      for (const missing of [
        'end',
        'status ok',
        'files ok',
        'unpushed 0',
        `head ${STATE.head}`,
        'time 1767000000',
      ])
        expect(said((lines) => lines.filter((line) => line !== missing))).toBe(null);
      expect(said((lines) => ['top /work/elsewhere', ...lines.slice(1)])).toBe(null);
      expect(worktreeStateFrom('', '/work/tree')).toBe(null);
    });

    await it('tells what a build makes again from what it does not', async () => {
      const state = said((lines) => [
        '|!! packages/one/dist/',
        '|!! .env',
        '|!! notes/',
        '|!! build',
        '|!! "we\\"ird.db"',
        'hidden one',
        ...lines,
      ]);
      expect(state?.localFiles).toStrictEqual(['.env', 'notes/', 'build', 'we\\"ird.db', 'one']);
      expect(state?.changed).toBe(0);
      expect(said((lines) => ['|?? new', '| M one', ...lines])?.changed).toBe(2);
    });

    await it('claims no unsaved work where history is cut off or a tag names the commit', async () => {
      const open = (word: string) =>
        said((lines) => [
          ...(word ? [word] : []),
          ...lines.map((l) => (l === 'merged yes' ? 'merged no' : l === 'unpushed 0' ? 'unpushed 4' : l)),
        ]);
      expect(open('')).toStrictEqual({ ...STATE, usedAt: 1767000000000, merged: false, unpushed: 4 });
      for (const word of ['shallow', 'tagged']) {
        expect(keptBecause({ ...TREE, state: open(word) }, NOW)).toStrictEqual(['unknown']);
        // Found in the default branch is a proof either way.
        expect(said((lines) => [word, ...lines])?.merged).toBe(true);
      }
    });

    await it('merged into any remote counts, and none known is not known', async () => {
      expect(said((lines) => ['merged no', ...lines])?.merged).toBe(true);
      const none = said((lines) => lines.filter((line) => !/^(merged|default)/.test(line)));
      expect(none?.merged).toBe(null);
      expect(said((lines) => lines.map((l) => (l === 'merged yes' ? 'merged no' : l)))?.merged).toBe(false);
    });
  });

  await describe('keptBecause', async () => {
    await it('has a reason for everything but a worktree that is provably done', async () => {
      expect(keptBecause(TREE, NOW)).toStrictEqual([]);
      const cases: readonly [KeptReason, Partial<Worktree>][] = [
        ['session', { sessions: [{ id: 'ses_1', goesOn: true }] }],
        ['program', { inUse: true }],
        ['unknown', { inUse: null }],
        ['locked', { locked: true }],
        ['holds-another', { holdsAnother: true }],
        ['unknown', { state: null }],
        ['changed', { state: { ...STATE, changed: 1 } }],
        ['unfinished', { state: { ...STATE, unfinished: true } }],
        ['unmerged', { state: { ...STATE, merged: false } }],
        ['unknown', { state: { ...STATE, merged: null } }],
        ['unpushed', { state: { ...STATE, unpushed: 2 } }],
        ['local-files', { state: { ...STATE, localFiles: ['.env'] } }],
        ['default-branch', { state: { ...STATE, onDefaultBranch: true } }],
        ['no-branch', { state: { ...STATE, branch: null } }],
        ['submodules', { state: { ...STATE, submodules: true } }],
        ['recent', { state: { ...STATE, usedAt: NOW - QUIET_MS + 1 } }],
      ];
      for (const [reason, change] of cases) {
        const tree = { ...TREE, ...change };
        expect(keptBecause(tree, NOW)).toStrictEqual([reason]);
        expect(keptTexts([reason], tree)[0]!.length > 5).toBe(true);
      }
      // No remote at all: there is nowhere to push to.
      expect(keptBecause({ ...TREE, state: { ...STATE, unpushed: null } }, NOW)).toStrictEqual([]);
    });

    await it('counts a session as going on for a day, and when its time cannot be read', async () => {
      expect(usedLately('2026-01-10T11:00:00Z', NOW)).toBe(true);
      expect(usedLately('2026-01-08T11:00:00Z', NOW)).toBe(false);
      expect(usedLately('no time', NOW)).toBe(true);
    });
  });

  await describe('pathsInUse', async () => {
    await it('finds who works in a folder or was started from it, and not its neighbour', async () => {
      const cwd = (pid: number, path: string) =>
        `lrwxrwxrwx 1 u u 0 Jan  1 09:00 /proc/${pid}/cwd -> ${path}`;
      const output = [cwd(1, '/'), cwd(2, '/work/a/src'), cwd(3, '/work/abc')].join('\n');
      const found = pathsInUse(`${output}\n\n--\n/proc/4/cmdline:/work/b/\0\n--\n`, [
        '/work/a',
        '/work/ab',
        '/work/b',
      ]);
      expect([...found!].sort()).toStrictEqual(['/work/a', '/work/b']);
      expect(pathsInUse('\n--\n\n--\n', ['/work/a'])).toBe(null);
      // Ended by its time limit before it had read the command lines.
      expect(pathsInUse(`${output}\n\n--\n`, ['/work/a'])).toBe(null);
      expect(pathsInUse('', ['/work/a'])).toBe(null);
      expect(pathPatterns(['/a.b/(c)'])).toBe('/a\\.b/\\(c\\)(/|$)');
    });
  });

  if (process.platform !== 'linux') return;

  await describe('worktrees of real repositories', async () => {
    await it('finds the state of each, and removes only what is done', async () => {
      await withFolder(async (root) => {
        await sh(
          root,
          `${REPOSITORY}
          for name in done busy dirty fresh open settings hidden session locked; do tree "$name"; done
          for name in done busy dirty settings hidden session locked; do merged "$name"; done
          echo open > open/open; commit open open
          mkdir -p done/node_modules/x done/dist; echo x > done/node_modules/x/y
          echo KEY=example > settings/.env
          echo new > dirty/new
          git -C hidden update-index --assume-unchanged one; echo precious > hidden/one
          git -C main worktree lock "$ROOT/locked"
          quiet done busy dirty open settings hidden session locked`,
        );
        const sessions = [
          folder(root, 'done'),
          folder(root, 'session', { goesOn: true }),
          folder(root, 'no-longer-there'),
        ];
        const steps: number[] = [];
        const look = await lookAtWorktrees({ sessions, onProgress: (done) => steps.push(done) });
        expect(look.more).toBe(false);
        expect(steps.length).toBe(9);
        expect(reasons(look.worktrees)).toStrictEqual({
          done: [],
          busy: [],
          dirty: ['changed'],
          fresh: ['recent'],
          open: ['unmerged', 'unpushed'],
          settings: ['local-files'],
          hidden: ['local-files'],
          session: ['session'],
          locked: ['locked'],
        });
        const by = (name: string) => look.worktrees.find(({ path }) => path === join(root, name))!;
        expect(by('done').repository).toBe('main');
        expect(by('done').sessions).toStrictEqual([{ id: 'ses_done', goesOn: false }]);

        const sizes = new Map<string, number | null>();
        await measureWorktrees([by('done').path, join(root, 'none')], (path, size) => sizes.set(path, size));
        expect(sizes.get(by('done').path)! > 0).toBe(true);
        expect(sizes.get(join(root, 'none'))).toBe(null);

        // Everything changes after it was shown: a program starts in one, a file appears in another.
        const stays = async (name: string, because: readonly KeptReason[]) => {
          expect(await removeWorktree(by(name), () => sessions)).toStrictEqual({ removed: false, because });
          expect(existsSync(join(root, name, 'one'))).toBe(true);
        };
        const stop = new AbortController();
        const program = runQuietly(['sh', '-c', `cd '${join(root, 'busy')}' && sleep 30`], {
          limitMs: 30_000,
          signal: stop.signal,
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        await stays('busy', ['program']);
        stop.abort();
        await program;
        for (const [name, why] of [
          ['dirty', 'changed'],
          ['open', 'unmerged'],
          ['settings', 'local-files'],
          ['hidden', 'local-files'],
          ['session', 'session'],
          ['locked', 'locked'],
        ] as const)
          await stays(name, name === 'open' ? [why, 'unpushed'] : [why]);
        expect(readFileSync(join(root, 'hidden', 'one'), 'utf8')).toBe('precious\n');

        // A session that began after the page was drawn keeps it.
        const later = [...sessions, folder(root, 'done', { id: 'ses_new', goesOn: true })];
        expect(await removeWorktree(by('done'), () => later)).toStrictEqual({
          removed: false,
          because: ['session'],
        });
        expect(await removeWorktree(by('done'), () => sessions)).toStrictEqual({ removed: true });
        expect(existsSync(join(root, 'done'))).toBe(false);
        expect(await sh(root, 'git -C main branch --list feat/done')).toContain('feat/done');
        // Gone already: nothing happens, and nothing is claimed.
        expect(await removeWorktree(by('done'), () => sessions)).toStrictEqual({
          removed: false,
          because: [],
        });
      });
    });

    await it('knows submodules, a tree inside another, the main branch and a redirected one', async () => {
      await withFolder(async (root) => {
        await sh(
          root,
          `${REPOSITORY}
          git init -q -b main hub; echo hub > hub/hub; commit hub hub
          git -C hub -c protocol.file.allow=always submodule --quiet add "$ROOT/origin.git" parts/part 2>/dev/null
          commit hub part
          git -C hub/parts/part worktree add -q "$ROOT/part-tree" -b feat/part
          git -C hub worktree add -q "$ROOT/hub-empty" -b feat/empty
          git -C hub worktree add -q "$ROOT/hub-full" -b feat/full
          git -C hub-full -c protocol.file.allow=always submodule --quiet update --init 2>/dev/null
          tree outer
          printf '.trees/\\n' >> main/.git/info/exclude
          git -C main worktree add -q "$ROOT/outer/.trees/inner" -b feat/inner
          git -C main worktree add -q --detach "$ROOT/nowhere"
          git -C main switch -q -c other; git -C main worktree add -q "$ROOT/trunk" main
          git -C main config extensions.worktreeConfig true
          tree redirected; git -C redirected config --worktree core.worktree "$ROOT/main"
          quiet part-tree hub-empty hub-full outer outer/.trees/inner nowhere trunk
          touch -d '3 days ago' redirected main/.git/worktrees/redirected/{HEAD,index,logs/HEAD}`,
        );
        symlinkSync(join(root, 'part-tree'), join(root, 'link'));
        const sessions = [
          folder(root, 'hub'),
          folder(root, 'hub/parts/part'),
          folder(root, 'main'),
          folder(root, 'link', { goesOn: true }),
        ];
        const { worktrees } = await lookAtWorktrees({ sessions });
        expect(reasons(worktrees)).toStrictEqual({
          'part-tree': ['session'],
          'hub-empty': [],
          'hub-full': ['submodules'],
          outer: ['local-files', 'holds-another'],
          inner: [],
          nowhere: ['no-branch'],
          trunk: ['default-branch'],
          redirected: ['unknown'],
        });
        const by = (name: string) => worktrees.find(({ path }) => path.endsWith(`/${name}`))!;
        expect(by('part-tree').repository).toBe('part');
        // Through the submodule's own git folder, which names another folder as its `core.worktree`.
        const quietOnes = sessions.map((one) => ({ ...one, goesOn: false }));
        expect(await removeWorktree(by('part-tree'), () => quietOnes)).toStrictEqual({ removed: true });
        expect(existsSync(join(root, 'part-tree'))).toBe(false);
        expect(existsSync(join(root, 'hub/parts/part/one'))).toBe(true);
        expect(await removeWorktree(by('hub-empty'), () => quietOnes)).toStrictEqual({ removed: true });
      });
    });

    await it('does not call a shallow clone or one from a tag unsaved work', async () => {
      await withFolder(async (root) => {
        await sh(
          root,
          `${REPOSITORY}
          git -C main switch -q -c release; echo r > main/r; commit main r; git -C main tag v1
          git -C main push -q origin v1
          echo more > main/more; git -C main switch -q main; commit main more; git -C main push -q origin main
          git clone -q "$ROOT/origin.git" tagged 2>/dev/null
          git -C tagged worktree add -q "$ROOT/from-tag" -b from-tag v1
          git clone -q --depth 1 --no-single-branch "file://$ROOT/origin.git" shallow 2>/dev/null
          git -C shallow worktree add -q "$ROOT/cut-off" -b cut-off
          echo x > cut-off/x; commit cut-off x
          quiet from-tag cut-off`,
        );
        const sessions = [folder(root, 'tagged'), folder(root, 'shallow')];
        expect(reasons((await lookAtWorktrees({ sessions })).worktrees)).toStrictEqual({
          'from-tag': ['unknown'],
          'cut-off': ['unknown'],
        });
      });
    });

    await it('stops when the page is closed', async () => {
      await withFolder(async (root) => {
        mkdirSync(join(root, 'big'));
        writeFileSync(join(root, 'big', 'file'), 'x');
        const stop = new AbortController();
        stop.abort();
        const sizes: string[] = [];
        await measureWorktrees([join(root, 'big')], (path) => sizes.push(path), stop.signal);
        expect(sizes).toStrictEqual([]);
        const slow = new AbortController();
        const begun = Date.now();
        const running = runQuietly(['sh', '-c', 'sleep 20; echo done'], {
          limitMs: 30_000,
          signal: slow.signal,
        });
        setTimeout(() => slow.abort(), 200);
        expect((await running).code).not.toBe(0);
        expect(Date.now() - begun < 5000).toBe(true);
      });
    });
  });
};
