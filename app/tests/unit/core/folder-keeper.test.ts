/** Saving a chat's worktree, removing it and bringing it back (ADR 0060), with git on repositories of the test's own. */

import { describe, expect, it } from '@gjsify/unit';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  folderStateFrom,
  folderStaysText,
  notRestoredText,
  ownFolderNoteFrom,
  restoredFrom,
  savedSummary,
} from '@lotsman/core';

import { OwnFolders } from '../../../src/core/own-folders.ts';
import { withFolder } from './disk-space.test.ts';
import { REPOSITORY, sh } from './worktrees.test.ts';

import {
  SLOW,
  sideBySide,
  bench,
  keeperOf,
  COLLECT,
  HARD,
  MESS,
  never,
  nobody,
  problemOf,
  removedAndBack,
  STATE,
  staysOf,
  TRAPS,
  type Bench,
} from './folder-bench.ts';

export default async () => {
  await describe(
    'folder keeper: the rules',
    async () => {
      const beside = sideBySide();
      beside.add('takes nothing from an answer that was cut off', async () => {
        const head = `head ${'a'.repeat(40)}`;
        expect(folderStateFrom(`${head}\nbranch \n`)).toBe(null);
        expect(folderStateFrom('end\n')).toBe(null);
        const state = folderStateFrom(`why size\nwhy program\nwhy other-words\n${head}\nbranch \nend\n`)!;
        expect(state.stays).toStrictEqual(['program', 'size', 'unknown']);
        expect([state.branch, state.saved, state.ignored]).toStrictEqual([null, null, null]);
        expect(restoredFrom('on feat/a\n').why).toBe('failed');
        expect(restoredFrom('missing a b\non \nend\n')).toStrictEqual({ branch: null, missing: ['a b'] });
        expect(restoredFrom('why failed\nsaid fatal: no\nend\n')).toStrictEqual({
          why: 'failed',
          said: 'fatal: no',
        });
        expect(notRestoredText({ why: 'failed', said: 'fatal: no.' })).toContain('back: no. Everything');
        expect(folderStaysText('size', 300_000_000)).toContain('300 MB');
        expect(savedSummary({ commits: 2, files: 1 })).toBe('2 commits and 1 changed file');
        expect(savedSummary({ commits: 0, files: 0 })).toBe('no changes');
      });

      beside.add('a note that says it is saved says what', () => {
        const note = {
          state: 'saved',
          repository: 'example',
          common: '/work/example/.git',
          path: '/data/worktrees/ab12cd/example',
          branch: 'x',
          start: 'a'.repeat(40),
          mark: '0123',
          madeAt: 1,
          sessions: ['ses_1'],
        };
        const saved = { commit: 'a'.repeat(40), branch: null, at: 1, commits: 0, files: 0 };
        expect(ownFolderNoteFrom(note)).toBe(null);
        expect(ownFolderNoteFrom({ ...note, saved })?.saved).toStrictEqual(saved);
        expect(ownFolderNoteFrom({ ...note, saved: { ...saved, commit: 'main' } })).toBe(null);
        expect(ownFolderNoteFrom({ ...note, state: 'other', saved })).toBe(null);
      });
      await beside.run();
    },
    SLOW,
  );

  if (process.platform !== 'linux') return;

  await describe(
    'folder keeper: there and back, byte for byte',
    async () => {
      const beside = sideBySide();
      beside.add('everything at once, and no program of the repository runs while it is saved', async () => {
        await bench(HARD, async (b) => {
          await b.run(`${MESS}\n${TRAPS}`);
          const before = await b.state();
          await b.run('rm -f "$ROOT/ran"');
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          expect(existsSync(join(b.root, 'ran'))).toBe(false);
          await b.run(
            `git -C "$ROOT/main" -c core.hooksPath=/dev/null update-ref -d refs/heads/feat/a; cfg() { git -C "$ROOT/main" config "$@"; }
          cfg --unset core.hooksPath; ${COLLECT}; cfg core.hooksPath "$ROOT/hooks"; rm -f "$ROOT/ran"`,
          );
          const { branch, missing } = await b.keeper().restore(b.cwd);
          expect([branch, missing]).toStrictEqual(['feat/a', []]);
          expect(existsSync(join(b.root, 'ran'))).toBe(false);
          expect(await b.state()).toBe(before);
          // Nothing of it stays in the repository but what was committed or staged.
          expect(await b.run('git -C "$ROOT/main" for-each-ref --format="%(refname)"')).toBe(
            'refs/heads/feat/a\nrefs/heads/main\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\n',
          );
          expect(
            await b.run(
              'h=$(echo u | git hash-object --stdin); git -C "$ROOT/main" cat-file -e $h 2>/dev/null && echo there || echo none',
            ),
          ).toBe('none\n');
        });
      });

      const cases: Record<string, readonly [setup: string, mess: string, meanwhile?: string]> = {
        'nothing changed': ['', ':'],
        'a detached HEAD with a commit no branch has': [
          '',
          'git checkout -q --detach; echo c > c; git add c; git commit -qm c; echo d >> c; echo u > u',
        ],
        'a split index': ['', 'git update-index --split-index; echo s > s; git add s; echo more >> one'],
        'a sparse checkout’s index with a file that is there': [
          'mkdir main/a main/b; echo 1 > main/a/1; echo 2 > main/b/2; commit main dirs; git -C main push -q',
          'echo more >> a/1; git update-index --skip-worktree b/2; echo hidden >> b/2',
        ],
        'line ends git would not write again': [
          'printf "*.a text=auto\\n*.w text eol=crlf\\n" > main/.gitattributes; for n in x.a y.w z.w; do printf "1\\n2\\n" > main/$n; done; commit main ends; git -C main push -q',
          String.raw`printf '1\r\n2\r\n' > x.a; printf '3\r\n4\r\n' > n.a; printf '1\n2\n' > y.w; printf '5\n6\n' > n.w; git add -A; git commit -qm crlf`,
        ],
        'core.autocrlf on': [
          'git -C main config core.autocrlf true',
          String.raw`printf 'a\nb\n' > lf; printf 'a\r\nb\r\n' > crlf; printf 'a\nb\r\n' > mixed; git add -A 2>/dev/null; git commit -qm ends; printf 'c\n' >> lf`,
        ],
        'attributes that are not the ones in git': [
          'printf "*.w text eol=crlf\\n" > main/.gitattributes; for n in a.w b.w; do printf "1\\n2\\n" > main/$n; done; commit main ends; git -C main push -q',
          String.raw`printf '# none\n' > .gitattributes; printf '1\n2\n' > a.w; git add a.w; touch -d '1 hour ago' a.w; git update-index --refresh >/dev/null || :`,
        ],
        'a merge of two branches, packed and collected': [
          '',
          'echo a > a; git add a; git commit -qm a; git checkout -q -b side; echo b > b; git add b; git commit -qm b; git checkout -q feat/a; echo c > c; git add c; git commit -qm c; git merge -q side -m m; echo x > x',
        ],
        'a worktree with links relative to it': [
          'git -C main config worktree.useRelativePaths true',
          'echo x > x; echo y >> one',
        ],
        'no remote at all': [
          'git -C main remote remove origin',
          'echo a > a; git add a; git commit -qm a; echo b > b',
        ],
        'a shallow clone': [
          'for i in 1 2 3; do echo $i > main/n; commit main n$i; done; git -C main push -q; mv main full; git clone -q --depth 1 "file://$ROOT/origin.git" main',
          'echo a > a; git add a; git commit -qm a; echo b > b; echo c >> one',
          ':',
        ],
      };
      for (const [name, [setup, mess, meanwhile]] of Object.entries(cases))
        beside.add(name, async () => {
          await bench(setup, async (b) => {
            const { before, after } = await removedAndBack(
              b,
              mess,
              meanwhile ?? `git -C "$ROOT/main" branch -q -D feat/a side 2>/dev/null || :; ${COLLECT}`,
            );
            expect(after).toBe(before);
          });
        });

      beside.add('SHA-256', async () => {
        await withFolder(async (root) => {
          await sh(
            root,
            'git init -q --object-format=sha256 -b main main; echo one > main/one; commit main first',
          );
          const folders = new OwnFolders({ root: join(root, 'data', 'worktrees'), log: () => undefined });
          const made = await folders.make(join(root, 'main'), { branch: null }, never);
          made.keepFor('ses_1');
          const state = `W="${made.cwd}"; ${STATE}\nstate "$W"`;
          await sh(
            root,
            `cd "${made.cwd}"; echo a > a; git add a; git commit -qm a; echo b >> a; echo u > u`,
          );
          const before = await sh(root, state);
          const keeper = keeperOf(folders);
          expect(staysOf(await keeper.remove(folders.ids()[0]!, nobody))).toBe('removed');
          await keeper.restore(made.cwd);
          expect(await sh(root, state)).toBe(before);
        });
      });

      beside.add('Git LFS without a server', async () => {
        if ((await sh('/', 'git lfs version >/dev/null 2>&1 && echo yes || :')) === '') return;
        const setup = `cat > lfs.sh <<'X'
export GIT_CONFIG_COUNT=0
X
cd main; git lfs install --local --skip-repo >/dev/null; git lfs track '*.big' >/dev/null
for n in one two lost; do head -c 100000 /dev/urandom > $n.big; done; cd ..; commit main big`;
        await bench(`git -C main remote remove origin; ${setup}`, async (b) => {
          // One that changed, a new one, and one whose content is no longer in the store.
          await b.run(`head -c 100000 /dev/urandom > two.big; head -c 5000 /dev/urandom > new.big; git add new.big
          oid=$(sha256sum lost.big | cut -d' ' -f1); rm -f "$ROOT/main/.git/lfs/objects/\${oid:0:2}/\${oid:2:2}/$oid"`);
          const before = await b.state();
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.run(COLLECT);
          expect((await b.keeper().restore(b.cwd)).missing).toStrictEqual([]);
          expect(await b.state()).toBe(before);
        });
      });

      beside.add('a worktree of a submodule', async () => {
        await withFolder(async (root) => {
          await sh(
            root,
            `${REPOSITORY}\ngit init -q -b main hub; git -C hub -c protocol.file.allow=always submodule --quiet add "$ROOT/origin.git" part; commit hub hub`,
          );
          const folders = new OwnFolders({ root: join(root, 'data', 'worktrees'), log: () => undefined });
          const made = await folders.make(join(root, 'hub', 'part'), { branch: null }, never);
          made.keepFor('ses_1');
          const state = `W="${made.cwd}"; ${STATE}\nstate "$W"`;
          await sh(root, `cd "${made.cwd}"; echo a > a; git add a; git commit -qm a; echo u > u`);
          const before = await sh(root, state);
          const keeper = keeperOf(folders);
          expect(staysOf(await keeper.remove(folders.ids()[0]!, nobody))).toBe('removed');
          await keeper.restore(made.cwd);
          expect(await sh(root, state)).toBe(before);
        });
      });

      beside.add('a second time, with what came since', async () => {
        await bench('', async (b) => {
          const first = await removedAndBack(b, 'echo a > a; git add a; git commit -qm a; echo b > b');
          expect(first.after).toBe(first.before);
          expect(existsSync(b.folders.bundle(b.id))).toBe(true);
          const second = await removedAndBack(b, 'rm b; echo c > c; echo more >> a');
          expect(second.after).toBe(second.before);
          expect(b.folders.note(b.id)?.sessions).toStrictEqual(['ses_1']);
        });
      });
      await beside.run();
    },
    SLOW,
  );

  await describe(
    'folder keeper: the branch is never moved',
    async () => {
      const beside = sideBySide();
      const WORK = 'echo a > a; git add a; git commit -qm a; echo u > u';
      const branches = (b: Bench): Promise<string> =>
        b.run('git -C "$ROOT/main" for-each-ref --format="%(refname:short) %(contents:subject)" refs/heads');

      beside.add('one that moved on stays there, and the state comes on another', async () => {
        await bench('', async (b) => {
          await b.run(WORK);
          const before = await b.state();
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.run(
            'git -C "$ROOT/main" branch -f feat/a main; git -C "$ROOT/main" branch feat/a-restored main',
          );
          const back = await b.keeper().restore(b.cwd);
          expect([back.branch, back.before]).toStrictEqual(['feat/a-restored-2', 'feat/a']);
          expect(await b.state()).toBe(
            before.replaceAll('refs/heads/feat/a', 'refs/heads/feat/a-restored-2'),
          );
          expect(await branches(b)).toBe(
            'feat/a first\nfeat/a-restored first\nfeat/a-restored-2 a\nmain first\n',
          );
        });
      });

      beside.add('one that is checked out elsewhere is left to that', async () => {
        await bench('', async (b) => {
          await b.run(WORK);
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.run('git -C "$ROOT/main" checkout -q feat/a');
          const back = await b.keeper().restore(b.cwd);
          expect([back.branch, back.before]).toStrictEqual(['feat/a-restored', 'feat/a']);
          expect(await b.run('git -C "$ROOT/main" symbolic-ref --short HEAD; cat u')).toBe('feat/a\nu\n');
        });
      });

      beside.add('one the agent switched to is the one that comes back', async () => {
        await bench('', async (b) => {
          await b.run(`git switch -q -c other/name; ${WORK}`);
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          const back = await b.keeper().restore(b.cwd);
          expect([back.branch, back.before, b.folders.note(b.id)?.branch]).toStrictEqual([
            'other/name',
            null,
            'other/name',
          ]);
        });
      });

      beside.add('one Lotsman named goes along only when nobody committed to it', async () => {
        await withFolder(async (root) => {
          await sh(root, REPOSITORY);
          const folders = new OwnFolders({ root: join(root, 'data', 'worktrees'), log: () => undefined });
          const keeper = keeperOf(folders);
          const heads = () => sh(root, 'git -C main for-each-ref --format="%(refname:short)" refs/heads');
          const made = await folders.make(join(root, 'main'), { branch: null }, never);
          made.keepFor('ses_1');
          const id = folders.ids()[0]!;
          writeFileSync(join(made.cwd, 'new'), 'x');
          expect(staysOf(await keeper.remove(id, nobody))).toBe('removed');
          expect(await heads()).toBe('main\n');
          expect((await keeper.restore(made.cwd)).branch).toBe(`lotsman/${id}`);
          expect(readFileSync(join(made.cwd, 'new'), 'utf8')).toBe('x');
          await sh(root, `commit "${made.cwd}" work`);
          expect(staysOf(await keeper.remove(id, nobody))).toBe('removed');
          expect(await heads()).toBe(`lotsman/${id}\nmain\n`);
        });
      });
      await beside.run();
    },
    SLOW,
  );

  await describe(
    'folder keeper: when it does not come back',
    async () => {
      const beside = sideBySide();
      const WORK = 'echo a > a; git add a; git commit -qm a; echo u > u';
      const gone = (then: (b: Bench, before: string) => Promise<void>) =>
        bench('', async (b) => {
          await b.run(WORK);
          const before = await b.state();
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await then(b, before);
          // Whatever it was, what is saved is still there.
          if (b.phase() === 'saved') expect(statSync(b.folders.bundle(b.id)).size > 0).toBe(true);
        });

      beside.add('the repository is gone, and a fresh clone does as well', async () => {
        await gone(async (b, before) => {
          await b.run('rm -rf "$ROOT/main"');
          expect(await problemOf(b.keeper().restore(b.cwd))).toBe('repository');
          await b.run(
            'git clone -q "$ROOT/origin.git" "$ROOT/clone"; git init -q "$ROOT/other"; git -C "$ROOT/other" commit -q --allow-empty -m o',
          );
          const from = (name: string) => b.keeper().restore(b.cwd, { repository: join(b.root, name) });
          expect(await problemOf(from('nowhere'))).toBe('repository');
          expect(await problemOf(from('other'))).toBe('lacks');
          await from('clone');
          expect(await b.state()).toBe(before);
        });
      });

      beside.add(
        'the chat went on in an empty folder: the list says so, and moving it away is the way back',
        async () => {
          await bench('', async (b) => {
            await b.run('echo mine > new');
            const before = await b.state();
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
            const replaced = async () =>
              (await b.keeper().list([])).map((one) => [one.saved !== null, one.replaced]);
            expect(await replaced()).toStrictEqual([[true, false]]);
            await b.run('mkdir "$W"; echo later > "$W/later"');
            expect(await replaced()).toStrictEqual([[true, true]]);
            expect(existsSync(b.folders.bundle(b.id))).toBe(true);
            await b.run('mv "$W" "$ROOT/moved"');
            expect(b.keeper().saved(b.cwd)?.files).toBe(1);
            await b.keeper().restore(b.cwd);
            expect(await b.state()).toBe(before);
            expect(await b.run('cat "$ROOT/moved/later"')).toBe('later\n');
          });
        },
      );

      beside.add('something is at its place, or the bundle is damaged', async () => {
        await gone(async (b) => {
          mkdirSync(b.cwd, { recursive: true });
          writeFileSync(join(b.cwd, 'mine'), 'x');
          expect(await problemOf(b.keeper().restore(b.cwd))).toBe('place');
          expect(readFileSync(join(b.cwd, 'mine'), 'utf8')).toBe('x');
          await b.run('rm -r "$W"');
          const bundle = b.folders.bundle(b.id);
          await b.run(
            `cp "${bundle}" "$ROOT/good"; printf 'xxxx' | dd of="${bundle}" bs=1 seek=$(($(stat -c %s "${bundle}") - 30)) conv=notrunc 2>/dev/null`,
          );
          expect(await problemOf(b.keeper().restore(b.cwd))).toBe('bundle');
          await b.run(`cp "$ROOT/good" "${bundle}"`);
          expect(await problemOf(b.keeper().restore(b.cwd))).toBe('restored');
        });
      });

      beside.add('a filter that fails is said by the names of its files, and the rest is there', async () => {
        const setup = `cd main; git config filter.f.clean 'sed s/yy/x/'; git config filter.f.smudge 'sed s/x/yy/'
        echo '*.bin filter=f' > .gitattributes; echo x > x.bin; echo x > y.bin; cd ..; commit main bin; git -C main push -q`;
        await bench(setup, async (b) => {
          // The second is not what the filter makes, and so it is saved as it is.
          await b.run(
            'echo u > u; echo x > y.bin; touch -d "1 hour ago" x.bin; git update-index -q --refresh || :',
          );
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.run(
            'git -C "$ROOT/main" config filter.f.smudge false; git -C "$ROOT/main" config filter.f.required true',
          );
          expect((await b.keeper().restore(b.cwd)).missing).toStrictEqual(['x.bin']);
          expect(await b.run('cat u one y.bin')).toBe('u\none\nx\n');
        });
      });
      await beside.run();
    },
    SLOW,
  );

  await describe(
    'folder keeper: by hand, without Lotsman',
    async () => {
      const beside = sideBySide();
      beside.add('the commands in the ADR do what it says', async () => {
        const dir = existsSync('docs/adr') ? 'docs/adr' : '../docs/adr';
        const adr = readFileSync(join(dir, '0060-a-working-folder-of-its-own.md'), 'utf8');
        const block = /```bash\n([\s\S]*?refs\/lotsman\/saved[\s\S]*?)```/
          .exec(adr)![1]!
          .replace(/^ +/gm, '');
        await bench(HARD.replace('*.bin filter=trap\\n', ''), async (b) => {
          // Git itself refuses this name on a checkout, for the sake of Windows. Lotsman's own way back does not.
          await b.run(`${MESS}\nrm 'git~1'`);
          const before = await b.state();
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.run(`git -C "$ROOT/main" branch -q -D feat/a; ${COLLECT}`);
          const typed = block
            .replaceAll('<the six>.bundle', `"${b.folders.bundle(b.id)}"`)
            .replaceAll('<branch>', 'feat/a')
            .replaceAll('<folder>', '"$ROOT/by-hand"');
          expect(typed.includes('<')).toBe(false);
          await b.run(`cd "$ROOT/main"; { ${typed}\n} >/dev/null 2>&1`);
          expect(await b.run('state "$ROOT/by-hand"')).toBe(before);
        });
      });
      await beside.run();
    },
    SLOW,
  );
};
