/** What keeps a chat's worktree, what happens while it is saved, and a removal cut off at every step (ADR 0060). */

import { describe, expect, it } from '@gjsify/unit';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { type FolderStays, type IgnoredFiles } from '@lotsman/core';

import { FolderKeeper, type FolderUser, type KeeperStep } from '../../../src/core/folder-keeper.ts';
import { thisProcess } from '../../../src/core/update-lock.ts';
import { sh } from './worktrees.test.ts';

import {
  SLOW,
  LOOKING,
  bench,
  never,
  nobody,
  problemOf,
  sideBySide,
  staysOf,
  type Bench,
} from './folder-bench.ts';

export default async () => {
  if (process.platform !== 'linux') return;

  await describe(
    'folder keeper: what keeps the folder',
    async () => {
      const beside = sideBySide();
      const stays: Record<string, readonly [mess: string, because: readonly FolderStays[]]> = {
        'a merge that is not finished': [
          'echo a > one; git commit -qam a; git checkout -q -b x HEAD~; echo b > one; git commit -qam b; git merge feat/a >/dev/null 2>&1 || :',
          ['unfinished'],
        ],
        'a repository in it': ['git init -q inner; echo i > inner/i', ['holds-another']],
        'a repository in an ignored folder': [
          'mkdir -p .env/deep; git init -q .env/deep/inner',
          ['holds-another'],
        ],
        'another worktree of it inside': [
          'git worktree add -q -b inner node_modules/inner',
          ['holds-another'],
        ],
        'a checked out submodule': [
          'git -c protocol.file.allow=always submodule --quiet add "$ROOT/origin.git" part',
          ['submodules'],
        ],
        'files where a submodule would be': [
          'git update-index --add --cacheinfo "160000,$(git rev-parse HEAD),part"; mkdir part; echo x > part/x',
          ['submodules'],
        ],
        'no commit yet': ['git checkout -q --orphan none; git rm -rqf .', ['no-commit']],
        'git at work': ['touch "$(git rev-parse --absolute-git-dir)/index.lock"', ['program']],
        'a folder that cannot be read': ['mkdir shut; echo x > shut/x; chmod 000 shut', ['unreadable']],
        'a file that cannot be read': ['echo x > shut; chmod 000 shut', ['unreadable']],
        'too much to save': ['head -c 3000 /dev/urandom > large', ['size']],
        'another worktree at the same path': [
          'g() { git -C "$ROOT/main" "$@"; }; g worktree unlock "$W"; g worktree remove --force "$W"; g worktree add -q "$W" feat/a',
          ['foreign'],
        ],
      };
      for (const [name, [mess, because]] of Object.entries(stays))
        beside.add(name, async () => {
          if (process.getuid?.() === 0 && because.includes('unreadable')) return;
          await bench('', async (b) => {
            await b.run(mess);
            const readable = 'chmod 700 "$W/shut" 2>/dev/null || :';
            const answer = await b.keeper({ mostBytes: 2000 }).remove(b.id, nobody);
            expect(staysOf(answer)).toStrictEqual(because);
            await b.run(readable);
            expect([readFileSync(join(b.cwd, '.git'), 'utf8') !== '', b.phase()]).toStrictEqual([
              true,
              'made',
            ]);
            expect(existsSync(b.folders.bundle(b.id))).toBe(false);
            expect(readdirSync(b.folders.notesDir)).toStrictEqual([`${b.id}.json`]);
          });
        });

      await it(
        'a session or a program that works in it',
        async () => {
          await bench('', async (b) => {
            const working = (cwd: string, works = true): FolderUser[] => [{ id: 'ses_9', cwd, works }];
            const ask = async (users: FolderUser[]) =>
              staysOf(await b.keeper(LOOKING).remove(b.id, { ...nobody, users: () => users }));
            expect(await ask(working(join(b.cwd, 'sub')))).toStrictEqual(['session']);
            expect(await ask([{ id: 'ses_1', cwd: '/elsewhere', works: true }])).toStrictEqual(['session']);
            const program = spawn('sleep', ['30'], { cwd: b.cwd, stdio: 'ignore' });
            try {
              expect(await ask([])).toStrictEqual(['program']);
            } finally {
              const end = new Promise((done) => program.on('exit', done));
              program.kill();
              await end;
            }
            expect(await ask(working(b.cwd, false))).toBe('removed');
          });
        },
        SLOW,
      );

      await it(
        'a program nobody can look into',
        async () => {
          if (process.getuid?.() === 0) return;
          await bench('', async (b) => {
            await b.run('cp "$(command -v sleep)" "$ROOT/shut-program"; chmod 111 "$ROOT/shut-program"');
            // It is not even in there. That it could be is enough.
            const program = spawn(join(b.root, 'shut-program'), ['30'], { stdio: 'ignore' });
            try {
              expect(staysOf(await b.keeper(LOOKING).remove(b.id, nobody))).toContain('closed-program');
            } finally {
              const end = new Promise((done) => program.on('exit', done));
              program.kill();
              await end;
            }
          });
        },
        SLOW,
      );

      beside.add('ignored files are asked about by name, and a yes is to these alone', async () => {
        const setup = `echo KEY=1 > main/.env; mkdir main/conf; echo k > main/conf/local.db; echo gone > main/gone.db
        printf '.env\\n*.db\\n' > main/.worktreeinclude`;
        await bench(setup, async (b) => {
          const ask = async (agreed: string | null = null) => {
            const answer = await b.keeper().remove(b.id, { ...nobody, agreed });
            return answer.removed ? 'removed' : (answer.ignored ?? answer.stays);
          };
          // What came along unchanged does not count, nor what a build makes again.
          await b.run(
            'mkdir -p node_modules/x dist; echo x > node_modules/x/x; echo y > dist/y; ls .env conf/local.db',
          );
          const [look] = await b.keeper().list([]);
          expect([look!.stays, look!.ignored]).toStrictEqual([[], null]);
          // The original is gone, so this is the only one.
          await b.run('rm "$ROOT/main/gone.db"; echo KEY=2 > .env; mkdir -p data; echo z > data/my.db');
          const asked = await ask();
          expect((asked as IgnoredFiles).names).toStrictEqual(['.env', 'data/my.db', 'gone.db']);
          const { key } = asked as IgnoredFiles;
          await b.run('echo another > other.db');
          expect(((await ask(key)) as IgnoredFiles).names).toContain('other.db');
          expect(existsSync(b.cwd)).toBe(true);
          await b.run('rm other.db');
          expect(await ask(key)).toBe('removed');
          await b.keeper().restore(b.cwd);
          expect(existsSync(join(b.cwd, '.env'))).toBe(false);
          // What came along at the beginning comes along again.
          const { lines } = await b.folders.readyAgain(b.id, never);
          expect(lines?.[0]?.detail).toContain('conf/local.db');
          expect(readFileSync(join(b.cwd, '.env'), 'utf8')).toBe('KEY=1\n');
        });
      });
      await beside.run();
    },
    SLOW,
  );

  await describe(
    'folder keeper: what happens in between',
    async () => {
      const beside = sideBySide();
      /** \`act\` right after \`step\`, and what became of the folder. */
      const meanwhile = async (step: KeeperStep, act: (b: Bench) => unknown): Promise<unknown[]> => {
        let result: unknown[] = [];
        await bench('', async (b) => {
          await b.run('echo a > a; git add a; git commit -qm a; echo u > u');
          const after = async (now: KeeperStep) => void (now === step && (await act(b)));
          const answer = await b.keeper({ stops: { after } }).remove(b.id, nobody);
          const names = existsSync(b.cwd)
            ? readdirSync(b.cwd).filter((name) => !name.startsWith('.git'))
            : [];
          result = [staysOf(answer), names.sort(), b.phase(), existsSync(b.folders.bundle(b.id))];
          if (!answer.removed) {
            // And it can go the next time.
            const agreed = answer.ignored?.key ?? null;
            expect(staysOf(await b.keeper().remove(b.id, { ...nobody, agreed }))).toBe('removed');
          }
        });
        return result;
      };
      const away = (b: Bench): string => join(b.folders.root, `${b.id}.old`, basename(b.cwd));

      beside.add('something written before the folder leaves its place', async () => {
        for (const act of [
          'echo x > new',
          'echo y >> u',
          'echo z >> one',
          'git commit -q --allow-empty -m b',
        ])
          expect(await meanwhile('saved', (b) => b.run(act))).toStrictEqual([
            ['changed'],
            act.endsWith('new') ? ['a', 'new', 'one', 'two', 'u'] : ['a', 'one', 'two', 'u'],
            'made',
            false,
          ]);
      });

      beside.add('a change of the same length with the old time', async () => {
        expect(
          await meanwhile('renamed', (b) => {
            const file = join(away(b), 'one');
            return sh(
              b.root,
              `touch -r "${file}" stamp; printf 'eno\\n' > "${file}"; touch -r stamp "${file}"`,
            );
          }),
        ).toStrictEqual([['changed'], ['a', 'one', 'two', 'u'], 'made', false]);
      });

      beside.add('an ignored file that appears', async () => {
        expect(await meanwhile('renamed', (b) => writeFileSync(join(away(b), '.env'), 'x'))).toStrictEqual(
          [['changed'], ['.env', 'a', 'one', 'two', 'u'], 'made', false].map((one, at) =>
            at === 0 ? ['changed'] : one,
          ),
        );
      });

      beside.add('something made at its old place', async () => {
        expect(await meanwhile('renamed', (b) => mkdirSync(b.cwd, { recursive: true }))).toStrictEqual([
          ['changed'],
          ['a', 'one', 'two', 'u'],
          'made',
          false,
        ]);
      });

      await it(
        'a program that came in just before',
        async () => {
          let program: ReturnType<typeof spawn> | null = null;
          await bench('', async (b) => {
            const after = (now: KeeperStep) =>
              void (
                now === 'removal-noted' && (program = spawn('sleep', ['30'], { cwd: b.cwd, stdio: 'ignore' }))
              );
            try {
              expect(
                staysOf(await b.keeper({ ...LOOKING, stops: { after } }).remove(b.id, nobody)),
              ).toStrictEqual(['program']);
              expect([existsSync(join(b.cwd, 'one')), b.phase()]).toStrictEqual([true, 'made']);
            } finally {
              const end = new Promise((done) => program!.on('exit', done));
              program!.kill();
              await end;
            }
          });
        },
        SLOW,
      );

      beside.add('a session that joined it meanwhile is not forgotten', async () => {
        await bench('', async (b) => {
          const after = (now: KeeperStep) => void (now === 'renamed' && b.folders.joinAs('ses_1', 'ses_2'));
          expect(staysOf(await b.keeper({ stops: { after } }).remove(b.id, nobody))).toBe('removed');
          expect(b.folders.note(b.id)?.sessions).toStrictEqual(['ses_1', 'ses_2']);
        });
      });
      await beside.run();
    },
    SLOW,
  );

  await describe(
    'folder keeper: cut off at every step',
    async () => {
      const beside = sideBySide();
      const DEAD = { pid: 1, world: thisProcess().me.world, start: 'long ago' };
      /** The process that dies is one another can see is gone. */
      const dying = { me: DEAD, startOf: () => null };
      const MESS_SMALL = 'echo a > a; git add a; git commit -qm a; echo b >> a; echo u > u; rm two';
      const REMOVING: readonly KeeperStep[] = [
        'saved',
        'bundle-in-place',
        'removal-noted',
        'renamed',
        'looked-again',
        'deletion-noted',
        'deleted',
        'forgotten',
      ];
      const PARTS = ['listing', 'hashing', 'bundling', 'checking', 'saved', 'deleting'];

      /** Runs \`work\` until it stops dead at \`step\`, or, with \`part\`, when a script is killed inside. */
      const until = async (
        b: Bench,
        { step, part }: { readonly step?: KeeperStep; readonly part?: string },
        work: (keeper: FolderKeeper) => Promise<unknown>,
      ): Promise<void> => {
        const mark = join(b.root, 'killed');
        let dead: () => void = () => undefined;
        const died = new Promise<void>((done) => (dead = done));
        const at = part ? `at() { [ "$1" != ${part} ] || { : >"${mark}"; kill -9 $$; }; }` : undefined;
        const keeper = b.keeper({
          process: dying,
          stops: {
            ...(at ? { at } : {}),
            after: (now) =>
              now === step || existsSync(mark) ? (dead(), new Promise<void>(() => undefined)) : undefined,
          },
        });
        // One whose script was killed says so itself; what a crash leaves is the same without the tidying up after it.
        await Promise.race([died, work(keeper).catch(() => undefined)]);
      };

      /** Whether everything can be had: the whole folder, or a bundle that \`git\` alone reads back. */
      const haves = async (b: Bench, before: string): Promise<string> => {
        const old = join(b.folders.root, `${b.id}.old`, basename(b.cwd));
        const dir = [b.cwd, old].find((path) => existsSync(join(path, '.git')));
        const same = dir ? (await b.run(`state "${dir}" || :`)) === before : false;
        if (same) return 'folder';
        const bundle = b.folders.bundle(b.id);
        if (!existsSync(bundle)) return 'nothing';
        const read = await b.run(
          `rm -rf "$ROOT/try"; git clone -q "$ROOT/origin.git" "$ROOT/try" && cd "$ROOT/try" && git fetch -q "${bundle}" refs/lotsman/saved && git cat-file -p FETCH_HEAD:a && git cat-file -p FETCH_HEAD^3:u`,
        );
        return read === 'a\nb\nu\n' ? 'bundle' : 'a bundle that says something else';
      };

      const cutOff = async (where: { readonly step?: KeeperStep; readonly part?: string }) => {
        const seen: string[] = [];
        await bench('', async (b) => {
          await b.run(MESS_SMALL);
          const before = await b.state();
          await until(b, where, (keeper) => keeper.remove(b.id, nobody));
          seen.push(await haves(b, before));
          // The next one that looks.
          await b.keeper().settle();
          seen.push(b.phase()!);
          expect(readdirSync(b.folders.root)).toStrictEqual([b.id]);
          expect(readdirSync(b.folders.notesDir).some((name) => name.startsWith('.work-'))).toBe(false);
          if (b.phase() === 'made') {
            expect(await b.state()).toBe(before);
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          } else expect(existsSync(b.cwd)).toBe(false);
          await b.keeper().restore(b.cwd);
          expect(await b.state()).toBe(before);
        });
        return seen.join(', then ');
      };

      for (const step of REMOVING)
        beside.add(`after “${step}” of a removal`, async () => {
          const isGone = ['deletion-noted', 'deleted', 'forgotten'].includes(step);
          const has = step === 'deletion-noted' || !isGone ? 'folder' : 'bundle';
          expect(await cutOff({ step })).toBe(`${has}, then ${isGone ? 'saved' : 'made'}`);
        });
      for (const part of PARTS)
        beside.add(`inside, at “${part}”`, async () => {
          expect(await cutOff({ part })).toBe(
            part === 'deleting' ? 'folder, then saved' : 'folder, then made',
          );
        });

      const RESTORING: readonly ({ readonly step: KeeperStep } | { readonly part: string })[] = [
        { step: 'restore-noted' },
        { step: 'restored' },
        { step: 'back-in-place' },
        ...['fetched', 'unpacked', 'added', 'checked-out', 'written'].map((part) => ({ part })),
      ];
      for (const where of RESTORING)
        beside.add(`coming back, at “${Object.values(where)[0]}”`, async () => {
          await bench('', async (b) => {
            await b.run(MESS_SMALL);
            const before = await b.state();
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
            await until(b, where, (keeper) => keeper.restore(b.cwd));
            if (!existsSync(b.cwd)) expect(await haves(b, before)).toBe('bundle');
            await b.keeper().settle();
            const isBack = 'step' in where && where.step === 'back-in-place';
            expect(b.phase()).toBe(isBack ? 'made' : 'saved');
            if (!isBack) expect((await b.keeper().restore(b.cwd)).branch).toBe('feat/a');
            expect(await b.state()).toBe(before);
            expect(readdirSync(b.folders.root)).toStrictEqual([b.id]);
            expect((await b.run('git worktree list')).trim().split('\n').length).toBe(2);
          });
        });

      beside.add('a script that went on after its Lotsman was killed is in nobody’s way', async () => {
        await bench('', async (b) => {
          await b.run(MESS_SMALL);
          const before = await b.state();
          expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
          await until(b, { step: 'restore-noted' }, (keeper) => keeper.restore(b.cwd));
          await b.keeper().settle();
          const { mark } = b.folders.note(b.id)!;
          const late = join(b.folders.root, `${b.id}.new`, basename(b.cwd));
          await b.run(
            `git -C "$ROOT/main" worktree add -q --lock "${late}" feat/a; echo ${mark} > "$(git -C "${late}" rev-parse --absolute-git-dir)/lotsman"`,
          );
          expect((await b.keeper().restore(b.cwd)).branch).toBe('feat/a');
          expect(await b.state()).toBe(before);
          expect((await b.run('git worktree list')).trim().split('\n').length).toBe(2);
        });
      });

      /** A removal cut off when the folder has just left its place, and what `meanwhile` does before the next look. */
      const movedAway = async (
        meanwhile: string,
        then: (b: Bench, before: string, old: string) => Promise<void>,
      ): Promise<void> =>
        bench('', async (b) => {
          await b.run(MESS_SMALL);
          const before = await b.state();
          await until(b, { step: 'renamed' }, (keeper) => keeper.remove(b.id, nobody));
          const old = join(b.folders.root, `${b.id}.old`, basename(b.cwd));
          await b.run(`OLD="${old}"; ${meanwhile}`);
          await b.keeper().settle();
          await then(b, before, old);
        });

      for (const [name, make, isEmpty] of [
        ['an empty folder', 'mkdir -p "$W"', true],
        ['a folder with something in it', 'mkdir -p "$W"; echo mine > "$W/mine"', false],
        ['another repository', 'git init -q "$W"; echo mine > "$W/mine"', false],
      ] as const)
        beside.add(`the folder is lost, and ${name} is at its place: the only copy stays`, async () => {
          await movedAway(`rm -rf "$ROOT/data/worktrees/"*.old; ${make}`, async (b, before) => {
            expect([existsSync(b.folders.bundle(b.id)), b.phase()]).toStrictEqual([true, 'saved']);
            if (!isEmpty) {
              expect(await problemOf(b.keeper().restore(b.cwd))).toBe('place');
              expect(readFileSync(join(b.cwd, 'mine'), 'utf8')).toBe('mine\n');
              await b.run('mv "$W" "$ROOT/aside"');
            }
            await b.keeper().restore(b.cwd);
            expect(await b.state()).toBe(before);
          });
        });

      beside.add(
        'something is at its place while the folder waits beside it: both stay, and so does the copy',
        async () => {
          await movedAway('mkdir -p "$W"; echo mine > "$W/mine"', async (b, before, old) => {
            expect([existsSync(b.folders.bundle(b.id)), b.phase()]).toStrictEqual([true, 'removing']);
            expect(readFileSync(join(b.cwd, 'mine'), 'utf8')).toBe('mine\n');
            const [one] = await b.keeper().list([]);
            expect([one!.stays, one!.path]).toStrictEqual([['aside'], old]);
            await b.run('mv "$W" "$ROOT/aside"');
            await b.keeper().settle();
            expect([b.phase(), await b.state()]).toStrictEqual(['made', before]);
          });
        },
      );

      beside.add('the repository is away, so nothing can be told: all stays as it is', async () => {
        await movedAway('mv "$ROOT/main" "$ROOT/gone"', async (b, before, old) => {
          expect([existsSync(b.folders.bundle(b.id)), b.phase(), existsSync(join(old, 'one'))]).toStrictEqual(
            [true, 'removing', true],
          );
          await b.run('mv "$ROOT/gone" "$ROOT/main"');
          await b.keeper().settle();
          expect([b.phase(), await b.state()]).toStrictEqual(['made', before]);
        });
      });

      /** Brought back while the folder from before could not be deleted. */
      const withRest = async (
        then: (b: Bench, before: string, stubborn: FolderKeeper, old: string) => Promise<void>,
      ): Promise<void> =>
        bench('', async (b) => {
          await b.run(MESS_SMALL);
          const stubborn = b.keeper({ stops: { at: 'at() { [ "$1" != deleting ] || exit 1; }' } });
          expect(staysOf(await stubborn.remove(b.id, nobody))).toBe('removed');
          expect(b.phase()).toBe('deleting');
          await stubborn.restore(b.cwd);
          await b.run('echo later > later');
          const old = join(b.folders.root, `${b.id}.old`, basename(b.cwd));
          expect([b.phase(), existsSync(join(old, 'one'))]).toStrictEqual(['made', true]);
          await then(b, await b.state(), stubborn, old);
        });

      beside.add(
        'a rest that will not go: the living folder stays, and goes once the rest does',
        async () => {
          await withRest(async (b, before, stubborn) => {
            for (let time = 0; time < 2; time++) {
              expect(staysOf(await stubborn.remove(b.id, nobody))).toStrictEqual(['rest']);
              expect([b.phase(), await b.state()]).toStrictEqual(['made', before]);
            }
            expect(staysOf(await b.keeper().remove(b.id, nobody))).toBe('removed');
            expect(readdirSync(b.folders.root)).toStrictEqual([b.id]);
            await b.keeper().restore(b.cwd);
            expect(await b.state()).toBe(before);
          });
        },
      );

      for (const [name, make] of [
        ['missing', ':'],
        ['empty', 'mkdir "$W"'],
      ] as const)
        beside.add(`a rest never takes the name of a living folder that is ${name}`, async () => {
          await withRest(async (b, _before, stubborn, old) => {
            // Something of a save that was cut off is there too, so the next look has work.
            await b.run(`cd "$ROOT"; rm -rf "$W"; ${make}; mkdir "${b.folders.notesDir}/.work-${b.id}-x"`);
            for (const keeper of [stubborn, b.keeper()]) {
              await keeper.settle();
              expect(existsSync(join(b.cwd, 'one'))).toBe(false);
            }
            expect([existsSync(b.folders.bundle(b.id)), existsSync(old)]).toStrictEqual([true, true]);
          });
        });

      beside.add('what another process is at right now is left alone', async () => {
        await bench('', async (b) => {
          let others: unknown[] = [];
          const after = async (now: KeeperStep) => {
            if (now !== 'renamed') return;
            await b.keeper().settle();
            others = [
              staysOf(await b.keeper().remove(b.id, nobody)),
              await problemOf(b.keeper().restore(b.cwd)),
            ];
            others.push(b.phase());
          };
          expect(staysOf(await b.keeper({ stops: { after } }).remove(b.id, nobody))).toBe('removed');
          expect(others).toStrictEqual([['busy'], 'busy', 'removing']);
        });
      });
      await beside.run();
    },
    SLOW,
  );
};
