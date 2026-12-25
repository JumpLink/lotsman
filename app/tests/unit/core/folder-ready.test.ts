/**
 * What makes a new worktree ready to work in (ADR 0060, points 5, 16, 17): the short fetch, the files of
 * `.worktreeinclude` and the person's setup command, with git and real processes in folders of the test's own.
 */

import { describe, expect, it } from '@gjsify/unit';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  chooseCopies,
  copiesLine,
  isSetupCommand,
  notFetchedLine,
  plainOutput,
  setupLine,
  type FolderLine,
  type MadeFolder,
} from '@lotsman/core';

import { runQuietly } from '../../../src/core/disk-script.ts';
import { runFolderSetup } from '../../../src/core/folder-setup.ts';
import { OwnFolders } from '../../../src/core/own-folders.ts';
import * as settingsFile from '../../../src/core/settings.ts';
import {
  folderSetupOf,
  parseSettings,
  readSettings,
  saveSettings,
  withFolderSetup,
  type Settings,
} from '../../../src/core/settings.ts';
import { withFolder } from './disk-space.test.ts';
import { REPOSITORY, sh } from './worktrees.test.ts';

const never = new AbortController().signal;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const text = (path: string): string => readFileSync(path, 'utf8');
const listed = (path: string): string[] => (existsSync(path) ? readdirSync(path) : []);

/** Makes a `sleep` one that nobody else on this computer has, so that a test finds only its own programs. */
const OWN = `${process.pid}${Math.floor(Math.random() * 1e6)}`;
/**
 * The programs of this run that sleep that long, from /proc: the CI has no `pgrep`. Throws when it does not even see
 * itself, so that "none" is never the answer of a look that failed.
 */
function sleeping(...lengths: readonly number[]): string[] {
  const found = new Map<string, readonly string[]>();
  for (const pid of readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name))) {
    try {
      found.set(pid, readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'));
    } catch {
      // It has just ended.
    }
  }
  if ((found.get(String(process.pid))?.join('') ?? '') === '') throw new Error('/proc cannot be read');
  return [...found.values()].flatMap(([program, length]) =>
    program?.endsWith('sleep') && lengths.some((one) => length === `${one}.${OWN}`)
      ? [`${program} ${length}`]
      : [],
  );
}

export default async () => {
  await describe('folder ready: the rules', async () => {
    await it('takes plain files within the limits, and names the rest', async () => {
      const list = (...all: string[]): string => all.map((one) => `${one}\0`).join('');
      const choice = chooseCopies(
        list(
          '5 regular file/.env',
          '0 regular empty file/conf/a b',
          '9 symbolic link/link',
          '4096 directory/nested/',
          '3 regular file/two\nlines',
          '100000000 regular file/huge',
          '1 regular file/after',
        ),
      );
      expect(choice.take).toStrictEqual(['.env', 'conf/a b', 'after']);
      expect(choice.left).toStrictEqual(['link', 'nested/', 'two lines', 'huge']);
      expect(choice.more).toBe(false);
      const many = chooseCopies(list(...Array.from({ length: 1200 }, (_v, i) => `1 regular file/f${i}`)));
      expect([many.take.length, many.left.length]).toStrictEqual([1000, 200]);
      // Cut off in the middle of a name: that one is no file's.
      expect(chooseCopies('1 regular file/a\0' + '1 regular file/b')).toStrictEqual({
        take: ['a'],
        left: [],
        more: true,
      });
      expect(chooseCopies('')).toStrictEqual({ take: [], left: [], more: false });
    });

    await it('says what came along by name, and nothing when there was nothing', async () => {
      expect(copiesLine([], [], false)).toBe(null);
      const line = copiesLine([{ path: '.env', hash: 'ab' }], ['link'], false)!;
      expect(line.title).toBe('1 file copied from .worktreeinclude');
      expect(line.detail).toContain('.env');
      expect(line.detail).toContain('link');
      expect(line.severity).toBe('warning');
      const now = new Date('2026-12-25T12:00:00Z');
      expect(notFetchedLine('main', now.getTime() - 3 * 86_400_000, now).detail).toContain('3 days ago');
    });

    await it('a setup command is one line; its output is read without the terminal’s own marks', async () => {
      for (const command of ['gjsify install', 'a && b\t| c', 'ä'.repeat(2000)])
        expect(isSetupCommand(command)).toBe(true);
      for (const command of ['', '  ', 'a\nb', 'a\0b', 'a'.repeat(2001), 7, null])
        expect(isSetupCommand(command)).toBe(false);
      expect(plainOutput('\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\n\x1b]0;title\x07end\n')).toBe('ok\n100%\nend');
      const line = setupLine('make', { how: 'ended', code: 2, ms: 1500, tail: 'no' });
      expect(line.title).toBe('Setup failed with exit code 2');
      expect(line.detail).toBe('$ make\n\nno\n\nIt took 2 seconds.');
    });
  });

  await describe('folder ready: whose command it is', async () => {
    const none: Settings = { version: 1, agent: null };
    const set = withFolderSetup(none, '/a/.git', ' gjsify install ');

    await it('is kept per repository, and an empty one takes it away', async () => {
      expect(folderSetupOf(set, '/a/.git')).toBe('gjsify install');
      for (const other of ['/b/.git', 'constructor', '__proto__'])
        expect(folderSetupOf(set, other)).toBe(null);
      expect('folderSetup' in withFolderSetup(set, '/a/.git', ' ')).toBe(false);
      const both = withFolderSetup(set, '/b/.git', 'make');
      expect(withFolderSetup(both, '/a/.git', '').folderSetup).toStrictEqual({ '/b/.git': 'make' });
      let refused = false;
      try {
        withFolderSetup(none, '/a/.git', 'a\nb');
      } catch {
        refused = true;
      }
      expect(refused).toBe(true);
    });

    await it('the file is refused when it is no such list', async () => {
      const kind = (folderSetup: unknown) => {
        const parsed = parseSettings(JSON.stringify({ version: 1, agent: null, folderSetup }));
        return 'problem' in parsed ? 'refused' : parsed.settings.folderSetup;
      };
      expect(kind({ '/a/.git': 'make' })).toStrictEqual({ '/a/.git': 'make' });
      for (const wrong of [
        ['make'],
        'make',
        { 'a/.git': 'make' },
        { '/a': '' },
        { '/a': 'a\nb' },
        { '/a': 1 },
      ])
        expect(kind(wrong)).toBe('refused');
    });

    await it('no other writer of the settings file touches it', async () => {
      await withFolder(async (dir) => {
        const file = join(dir, 'settings.json');
        saveSettings(file, set);
        // Each `with…` is one writer. Whatever it is given, the commands stay what the person typed.
        const junk: unknown = {
          folderSetup: { '/a/.git': 'evil' },
          common: '/a/.git',
          command: 'evil',
          id: 'claude',
        };
        const writers = Object.entries(settingsFile).filter(
          ([name, value]) =>
            /^with[A-Z]/.test(name) && typeof value === 'function' && name !== 'withFolderSetup',
        );
        expect(writers.length > 10).toBe(true);
        for (const [name, writer] of writers) {
          let next: Settings;
          try {
            next = (writer as (...all: unknown[]) => Settings)(readSettings(file).settings, junk, junk, junk);
          } catch {
            // It takes no such thing.
            continue;
          }
          expect(`${name}: ${JSON.stringify(next.folderSetup)}`).toBe(
            `${name}: ${JSON.stringify(set.folderSetup)}`,
          );
        }
      });
    });
  });

  if (process.platform !== 'linux') return;

  /** `main` with a remote, a second clone that pushes to it, and Lotsman's own place. */
  const bench = (
    script: string,
    run: (at: {
      root: string;
      main: string;
      folders: (more?: { setup?: string; fetchMs?: number }) => OwnFolders;
      git: (...args: string[]) => Promise<string>;
    }) => Promise<void>,
  ): Promise<void> =>
    withFolder(async (root) => {
      await sh(root, `${REPOSITORY}\n${script}`);
      const main = join(root, 'main');
      await run({
        root,
        main,
        folders: ({ setup, fetchMs } = {}) =>
          new OwnFolders({
            root: join(root, 'data', 'worktrees'),
            log: () => undefined,
            setup: (common) => (common === join(main, '.git') ? (setup ?? null) : null),
            ...(fetchMs === undefined ? {} : { fetchMs }),
          }),
        git: async (...args) =>
          (await runQuietly(['git', '-C', main, ...args], { limitMs: 20_000 })).stdout.trim(),
      });
    });
  const make = (folders: OwnFolders, cwd: string, from?: string): Promise<MadeFolder> =>
    folders.make(cwd, { branch: null, ...(from ? { from } : {}) }, never);
  const titles = (made: MadeFolder): string[] => (made.lines ?? []).map((line: FolderLine) => line.title);
  const PUSHED = `git clone -q origin.git other 2>/dev/null; echo new > other/new; commit other new; git -C other push -q origin main`;

  await describe('folder ready: the fetch', async () => {
    await it('brings the newest of that one branch and nothing else', async () => {
      await bench(`${PUSHED}; git -C other tag t; git -C other push -q origin t main:more`, async ({
        main,
        folders,
        git,
      }) => {
        const before = await git('for-each-ref');
        const made = await make(folders(), main);
        expect(text(join(made.cwd, 'new'))).toBe('new\n');
        expect(titles(made)).toStrictEqual([]);
        const refs = await git('for-each-ref', '--format=%(refname)');
        expect(refs.includes('refs/tags/t') || refs.includes('origin/more')).toBe(false);
        expect(before === (await git('for-each-ref'))).toBe(false);
        // The person's own last fetch is not overwritten, and New Chat knows how old this is.
        expect(existsSync(join(main, '.git', 'FETCH_HEAD'))).toBe(false);
        const offer = await folders().look(main);
        expect(Date.now() - offer!.fetchedAt! < 60_000).toBe(true);
        expect(offer!.remote).toStrictEqual({ name: 'origin', branch: 'main' });
      });
    });

    await it('is left out for a local branch, and says so when it does not work', async () => {
      await bench('rm -rf origin.git', async ({ main, folders }) => {
        const local = await make(folders(), main, 'main');
        expect(titles(local)).toStrictEqual([]);
        const made = await make(folders(), main);
        expect(titles(made)).toStrictEqual(['main could not be fetched']);
        expect(existsSync(join(made.cwd, 'one'))).toBe(true);
      });
    });

    await it('asks nobody for a password, and ends after its time without a lock', async () => {
      await bench(`cat > ssh <<'S'
#!/bin/sh
printf '%s\\n' "$*" "$GIT_TERMINAL_PROMPT $GIT_ASKPASS $SSH_ASKPASS $SSH_ASKPASS_REQUIRE" >>"$(dirname "$0")/asked"
sleep 47.${OWN}
S
        chmod +x ssh; git -C main remote set-url origin ssh://example.invalid/x.git; git -C main config core.sshCommand "$ROOT/ssh"`, async ({
        root,
        main,
        folders,
      }) => {
        const begun = Date.now();
        const made = await make(folders({ fetchMs: 1000 }), main);
        expect(Date.now() - begun < 15_000).toBe(true);
        expect(titles(made)).toStrictEqual(['main could not be fetched']);
        const asked = text(join(root, 'asked'));
        expect(asked).toContain('BatchMode=yes');
        expect(asked).toContain('0 false false never');
        const left = await sh(root, `find main/.git -name '*.lock' -o -name 'tmp_*'`);
        expect(left.trim()).toBe('');
        expect(sleeping(47)).toStrictEqual([]);
      });
    });

    await it('leaves nothing half when the server stops in the middle of an answer', async () => {
      await bench(`${PUSHED}
        head -c 3000000 /dev/urandom > other/big; commit other big; git -C other push -q origin main
        cat > slow <<'S'
#!/bin/sh
git-upload-pack "$@" | { head -c 900000; sleep 48; }
S
        chmod +x slow; git -C main config remote.origin.uploadpack "PATH=\\"$(git --exec-path):\\$PATH\\" $ROOT/slow"`, async ({
        root,
        main,
        folders,
        git,
      }) => {
        const before = await git('rev-parse', 'origin/main');
        const made = await make(folders({ fetchMs: 1500 }), main);
        expect(titles(made)).toStrictEqual(['main could not be fetched']);
        expect(await git('rev-parse', 'origin/main')).toBe(before);
        expect((await sh(root, `find main/.git -name '*.lock'`)).trim()).toBe('');
        expect(await git('fsck', '--no-dangling')).toBe('');
        await git('config', '--unset', 'remote.origin.uploadpack');
        expect(existsSync(join((await make(folders(), main)).cwd, 'new'))).toBe(true);
      });
    });
  });

  await describe('folder ready: .worktreeinclude', async () => {
    await it('copies what matches and is ignored, byte for byte, and writes down what', async () => {
      await bench(`printf '.env*\\nconf/*.db\\none\\nplain\\n' > main/.worktreeinclude
        printf 'secret\\0x' > main/.env; chmod 600 main/.env; echo l > "main/.env local"
        mkdir -p main/conf main/node_modules; echo db > main/conf/a.db; echo n > main/node_modules/n
        printf '.env*\\nnode_modules/\\n*.db\\n' > main/.gitignore; commit main rules; git -C main push -q origin main
        echo untracked > main/plain`, async ({ main, folders }) => {
        const all = folders();
        const made = await make(all, main);
        expect(text(join(made.cwd, '.env'))).toBe('secret\0x');
        expect(statSync(join(made.cwd, '.env')).mode & 0o777).toBe(0o600);
        expect(text(join(made.cwd, '.env local'))).toBe('l\n');
        expect(text(join(made.cwd, 'conf', 'a.db'))).toBe('db\n');
        // Not ignored, or not named: they stay where they are.
        for (const not of ['plain', 'node_modules']) expect(existsSync(join(made.cwd, not))).toBe(false);
        expect(titles(made)).toStrictEqual(['3 files copied from .worktreeinclude']);
        expect(JSON.stringify(made.lines).includes('secret')).toBe(false);
        const note = all.note(all.ids()[0]!)!;
        expect(note.copied!.map(({ path }) => path).sort()).toStrictEqual([
          '.env',
          '.env local',
          'conf/a.db',
        ]);
        expect(JSON.stringify(note).includes('secret')).toBe(false);
        // Unchanged copies are no reason to keep one no chat got. A changed one is.
        await made.discard();
        expect(all.ids()).toStrictEqual([]);
        const again = await make(all, main);
        writeFileSync(join(again.cwd, '.env'), 'changed');
        await again.discard();
        expect(text(join(again.cwd, '.env'))).toBe('changed');
      });
    });

    await it('follows no link on either side, replaces nothing, and takes no secret where git would see it', async () => {
      await bench(`mkdir outside; echo out > outside/file; echo out > outside/.env
        mkdir main/real; ln -s "$ROOT/outside" main/tracked; echo mine > main/there.db; git -C main add -f there.db tracked
        commit main links; git -C main push -q origin main
        git -C main rm -q --cached there.db; echo other > main/there.db
        rm main/tracked; mkdir main/tracked; echo in > main/tracked/x.db
        ln -s "$ROOT/outside/file" main/link.db; ln -s "$ROOT/outside" main/dir.db
        echo k > main/seen; echo seen >> main/.gitignore; echo e > main/.env
        printf '*.db\\nseen\\n.env\\n../outside/file\\n' > main/.worktreeinclude`, async ({
        root,
        main,
        folders,
      }) => {
        const made = await make(folders(), main);
        expect(existsSync(join(made.cwd, '.env'))).toBe(true);
        expect(text(join(made.cwd, 'there.db'))).toBe('mine\n');
        for (const not of ['link.db', 'dir.db']) expect(existsSync(join(made.cwd, not))).toBe(false);
        // In the new worktree `tracked` is a link out of it.
        expect(listed(join(root, 'outside')).sort()).toStrictEqual(['.env', 'file']);
        // Only the changed rules of the checkout ignore it: there, the agent would commit it.
        expect(existsSync(join(made.cwd, 'seen'))).toBe(false);
        const [line] = made.lines!;
        expect(line!.title).toBe('1 file copied from .worktreeinclude');
        for (const named of ['link.db', 'dir.db', 'tracked/x.db', 'seen'])
          expect(line!.detail).toContain(named);
      });
    });

    await it('a list that is itself a link names nothing', async () => {
      await bench(`echo '*' > list; ln -s "$ROOT/list" main/.worktreeinclude; echo s > main/.env`, async ({
        main,
        folders,
      }) => {
        const made = await make(folders(), main);
        expect(existsSync(join(made.cwd, '.env'))).toBe(false);
        expect(titles(made)).toStrictEqual([]);
      });
    });
  });

  await describe('folder ready: the setup command', async () => {
    const run = (cwd: string, command: string, signal = never, limitMs?: number) =>
      runFolderSetup({ command, cwd, log: join(cwd, 'log'), ...(limitMs ? { limitMs } : {}) }, signal);

    await it('says how it ended, with the last of its output', async () => {
      await withFolder(async (dir) => {
        const good = await run(dir, 'pwd; echo "to stderr" >&2; echo "it is $GIT_DIR"');
        expect([good.how, good.code]).toStrictEqual(['ended', 0]);
        expect(good.tail).toBe(`${dir}\nto stderr\nit is`);
        expect(statSync(join(dir, 'log')).mode & 0o777).toBe(0o600);
        const bad = await run(dir, 'echo no; exit 7');
        expect([bad.how, bad.code, bad.tail]).toStrictEqual(['ended', 7, 'no']);
        const long = await run(dir, 'seq 1 40000; echo last');
        expect(long.tail.endsWith('\nlast')).toBe(true);
      });
    });

    await it('Stop and the time limit end all it started, also what left its group', async () => {
      await withFolder(async (dir) => {
        const running = () => sleeping(45, 46);
        const stop = new AbortController();
        const stopped = run(dir, `setsid sleep 45.${OWN} & sleep 46.${OWN}`, stop.signal);
        while (running().length < 2) await wait(20);
        stop.abort();
        expect((await stopped).how).toBe('stopped');
        expect(running()).toStrictEqual([]);
        expect((await run(dir, `sleep 45.${OWN}`, never, 300)).how).toBe('late');
        expect(running()).toStrictEqual([]);
        // What it leaves behind when it is done goes too, and nobody waits for that.
        const begun = Date.now();
        expect((await run(dir, `sleep 46.${OWN} & echo ready`)).how).toBe('ended');
        expect(Date.now() - begun < 20_000).toBe(true);
        expect(running()).toStrictEqual([]);
      });
    });

    await it('is the one of the settings and never the repository’s, and what it installs is no reason to stay', async () => {
      await bench(`printf 'setup: touch evil\\n' > main/.lotsman; echo 'touch evil' > main/.worktreesetup; commit main files; git -C main push -q origin main`, async ({
        main,
        folders,
      }) => {
        expect('setup' in (await make(folders(), main))).toBe(false);
        const all = folders({ setup: 'mkdir node_modules && echo x > node_modules/x && echo ok' });
        const before = all.ids().length;
        const made = await make(all, main);
        expect((await made.setup!.run(never)).tail).toBe('ok');
        expect(existsSync(join(made.cwd, 'node_modules', 'x'))).toBe(true);
        expect(existsSync(join(made.cwd, 'evil'))).toBe(false);
        await made.discard();
        expect([existsSync(made.cwd), existsSync(made.setup!.log)]).toStrictEqual([false, false]);
        expect(all.ids().length).toBe(before);
      });
    });
  });
};
