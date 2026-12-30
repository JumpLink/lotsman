/** Worktrees Lotsman makes for chats (ADR 0060): the rules, and git on small repositories of the test's own. */

import { describe, expect, it } from '@gjsify/unit';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import { cleanFolderNews } from '@lotsman/session';
import {
  folderNote,
  folderTitle,
  isBranchName,
  keptBecause,
  neverUsed,
  OwnFolderError,
  ownFolderElsewhere,
  ownFolderLine,
  ownFolderMade,
  ownFolderName,
  ownFolderNoteFrom,
  ownFolderOfferFrom,
  ownFolderProblemText,
  UNUSED_MS,
  type OwnFolderNote,
  type OwnFolderWish,
} from '@lotsman/core';

import { runQuietly } from '../../../src/core/disk-script.ts';
import { OwnFolders, tidyOwnFolders } from '../../../src/core/own-folders.ts';
import { ownFoldersRoot } from '../../../src/core/paths.ts';
import { parseSettings, wantsOwnFolder, withOwnFolder, type Settings } from '../../../src/core/settings.ts';
import { lookAtWorktrees, removeWorktree } from '../../../src/core/worktree-desk.ts';
import { withFolder } from './disk-space.test.ts';
import { REPOSITORY, sh } from './worktrees.test.ts';

const COMMIT = 'a'.repeat(40);
const SAID = [
  'common /work/example/.git',
  'top /work/example',
  'prefix packages/one/',
  'main /work/example',
  `start ${COMMIT}`,
  'from refs/remotes/origin/main',
  'remote origin',
  'branch main',
  'fetched 1767000000',
  'fetched 1767003600',
  'end',
  '',
];
const NOTE: OwnFolderNote = {
  state: 'made',
  repository: 'example',
  common: '/work/example/.git',
  path: '/data/worktrees/ab12cd/example',
  branch: 'lotsman/ab12cd',
  start: COMMIT,
  mark: '0123',
  madeAt: 1000,
  sessions: [],
};
const NAMES = [
  'feat/search',
  'a',
  'ä-ö',
  'x.y',
  '@x',
  '',
  '-x',
  'a b',
  'a..b',
  'a//b',
  '/a',
  'a/',
  'a.',
  '.a',
  'a/.b',
  'a.lock',
  'a.lock/b',
  'a~1',
  'a^',
  'a:b',
  'a?',
  'a*',
  'a[b',
  'a\\b',
  'a@{b',
  'a\tb',
];

const never = new AbortController().signal;

/** The sentence `make` fails with. */
async function problemOf(made: Promise<unknown>): Promise<string> {
  try {
    await made;
  } catch (error) {
    return error instanceof OwnFolderError ? error.message : `another error: ${String(error)}`;
  }
  return '';
}

export default async () => {
  await describe('own folders: the rules', async () => {
    await it('reads what a repository offers, and nothing from half an answer', async () => {
      const offer = {
        repository: 'example',
        common: '/work/example/.git',
        checkout: '/work/example',
        subfolder: 'packages/one',
        start: COMMIT,
        from: 'main',
        remote: { name: 'origin', branch: 'main' },
        fetchedAt: 1767003600_000,
      };
      expect(ownFolderOfferFrom(SAID.join('\n'))).toStrictEqual(offer);
      for (const word of ['common', 'top', 'main', 'start', 'from', 'end'])
        expect(ownFolderOfferFrom(SAID.filter((line) => !line.startsWith(word)).join('\n'))).toBe(null);
      // A local branch was never fetched, whatever its log says.
      const local = SAID.filter((line) => !/^(remote|branch) /.test(line)).map((line) =>
        line.startsWith('from') ? 'from refs/heads/feat/a' : line,
      );
      expect(ownFolderOfferFrom(local.join('\n'))).toStrictEqual({
        ...offer,
        from: 'feat/a',
        remote: null,
        fetchedAt: null,
      });
    });

    await it('says where it starts and how old that is', async () => {
      const offer = ownFolderOfferFrom(SAID.join('\n'))!;
      const now = new Date(1767003600_000 + 3 * 24 * 60 * 60 * 1000);
      expect(ownFolderLine(offer, now)).toContain('from main, last fetched 3 days ago.');
      expect(ownFolderLine({ ...offer, fetchedAt: null }, now)).toContain('from main. Changes');
      expect(ownFolderElsewhere({ ...offer, checkout: '/p', common: '/p/.git' })).toBe(null);
      expect(ownFolderElsewhere({ ...offer, checkout: '/p', common: '/other/.git' })).toContain(
        '/other/.git',
      );
    });

    await it('takes a note only when all of it is there', async () => {
      expect(ownFolderNoteFrom(JSON.parse(JSON.stringify(NOTE)))).toStrictEqual(NOTE);
      for (const key of Object.keys(NOTE)) {
        const { [key as keyof OwnFolderNote]: _gone, ...rest } = NOTE;
        expect(ownFolderNoteFrom(rest)).toBe(null);
      }
      expect(ownFolderNoteFrom({ ...NOTE, path: 'relative' })).toBe(null);
      expect(ownFolderNoteFrom({ ...NOTE, branch: 'a\nb' })).toBe(null);
      expect(ownFolderNoteFrom(null)).toBe(null);
      expect(neverUsed(NOTE, 1000 + UNUSED_MS)).toBe(false);
      expect(neverUsed(NOTE, 1001 + UNUSED_MS)).toBe(true);
      expect(neverUsed({ ...NOTE, sessions: ['ses_1'] }, 10 * UNUSED_MS)).toBe(false);
    });

    await it('says in plain words why there is none', async () => {
      expect(ownFolderMade('branched\nmade\n', 'a')).toBe(null);
      expect(ownFolderProblemText(ownFolderMade('why taken\n', 'a')!)).toContain('already is a branch a');
      expect(ownFolderProblemText(ownFolderMade('why name\n', 'a b')!)).toContain('does not take a b');
      expect(ownFolderMade('said error: cannot write: No space left on device\n', 'a')).toStrictEqual({
        why: 'space',
      });
      expect(ownFolderProblemText(ownFolderMade('branched\nsaid fatal: it broke\n', 'a')!)).toContain(
        'could not be made: it broke',
      );
      expect(ownFolderProblemText(ownFolderMade('', 'a')!)).toBe(
        'The working folder for this chat could not be made.',
      );
    });

    await it('names the folder after the repository and shows it short', async () => {
      expect(ownFolderName('example')).toBe('example');
      expect(ownFolderName('.a b/c')).toBe('a-b-c');
      expect(ownFolderName('..')).toBe('repository');
      const root = '/home/user/.local/share/lotsman/worktrees';
      const title = (cwd: string) => folderTitle(cwd, '/home/user', root);
      expect(title(`${root}/ab12cd/example`)).toBe('example · ab12cd');
      expect(title(`${root}/ab12cd/example/src`)).toBe('example/src · ab12cd');
      expect(title(`${root}/other/example`)).toBe('~/.local/share/lotsman/worktrees/other/example');
      expect(title('/home/user/example')).toBe('~/example');
      expect(folderTitle(`${root}/ab12cd/example`, '/home/user', null)).toContain('worktrees/ab12cd');
    });

    await it('tells the agent, and keeps what it has to hear in the record', async () => {
      const news = { how: 'own', branch: 'lotsman/ab12cd', checkout: '/work/example' } as const;
      expect(cleanFolderNews(JSON.parse(JSON.stringify(news)))).toStrictEqual(news);
      expect(cleanFolderNews({ how: 'own', branch: 'a' })).toBe(null);
      const note = folderNote('/data/ab12cd/example', news);
      for (const part of ['/data/ab12cd/example', 'git worktree', 'lotsman/ab12cd', '/work/example'])
        expect(note).toContain(part);
    });

    await it('is remembered for the repository, not for all', async () => {
      const parsed = (raw: string): Settings => {
        const read = parseSettings(raw);
        if (!('settings' in read)) throw new Error(read.problem);
        return read.settings;
      };
      const none = parsed('{"version":1}');
      const on = withOwnFolder(none, '/a/.git', true);
      expect(wantsOwnFolder(on, '/a/.git')).toBe(true);
      expect(wantsOwnFolder(on, '/b/.git')).toBe(false);
      expect(parsed(JSON.stringify(on)).ownFolders).toStrictEqual(['/a/.git']);
      expect('ownFolders' in withOwnFolder(on, '/a/.git', false)).toBe(false);
    });

    await it('is in the data directory, and in a Flatpak in the one the host has', async () => {
      const env = { XDG_DATA_HOME: '/data' };
      expect(ownFoldersRoot(env, 'lotsman', false)).toBe('/data/lotsman/worktrees');
      expect(ownFoldersRoot(env, 'lotsman-devel', true)).toMatch(
        /\/\.local\/share\/lotsman-devel\/worktrees$/,
      );
      expect(ownFoldersRoot({ LOTSMAN_DATA_DIR: '/x' }, 'lotsman', true)).toBe('/x/worktrees');
    });
  });

  if (process.platform !== 'linux') return;

  /** A repository `main` with a remote, and Lotsman's own place beside it. */
  const bench = async (
    script: string,
    run: (at: {
      root: string;
      main: string;
      folders: OwnFolders;
      log: string[];
      git: (...args: string[]) => Promise<string>;
      clock: { now: number };
    }) => Promise<void>,
  ): Promise<void> =>
    withFolder(async (root) => {
      await sh(
        root,
        `${REPOSITORY}\nmkdir main/part; echo x > main/part/x; merged_main() { commit main "$1"; git -C main push -q origin main; }; merged_main part\n${script}`,
      );
      const main = join(root, 'main');
      const log: string[] = [];
      const clock = { now: Date.now() };
      await run({
        root,
        main,
        log,
        clock,
        folders: new OwnFolders({
          root: join(root, 'data', 'worktrees'),
          log: (line) => log.push(line),
          now: () => clock.now,
        }),
        git: async (...args) =>
          (await runQuietly(['git', '-C', main, ...args], { limitMs: 20_000 })).stdout.trim(),
      });
    });
  /** Nothing is left: no folder, no note, no worktree git knows of. */
  const nothingLeft = async (root: string, git: (...args: string[]) => Promise<string>): Promise<void> => {
    const list = (path: string) => (existsSync(path) ? readdirSync(path) : []);
    expect(list(join(root, 'data', 'worktrees'))).toStrictEqual([]);
    expect(list(join(root, 'data', 'worktrees.d'))).toStrictEqual([]);
    expect((await git('worktree', 'list')).split('\n').length).toBe(1);
  };

  await describe('own folders: real repositories', async () => {
    await it('git is asked from a folder that is always there, not from where Lotsman was started', async () => {
      expect((await runQuietly(['pwd'], { limitMs: 5000 })).stdout).toBe('/\n');
    });

    await it('knows where git’s names for branches end', async () => {
      for (const name of NAMES) {
        const { code } = await runQuietly(['git', 'check-ref-format', '--branch', name], { limitMs: 5000 });
        expect(`${name}: ${isBranchName(name)}`).toBe(`${name}: ${code === 0}`);
      }
    });

    await it('starts from what was last fetched, and only in a repository with a commit', async () => {
      await bench(`echo mine > main/mine; commit main mine
        git init -q -b trunk alone; git -C alone config init.defaultBranch trunk; echo x > alone/x; commit alone x
        git init -q empty; mkdir plain new; mkdir main/later; echo x > main/later/x`, async ({
        root,
        main,
        folders,
        git,
      }) => {
        const offer = (await folders.look(main))!;
        expect(offer.from).toBe('main');
        expect(offer.start).toBe(await git('rev-parse', 'origin/main'));
        expect(offer.start === (await git('rev-parse', 'main'))).toBe(false);
        expect(Math.abs(offer.fetchedAt! - Date.now()) < 120_000).toBe(true);
        expect((await folders.look(join(main, 'part')))!.subfolder).toBe('part');
        // A folder that the start does not have yet: the chat would begin where nothing is.
        expect(await folders.look(join(main, 'later'))).toBe(null);
        expect(await folders.look(join(main, '.git'))).toBe(null);
        expect(await folders.look(join(root, 'empty'))).toBe(null);
        expect(await folders.look(join(root, 'gone'))).toBe(null);
        const alone = (await folders.look(join(root, 'alone')))!;
        expect([alone.from, alone.fetchedAt]).toStrictEqual(['trunk', null]);
        // The last fetch counts, not the last time something new came.
        await sh(
          root,
          `touch -d '3 days ago' main/.git/logs/refs/remotes/origin/*; rm -f main/.git/FETCH_HEAD`,
        );
        const old = (await folders.look(main))!.fetchedAt!;
        expect(Math.round((Date.now() - old) / 86_400_000)).toBe(3);
        await git('fetch', '-q', 'origin');
        expect(Date.now() - (await folders.look(main))!.fetchedAt! < 120_000).toBe(true);
      });
    });

    await it('makes one, writes down whose it is, and proves it later', async () => {
      await bench(`printf '#!/bin/sh\\necho ran > "$ROOT/hook"\\n' > main/.git/hooks/post-checkout; chmod +x main/.git/hooks/post-checkout
        echo changed > main/one; echo new > main/new`, async ({ root, main, folders, git }) => {
        const made = await folders.make(join(main, 'part'), { branch: null }, never);
        const [id] = folders.ids();
        const path = join(folders.root, id!, 'main');
        expect(made.cwd).toBe(join(path, 'part'));
        expect(made.news).toStrictEqual({ how: 'own', branch: `lotsman/${id}`, checkout: main });
        expect(readFileSync(join(path, 'one'), 'utf8')).toBe('one\n');
        expect(existsSync(join(path, 'new'))).toBe(false);
        expect(readFileSync(join(main, 'one'), 'utf8')).toBe('changed\n');
        expect(existsSync(join(root, 'hook'))).toBe(false);
        // No upstream: `git push` must not go to the branch it started from.
        expect(await git('config', '--get-regexp', '^branch\\.lotsman')).toBe('');
        expect(await git('worktree', 'list', '--porcelain')).toContain('locked made by Lotsman');
        const file = join(root, 'data', 'worktrees.d', `${id}.json`);
        expect((statSync(file).mode & 0o777).toString(8)).toBe('600');

        expect(folders.note(id!)!.sessions).toStrictEqual([]);
        made.keepFor('ses_1');
        folders.joinAs('ses_1', 'ses_2');
        folders.joinAs('ses_other', 'ses_3');
        expect(folders.note(id!)!.sessions).toStrictEqual(['ses_1', 'ses_2']);
        expect([...(await folders.proven()).keys()]).toStrictEqual([path]);

        // The same path and another worktree: somebody made it again.
        await git('worktree', 'remove', '--force', '--force', path);
        await git('worktree', 'add', '-q', path, `lotsman/${id}`);
        expect((await folders.proven()).size).toBe(0);
      });
    });

    await it('takes the name that was given, and leaves nothing where it cannot', async () => {
      await bench('git -C main branch taken; git -C main branch way/on', async ({
        root,
        main,
        folders,
        git,
      }) => {
        const before = await git('for-each-ref');
        const tried = (branch: string) => problemOf(folders.make(main, { branch }, never));
        for (const name of ['taken', 'taken/x', 'way'])
          expect(await tried(name)).toContain('already is a branch');
        for (const name of ['a b', '-x', 'a\nb', '@', '@{-1}'])
          expect(await tried(name)).toContain('does not take');
        expect(await problemOf(folders.make(join(root, 'data'), { branch: null }, never))).toContain(
          'finds no repository',
        );
        expect(await git('for-each-ref')).toBe(before);
        await nothingLeft(root, git);

        const made = await folders.make(main, { branch: 'feat/own' }, never);
        expect(made.news).toStrictEqual({ how: 'own', branch: 'feat/own', checkout: main });
        await made.discard();
        expect(await git('for-each-ref')).toBe(before);
        await nothingLeft(root, git);
      });
    });

    await it('starts from what it is told: a branch, one of a remote, a tag, a commit, HEAD', async () => {
      await bench(`git -C main tag v1; git -C main checkout -q -b side; echo side > main/side; commit main side
        git -C main push -q origin side; git -C main checkout -q -b mine; echo mine > main/mine; commit main mine`, async ({
        main,
        folders,
        git,
      }) => {
        const from = async (name: string) => (await folders.look(main, name))?.start ?? null;
        const [side, mine, first] = await Promise.all([
          git('rev-parse', 'side'),
          git('rev-parse', 'mine'),
          git('rev-parse', 'main'),
        ]);
        expect(await from('side')).toBe(side!);
        expect((await folders.look(main, 'origin/side'))!.fetchedAt === null).toBe(false);
        expect(await from('v1')).toBe(first!);
        expect(await from('HEAD')).toBe(mine!);
        expect(await from(mine!.slice(0, 10))).toBe(mine!);
        for (const none of ['gone', 'abcdef0', 'HEAD~1', 'a\nb']) expect(await from(none)).toBe(null);

        const check = async (wish: OwnFolderWish) => {
          const said = await folders.check(main, wish);
          return 'why' in said ? said.why : 'fine';
        };
        expect(await check({ branch: 'mine/x' })).toBe('taken');
        expect(await check({ branch: 'new', from: 'gone' })).toBe('from');
        expect(await check({ branch: 'new', common: '/elsewhere/.git' })).toBe('no-repository');
        expect(await check({ branch: 'new', common: join(main, '.git') })).toBe('fine');
        const made = await folders.make(main, { branch: 'new', from: 'side' }, never);
        expect(existsSync(join(made.cwd, 'side'))).toBe(true);
        expect(existsSync(join(made.cwd, 'mine'))).toBe(false);
      });
    });

    await it('leaves nothing when git fails or the person stops it', async () => {
      await bench(`echo '*.big filter=slow' > main/.gitattributes; echo x > main/a.big; merged_main big
        git -C main config filter.slow.required true; git -C main config filter.slow.smudge 'exit 3'`, async ({
        root,
        main,
        folders,
        git,
      }) => {
        const before = await git('for-each-ref');
        expect(await problemOf(folders.make(main, { branch: null }, never))).toContain('could not be made: ');
        expect(await git('for-each-ref')).toBe(before);
        await nothingLeft(root, git);

        await git('config', 'filter.slow.smudge', 'sleep 20; cat');
        const stop = new AbortController();
        const begun = Date.now();
        setTimeout(() => stop.abort(), 700);
        expect((await problemOf(folders.make(main, { branch: 'feat/x' }, stop.signal))) === '').toBe(false);
        expect(Date.now() - begun < 6000).toBe(true);
        expect(await git('for-each-ref')).toBe(before);
        await nothingLeft(root, git);
      });
    });

    /** Make one and write down what a crash would have left of its note. */
    const cutOff = async (
      { root, main, folders }: { root: string; main: string; folders: OwnFolders },
      state: 'making' | 'made',
      branch: string | null,
    ) => {
      const made = await folders.make(main, { branch }, never);
      const id = made.cwd.split('/').at(-2)!;
      const file = join(root, 'data', 'worktrees.d', `${id}.json`);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state }));
      return { id, path: made.cwd, made };
    };
    const branchesOf = async (git: (...args: string[]) => Promise<string>): Promise<string[]> =>
      (await git('for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').sort();

    await it('tidies what a crash left, ten minutes later', async () => {
      await bench('git -C main worktree add -q "$ROOT/mine" -b mine', async (at) => {
        const { root, folders, git, clock } = at;
        const half = await cutOff(at, 'making', null);
        const named = await cutOff(at, 'making', 'feat/named');
        const unused = await cutOff(at, 'made', null);
        // Cut off in the middle of the checkout: git calls all of it changed.
        const dir = (await sh(half.path, 'git rev-parse --absolute-git-dir')).trim();
        await sh(dir, 'rm index lotsman');
        // A note whose folder never came about, and one that is no note at all.
        const lost = {
          ...folders.note(half.id)!,
          path: join(folders.root, 'zz00zz', 'main'),
          branch: 'lotsman/zz00zz',
        };
        writeFileSync(join(root, 'data', 'worktrees.d', 'zz00zz.json'), JSON.stringify(lost));
        writeFileSync(join(root, 'data', 'worktrees.d', 'yy00yy.json'), '{');

        await folders.tidy([]);
        expect(folders.ids().length).toBe(5);
        clock.now += UNUSED_MS + 60_000;
        await folders.tidy([]);
        expect(folders.ids()).toStrictEqual(['yy00yy']);
        for (const { path } of [half, named, unused]) expect(existsSync(path)).toBe(false);
        expect(existsSync(join(root, 'mine', 'one'))).toBe(true);
        // Nobody wrote down that Lotsman got as far as making this one, so it could be the person's.
        expect(await branchesOf(git)).toStrictEqual(['feat/named', 'main', 'mine']);
      });
    });

    await it('takes no note that names a folder elsewhere', async () => {
      await bench('mkdir -p "$ROOT/else"', async (at) => {
        const { root, folders, clock } = at;
        const real = await cutOff(at, 'making', null);
        const own = folders.note(real.id)!;
        const file = (id: string) => join(root, 'data', 'worktrees.d', `${id}.json`);
        const named = (id: string, path: string) => {
          mkdirSync(join(path), { recursive: true });
          writeFileSync(join(path, 'words'), 'somebody wrote this');
          writeFileSync(file(id), JSON.stringify({ ...own, path, branch: `lotsman/${id}` }));
        };
        // The same six characters above it, as another Lotsman or a person may have them.
        named('aa00aa', join(root, 'else', 'aa00aa', 'main'));
        named('bb00bb', join(folders.root, 'bb00bb', 'main', 'deeper'));
        named('cc00cc', join(folders.root, 'cc00cc'));
        named('dd00dd', join(folders.root, 'other0', 'main'));
        named('ee00ee', `${folders.root}/ee00ee/../../../else/ee00ee`);
        for (const id of ['aa00aa', 'bb00bb', 'cc00cc', 'dd00dd', 'ee00ee'])
          expect(folders.note(id)).toBe(null);
        // The right path, with a link on the way out of it.
        mkdirSync(join(root, 'else', 'far', 'main'), { recursive: true });
        writeFileSync(join(root, 'else', 'far', 'main', 'words'), 'somebody wrote this');
        symlinkSync(join(root, 'else', 'far'), join(folders.root, 'ff00ff'));
        writeFileSync(
          file('ff00ff'),
          JSON.stringify({ ...own, path: join(folders.root, 'ff00ff', 'main'), branch: 'lotsman/ff00ff' }),
        );

        clock.now += UNUSED_MS + 60_000;
        await folders.tidy([]);
        for (const path of ['aa00aa/main', 'ee00ee', 'far/main'])
          expect(existsSync(join(root, 'else', path, 'words'))).toBe(true);
        for (const path of ['bb00bb/main/deeper', 'cc00cc', 'other0/main'])
          expect(existsSync(join(folders.root, path, 'words'))).toBe(true);
        // The one that is where it says went as always.
        expect(existsSync(real.path)).toBe(false);
        expect(folders.note(real.id)).toBe(null);
      });
    });

    await it('the host tidies at its start, and once more what was too young to tell', async () => {
      await bench('', async (at) => {
        const { root, folders, log, clock } = at;
        const old = await cutOff(at, 'making', null);
        const file = join(root, 'data', 'worktrees.d', `${old.id}.json`);
        writeFileSync(file, JSON.stringify({ ...folders.note(old.id)!, madeAt: 1 }));
        const young = await cutOff(at, 'making', null);
        let asked = 0;
        const cwds = () => ((asked += 1), []);
        const tidier = tidyOwnFolders(folders, cwds, (line) => log.push(line), 1500);
        const gone = async (path: string) => {
          for (let n = 0; n < 200 && existsSync(path); n++) await new Promise((r) => setTimeout(r, 20));
          return !existsSync(path);
        };
        expect(await gone(old.path)).toBe(true);
        expect(existsSync(young.path)).toBe(true);
        // Begun after the start, so it is the business of the chat that has it, however long that takes.
        const later = await cutOff(at, 'made', null);
        clock.now += UNUSED_MS + 60_000;
        expect(await gone(young.path)).toBe(true);
        expect(existsSync(later.path)).toBe(true);
        tidier.close();
        expect([asked, log.length]).toStrictEqual([2, 0]);
        await later.made.discard();
        // Nothing left, nothing read.
        tidyOwnFolders(folders, cwds, (line) => log.push(line), 1).close();
        expect(asked).toBe(2);
      });
    });

    await it('tidies nothing that a chat has or that somebody wrote in', async () => {
      await bench('', async (at) => {
        const { folders, git, clock } = at;
        const dirty = await cutOff(at, 'made', null);
        writeFileSync(join(dirty.path, 'words'), 'somebody wrote this');
        const used = await cutOff(at, 'made', null);
        used.made.keepFor('ses_1');
        const unheard = await cutOff(at, 'made', null);
        clock.now += UNUSED_MS + 60_000;
        // The session's record names the folder, and the note never heard of it.
        await folders.tidy([join(unheard.path, 'part')]);
        const left = [dirty, used, unheard];
        expect(folders.ids().sort()).toStrictEqual(left.map(({ id }) => id).sort());
        for (const { path } of left) expect(existsSync(join(path, 'one'))).toBe(true);
        expect(await branchesOf(git)).toStrictEqual(
          ['main', ...left.map(({ id }) => `lotsman/${id}`)].sort(),
        );
        expect((await git('worktree', 'list', '--porcelain')).split('locked made by Lotsman').length).toBe(4);
      });
    });

    const lookAt = async (folders: OwnFolders) =>
      (await lookAtWorktrees({ sessions: [], own: folders })).worktrees;

    await it('Disk Use shows it as Lotsman’s', async () => {
      await bench('', async ({ main, folders }) => {
        const made = await folders.make(main, { branch: null }, never);
        made.keepFor('ses_1');
        // No session names the repository any more; the note still does.
        const [shown, ...more] = await lookAt(folders);
        expect([shown!.path, shown!.own, more.length]).toStrictEqual([made.cwd, true, 0]);
        expect(keptBecause(shown!, Date.now())).toStrictEqual(['locked', 'recent']);
        // Somebody else's lock on somebody else's worktree still counts.
        expect(
          (await lookAtWorktrees({ sessions: [{ id: 'a', cwd: main, goesOn: false }] })).worktrees.map(
            (one) => keptBecause(one, Date.now()),
          ),
        ).toStrictEqual([['locked', 'recent']]);
      });
    });

    await it('the way worktrees of others go is none for it', async () => {
      await bench('', async ({ root, main, folders }) => {
        const made = await folders.make(main, { branch: null }, never);
        made.keepFor('ses_1');
        await sh(root, `quiet "${made.cwd}"`);
        const [shown] = await lookAt(folders);
        expect(keptBecause(shown!, Date.now())).toStrictEqual(['locked']);
        expect(
          await removeWorktree(shown!, () => [{ id: 'ses_1', cwd: made.cwd, goesOn: false }]),
        ).toStrictEqual({ removed: false, because: ['locked'] });
        expect(existsSync(made.cwd)).toBe(true);
      });
    });

    await it('works for a submodule and with relative links', async () => {
      await bench(`git init -q -b main hub; git -C hub -c protocol.file.allow=always submodule --quiet add "$ROOT/origin.git" parts/part
        commit hub hub; git -C hub/parts/part config worktree.useRelativePaths true`, async ({
        root,
        folders,
      }) => {
        const part = join(root, 'hub', 'parts', 'part');
        const made = await folders.make(part, { branch: null }, never);
        expect(basename(made.cwd)).toBe('part');
        expect(made.news).toStrictEqual({
          how: 'own',
          branch: `lotsman/${folders.ids()[0]}`,
          checkout: part,
        });
        expect(readFileSync(join(made.cwd, 'one'), 'utf8')).toBe('one\n');
        expect([...(await folders.proven()).keys()]).toStrictEqual([made.cwd]);
        mkdirSync(join(made.cwd, 'empty'));
        await made.discard();
        expect(folders.ids()).toStrictEqual([]);
      });
    });

    await it('is a tree of its own where the shared settings of a submodule name another one', async () => {
      await bench(`git init -q -b main hub; git -C hub -c protocol.file.allow=always submodule --quiet add "$ROOT/origin.git" parts/part
        commit hub hub; git -C hub/parts/part config extensions.worktreeConfig true`, async ({
        root,
        folders,
      }) => {
        const part = join(root, 'hub', 'parts', 'part');
        const made = await folders.make(part, { branch: null }, never);
        const look = 'git rev-parse --show-toplevel; git status --porcelain';
        expect(await sh(root, `cd "${made.cwd}"; ${look}`)).toBe(`${made.cwd}\n`);
        expect(await sh(root, `cd "${part}"; ${look}`)).toBe(`${part}\n`);
        await made.discard();
        expect(folders.ids()).toStrictEqual([]);
      });
    });
  });
};
