/** A chat's worktree that somebody else removed (ADR 0060, point 24), with git on repositories of the test's own. */

import { describe, expect } from '@gjsify/unit';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { archivedFolderText, folderStaysText, NotRemadeError, remadeFrom } from '@lotsman/core';

import { bench, nobody, sideBySide, SLOW, staysOf, type Bench } from './folder-bench.ts';

const WORK = `echo a > a; git add a; git commit -qm a; echo staged > s; git add s; echo open >> a; echo u > u`;
const KNOWN = `ls "$ROOT/main/.git/worktrees" 2>/dev/null | wc -l`;

const problemOf = async (made: Promise<unknown>): Promise<string> => {
  try {
    await made;
    return 'made';
  } catch (error) {
    return error instanceof NotRemadeError ? error.problem.why : `another error: ${String(error)}`;
  }
};

/** Gone, and nothing Lotsman has says anything else. */
const expectLost = async (b: Bench): Promise<void> => {
  expect([existsSync(b.cwd), b.phase(), b.keeper().isLost(b.cwd)]).toStrictEqual([false, 'made', true]);
  expect(b.keeper().saved(b.cwd)).toBe(null);
  const [one] = await b.keeper().list([]);
  expect([one!.stays, one!.saved]).toStrictEqual([['lost'], null]);
  expect(staysOf(await b.keeper().remove(b.id, nobody))).toStrictEqual(['lost']);
  expect(existsSync(b.folders.bundle(b.id))).toBe(false);
};

export default async () => {
  await describe('lost folder: the words', async () => {
    const beside = sideBySide();
    beside.add('never says that it stays or was saved', () => {
      expect(archivedFolderText({ what: 'stays', why: 'lost', toSave: null })).not.toContain('stays');
      expect(folderStaysText('lost')).toContain('not by Lotsman');
    });
    beside.add('takes nothing from an answer that was cut off', () => {
      expect(remadeFrom('on feat/a\n')).toStrictEqual({ why: 'failed', said: '' });
      expect(remadeFrom('why branch\nend\n')).toStrictEqual({ why: 'branch' });
      expect(remadeFrom('why other\nsaid fatal: no\nend\n')).toStrictEqual({
        why: 'failed',
        said: 'fatal: no',
      });
      expect(remadeFrom('missing a b\non \nend\n')).toStrictEqual({ branch: null, missing: ['a b'] });
    });
    await beside.run();
  });

  if (process.platform !== 'linux') return;

  await describe(
    'lost folder: on real repositories',
    async () => {
      const beside = sideBySide();

      beside.add(
        'rm -rf: what was committed and staged is back, on the branch it had changed to',
        async () => {
          await bench('', async (b) => {
            await b.run(`git checkout -q -b feat/b; ${WORK}; rm -rf "$W"`);
            await expectLost(b);
            const { news } = await b.keeper().remakeFor(b.cwd);
            expect(news).toStrictEqual({ how: 'again', branch: 'feat/b', checkout: join(b.root, 'main') });
            expect(await b.run('git status --porcelain; cat a s; git log --format=%s -1')).toBe(
              'A  s\na\nstaged\na\n',
            );
            // It is Lotsman's as before, so it can be saved and removed.
            expect([b.phase(), b.folders.note(b.id)!.branch]).toStrictEqual(['made', 'feat/b']);
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          });
        },
      );

      beside.add('rm -rf on no branch: the commit no branch has', async () => {
        await bench('', async (b) => {
          await b.run(`git checkout -q --detach; ${WORK}; rm -rf "$W"`);
          expect((await b.keeper().remakeFor(b.cwd)).news).toStrictEqual({
            how: 'again',
            branch: null,
            checkout: join(b.root, 'main'),
          });
          expect(await b.run('git log --format=%s -1; git symbolic-ref -q HEAD || echo none')).toBe(
            'a\nnone\n',
          );
        });
      });

      const forgotten: Record<string, string> = {
        'git worktree remove': 'git -C "$ROOT/main" worktree remove --force --force "$W"',
        'git worktree prune':
          'git -C "$ROOT/main" worktree unlock "$W"; rm -rf "$W"; git -C "$ROOT/main" worktree prune',
      };
      for (const [name, how] of Object.entries(forgotten))
        beside.add(`${name}: on its branch, with what was committed`, async () => {
          await bench('git -C main config worktree.useRelativePaths true', async (b) => {
            await b.run(`${WORK}; ${how}`);
            await expectLost(b);
            await b.keeper().remakeFor(b.cwd);
            expect(await b.run('git status --porcelain; cat a; git branch --show-current')).toBe(
              'a\nfeat/a\n',
            );
            expect(await b.run('git -C "$ROOT/main" worktree list --porcelain | grep locked')).toContain(
              'Lotsman',
            );
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
            await b.keeper().restore(b.cwd);
            expect(b.phase()).toBe('made');
          });
        });

      beside.add('where the shared settings name another folder: git looks at this one', async () => {
        const shared =
          'git -C main config extensions.worktreeConfig true; git -C main config core.worktree "$ROOT/main"';
        await bench(shared, async (b) => {
          const look = 'git rev-parse --show-toplevel; git status --porcelain';
          await b.run(`${WORK}; git -C "$ROOT/main" worktree remove --force --force "$W"`);
          await b.keeper().remakeFor(b.cwd);
          expect(await b.run(look)).toBe(`${b.cwd}\n`);
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await b.keeper().restore(b.cwd);
          expect(await b.run(look)).toBe(`${b.cwd}\n`);
        });
      });

      const impossible: Record<string, readonly [how: string, why: string]> = {
        'its branch is gone': [
          'git -C "$ROOT/main" worktree remove -f -f "$W"; git -C "$ROOT/main" branch -q -D feat/a',
          'branch',
        ],
        'its branch is gone, and git still knows the folder': [
          'rm -rf "$W"; git -C "$ROOT/main" update-ref -d refs/heads/feat/a',
          'branch',
        ],
        'its branch is checked out elsewhere': [
          'git -C "$ROOT/main" worktree remove -f -f "$W"; git -C "$ROOT/main" checkout -q feat/a',
          'elsewhere',
        ],
        'somebody moved it with git': ['git -C "$ROOT/main" worktree move -f -f "$W" "$ROOT/moved"', 'moved'],
        'its repository is somewhere else': ['rm -rf "$W"; mv "$ROOT/main" "$ROOT/other"', 'repository'],
      };
      for (const [name, [how, why]] of Object.entries(impossible))
        beside.add(`${name}: it says so and changes nothing`, async () => {
          await bench('', async (b) => {
            await b.run(`${WORK}; ${how}`);
            await expectLost(b);
            const all = `for r in main other; do git -C "$ROOT/$r" worktree list --porcelain 2>/dev/null || :; git -C "$ROOT/$r" for-each-ref 2>/dev/null || :; done; { find "$ROOT/data" "$ROOT/moved" 2>/dev/null || :; } | sort; cat "$ROOT/moved/u" 2>/dev/null || :`;
            const before = await b.run(all);
            expect(await problemOf(b.keeper().remakeFor(b.cwd))).toBe(why);
            expect(await b.run(all)).toBe(before);
          });
        });

      beside.add('half removed, or replaced: it is left as it is', async () => {
        for (const [how, why] of [
          ['rm "$W/.git" "$W/one"', 'foreign'],
          ['rm -rf "$W"; mkdir "$W"; echo mine > "$W/mine"', 'foreign'],
          ['mv "$ROOT/main" "$ROOT/other"', 'repository'],
        ] as const)
          await bench('', async (b) => {
            await b.run(`${WORK}; ${how}`);
            const look = 'cd "$W"; find . | sort; cat a mine 2>/dev/null || :';
            const before = await b.run(look);
            expect(b.keeper().isLost(b.cwd)).toBe(false);
            expect((await b.keeper().list([]))[0]!.stays).toStrictEqual([why]);
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toStrictEqual([why]);
            expect(await problemOf(b.keeper().remakeFor(b.cwd))).toBe('place');
            expect(await b.run(look)).toBe(before);
          });
      });

      beside.add(
        'cut off while it is made again: the next look tidies up, and the next try works',
        async () => {
          for (const how of ['rm -rf "$W"', 'git -C "$ROOT/main" worktree remove -f -f "$W"'])
            for (const at of ['added', 'checked-out'])
              await bench('', async (b) => {
                await b.run(`${WORK}; ${how}`);
                const cut = b.keeper({ stops: { at: `at() { [ "$1" != ${at} ] || kill -9 $$; }` } });
                expect(await problemOf(cut.remakeFor(b.cwd))).toBe('failed');
                await expectLost(b);
                expect(readdirSync(b.folders.root)).not.toContain(`${b.id}.new`);
                await b.keeper().remakeFor(b.cwd);
                expect(await b.run('cat a; git branch --show-current')).toBe('a\nfeat/a\n');
              });
        },
      );

      beside.add('cut off between git and the mark: the next try works', async () => {
        await bench('', async (b) => {
          const fresh = join(b.folders.root, `${b.id}.new`, 'main');
          await b.run(
            `git -C "$ROOT/main" worktree remove -f -f "$W"; git -C "$ROOT/main" worktree add -q --lock --no-checkout "${fresh}" feat/a`,
          );
          await b.keeper().remakeFor(b.cwd);
          expect(await b.run(`cat one; ${KNOWN}`)).toContain('1\n');
        });
      });

      beside.add('its chat is deleted: only Lotsman’s note goes', async () => {
        await bench('', async (b) => {
          await b.run(`${WORK}; rm -rf "$W"`);
          const gone = new Set(['ses_1']);
          expect(await b.keeper().atStake('ses_1', gone, [])).toBe(null);
          b.keeper().leave(gone, [], () => null);
          expect(b.folders.ids()).toStrictEqual([]);
          // What was staged is still in git, which may clean up by itself now.
          expect(await b.run(`${KNOWN}; git -C "$ROOT/main" worktree prune; ${KNOWN}`)).toBe('1\n0\n');
          expect(await b.run('git -C "$ROOT/main" log -1 --format=%s feat/a')).toBe('a\n');
        });
        // Deleted first, and removed by somebody then.
        await bench('', async (b) => {
          b.keeper().leave(new Set(['ses_1']), [], () => null);
          await b.run('rm -rf "$W"');
          expect(await b.keeper().list([])).toStrictEqual([]);
          expect(b.folders.ids()).toStrictEqual([]);
        });
      });

      beside.add('a filter that fails: the file is named, and the others are there', async () => {
        await bench('cd main; echo "*.bin filter=bad" > .gitattributes; echo b > x.bin; git add -A; git commit -qm bin; git push -q; cd ..', async (b) => {
          await b.run(
            'rm -rf "$W"; git -C "$ROOT/main" config filter.bad.smudge false; git -C "$ROOT/main" config filter.bad.required true',
          );
          const { news } = await b.keeper().remakeFor(b.cwd);
          expect((news as { missing?: readonly string[] }).missing).toStrictEqual(['x.bin']);
          expect(await b.run('cat one')).toContain('one');
        });
      });

      beside.add('something at its place meanwhile keeps its content', async () => {
        await bench('', async (b) => {
          await b.run('rm -rf "$W"');
          const keeper = b.keeper({
            stops: {
              after: (step) => {
                if (step === 'remade') writeFileSync(b.cwd, 'mine');
              },
            },
          });
          expect(await problemOf(keeper.remakeFor(b.cwd))).toBe('failed');
          expect(await b.run('cat "$W"')).toBe('mine');
        });
      });
      await beside.run();
    },
    SLOW,
  );
};
