/**
 * Old temporary files (ADR 0057 point 17): what is offered, what stays and why, and that a removal looks again.
 * Every test makes the folder it looks through; the clock is handed in, because the time the kernel notes for a
 * change cannot be set back.
 */

import { describe, expect, it } from '@gjsify/unit';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  OLD_REMOVE_SCRIPT,
  OLD_USE_SCRIPT,
  oldFamilies,
  oldKeptBecause,
  oldLeftFrom,
  oldLooksFrom,
  oldNamesFrom,
  oldUseFrom,
  type OldFile,
  type OldKept,
  type OldLook,
} from '@lotsman/core';

import { lookAtOldFiles, partsOf, removeOldFiles, type OldFilesLook } from '../../../src/core/old-files.ts';

const DAY = 24 * 60 * 60 * 1000;
const later = (): number => Date.now() + 2 * DAY;

/** Whatever else runs on the computer that runs the tests must not decide them. */
const told = (look: OldFilesLook): OldFilesLook =>
  look.blind.length === 0
    ? look
    : {
        ...look,
        files: look.files.map((one) => ({ ...one, because: one.because.filter((why) => why !== 'unknown') })),
      };

interface Place {
  readonly dir: string;
  readonly root: string;
  /** A folder with a file in it. */
  readonly folder: (name: string, file?: string) => string;
  readonly look: (folders?: readonly string[], now?: () => number) => Promise<OldFilesLook>;
  readonly why: (look: OldFilesLook) => Record<string, readonly OldKept[]>;
}

async function withPlace(run: (place: Place) => Promise<void>): Promise<void> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'old-')));
  const root = join(dir, 'root');
  mkdirSync(root);
  try {
    await run({
      dir,
      root,
      folder: (name, file = 'data.bin') => {
        mkdirSync(join(root, name), { recursive: true });
        writeFileSync(join(root, name, file), 'bytes');
        return join(root, name);
      },
      look: async (folders = [], now = later) => told(await lookAtOldFiles({ roots: [root], folders, now })),
      why: ({ files }) => Object.fromEntries(files.map(({ name, because }) => [name, because])),
    });
  } finally {
    spawnSync('chmod', ['-R', 'u+rwx', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}

const look = (more: Partial<OldLook> = {}): OldLook => ({
  name: 'left-over',
  kind: 'folder',
  bytes: 0,
  files: 1,
  changedAt: 1,
  byHand: 0,
  handNames: [],
  otherUser: false,
  otherDisk: false,
  socket: false,
  git: false,
  unclear: false,
  ...more,
});

const file = (name: string, more: Partial<OldFile> = {}): OldFile => ({
  ...look({ name }),
  root: '/t',
  because: [],
  ...more,
});

export default async () => {
  await describe('old temporary files — what is offered', async () => {
    await it('what is a day old and nobody’s any more; what people write by hand is counted', async () => {
      await withPlace(async ({ root, folder, look: lookNow, why }) => {
        folder('test-Ab12Cd');
        writeFileSync(join(root, 'plan.md'), 'words');
        folder('sketches', 'logo.svg');
        mkdirSync(join(root, 'built', 'node_modules', 'x'), { recursive: true });
        writeFileSync(join(root, 'built', 'node_modules', 'x', 'index.js'), 'code');
        symlinkSync('/etc', join(root, 'link'));
        const now = await lookNow();
        expect(why(now)).toStrictEqual({
          'test-Ab12Cd': [],
          'plan.md': [],
          sketches: [],
          built: [],
          link: [],
        });
        const byHand = now.files
          .filter((one) => one.byHand > 0)
          .map(({ name, handNames }) => [name, handNames]);
        expect(byHand.sort()).toStrictEqual([
          ['plan.md', ['plan.md']],
          ['sketches', ['logo.svg']],
        ]);
        expect(now.files.find(({ name }) => name === 'test-Ab12Cd')).toMatchObject({
          kind: 'folder',
          files: 1,
        });
        expect(now.more).toBe(false);
        // The same things today.
        const today = await lookNow([], Date.now);
        expect(today.files.every(({ because }) => because.join() === 'recent')).toBe(true);
      });
    });

    await it('the newest file inside counts, however deep', () => {
      expect(
        oldKeptBecause(look({ changedAt: 5 }), { used: false, inSession: false }, DAY + 5),
      ).toStrictEqual([]);
      expect(
        oldKeptBecause(look({ changedAt: 6 }), { used: false, inSession: false }, DAY + 5),
      ).toStrictEqual(['recent']);
      expect(
        oldKeptBecause(look({ changedAt: 9 * DAY }), { used: false, inSession: false }, DAY),
      ).toStrictEqual(['recent']);
    });

    await it('names of any kind; one that no line can carry is kept', async () => {
      await withPlace(async ({ root, folder, look: lookNow, why }) => {
        const plain = ['with space', '-rf', "it's", 'a\\b', '$(touch x)', '*', 'größe', '%s'];
        for (const name of [...plain, 'two\nlines', 'a\ttab']) folder(name);
        // Inside, such a name only makes its folder unclear.
        folder('odd-inside', 'one\n0\t0\t0\t0\tf\t0\tx');
        const now = await lookNow();
        // `told` cannot tell these from what a closed program on this computer makes unknown.
        if (now.blind.length > 0) return;
        const kept = Object.entries(why(now)).filter(([, because]) => because.length > 0);
        expect(kept.map(([name, because]) => [name, because.join()]).sort()).toStrictEqual(
          [
            ['a\ttab', 'unknown'],
            ['odd-inside', 'unknown'],
            ['two\u0001lines', 'unknown'],
          ].sort(),
        );
        const free = now.files.filter(({ because }) => because.length === 0);
        expect(free.map(({ name }) => name).sort()).toStrictEqual([...plain].sort());
        const { removed } = await removeOldFiles(free, { roots: [root], folders: () => [], now: later });
        expect(removed.length).toBe(plain.length);
        expect(readdirSync(root).sort()).toStrictEqual(['a\ttab', 'odd-inside', 'two\nlines']);
      });
    });
  });

  await describe('old temporary files — what stays', async () => {
    await it('names of living things, locks, git, sockets, and where a session works', async () => {
      await withPlace(async ({ root, folder, look: lookNow, why }) => {
        const living = [
          'claude-1000',
          '.X11-unix',
          '.X0-lock',
          '.ICE-unix',
          'systemd-private-0-x',
          'ssh-abc',
          'tmux-1000',
        ];
        for (const name of living) folder(name);
        folder('server.lock');
        folder('clone');
        mkdirSync(join(root, 'clone', 'deep', '.git'), { recursive: true });
        folder('tree', '.git');
        for (const part of ['HEAD', 'objects', 'refs'])
          mkdirSync(join(root, 'bare', 'x.git', part), { recursive: true });
        folder('work');
        spawnSync('mkfifo', [join(folder('talks'), 'pipe')]);
        const now = why(await lookNow([join(root, 'work', 'app')]));
        for (const name of living) expect(now[name]).toContain('living');
        expect(now['server.lock']).toStrictEqual(['socket']);
        expect([now['clone'], now['tree'], now['bare']]).toStrictEqual([['git'], ['git'], ['git']]);
        expect(now['work']).toStrictEqual(['session']);
        expect(now['talks']).toContain('socket');
      });
    });

    await it('what a program has: by environment, argument, folder, open file, or a name without the folder', async () => {
      await withPlace(async ({ root, folder, look: lookNow, why }) => {
        const names = ['by-env', 'by-argument', 'by-folder', 'by-file', 'by-name', 'by-list', 'free'];
        for (const name of names) folder(name);
        const env = { PATH: process.env['PATH'] ?? '' };
        const wait = 'sleep 60';
        const start = (script: string, more: Record<string, string> = {}, args: string[] = [], cwd = '/') =>
          spawn('sh', ['-c', script, 'sh', ...args], { env: { ...env, ...more }, cwd, stdio: 'ignore' });
        const programs = [
          start(`exec ${wait}`, { X: join(root, 'by-env', 'sub'), Y: `/a:${root}/by-list:/b` }),
          start(`${wait}; :`, {}, [join(root, 'by-argument')]),
          start(`cd '${join(root, 'by-folder')}' && exec ${wait}`),
          start(`exec 9<'${join(root, 'by-file', 'data.bin')}'; exec ${wait}`),
          start(`${wait}; :`, {}, ['./by-name/data.bin'], root),
        ];
        try {
          await new Promise((done) => setTimeout(done, 300));
          const now = await lookNow();
          for (const name of names.slice(0, -1))
            expect([name, why(now)[name]]).toStrictEqual([name, ['program']]);
          expect(why(now)['free']).toStrictEqual([]);
          // Offered before the program came: the look right before the removal sees it.
          const wanted = now.files.map((one) => ({ ...one, because: [] }));
          const { removed, stayed } = await removeOldFiles(wanted, {
            roots: [root],
            folders: () => [],
            now: later,
          });
          expect(stayed.filter(({ because }) => because.includes('program')).length).toBe(names.length - 1);
          if (now.blind.length === 0) expect(removed.map(({ name }) => name)).toStrictEqual(['free']);
        } finally {
          const ends = programs.map((one) => new Promise((done) => one.on('exit', done)));
          for (const one of programs) one.kill();
          await Promise.all(ends);
        }
      });
    });

    await it('a program that cannot be looked into keeps everything, but for those every desktop has', () => {
      const use = (...more: string[]) => oldUseFrom(['seen 9', ...more, 'done', ''].join('\n'));
      expect(use('blind (sd-pam)', 'blind ssh-agent')!.blind).toStrictEqual([]);
      expect(use('blind sudo', 'blind sudo')!.blind).toStrictEqual(['sudo']);
      expect(oldUseFrom('seen 0\ndone\n')).toBeNull();
      expect(oldUseFrom('seen 9\nused /t/a\n')).toBeNull();
      const { has } = use('used /t/my file/x', 'used /t/a:/t', 'used /t/abc')!;
      expect([has('/t', 'my file'), has('/t', 'my'), has('/t', 'a'), has('/t', 'ab')]).toStrictEqual([
        true,
        true,
        true,
        false,
      ]);
      expect(oldKeptBecause(look(), { used: null, inSession: false }, 9 * DAY)).toStrictEqual(['unknown']);
    });

    await it('a program that stays closed is still named after a second look', async () => {
      if (process.getuid?.() === 0) return;
      await withPlace(async ({ dir, root }) => {
        // Whoever may run a program but not read it cannot look into it either.
        const shut = join(dir, 'shut-program');
        copyFileSync('/usr/bin/sleep', shut);
        chmodSync(shut, 0o111);
        const program = spawn(shut, ['30'], { stdio: 'ignore' });
        try {
          const { stdout } = spawnSync('sh', ['-c', OLD_USE_SCRIPT], {
            input: `${root}\n`,
            encoding: 'utf8',
          });
          expect(oldUseFrom(stdout)!.blind).toContain('shut-program');
        } finally {
          const end = new Promise((done) => program.on('exit', done));
          program.kill();
          await end;
        }
      });
    });

    await it('what another user or another disk has in it, and what could not be read', async () => {
      const about = { used: false, inSession: false };
      expect(oldKeptBecause(look({ otherUser: true }), about, 9 * DAY)).toStrictEqual(['other-user']);
      expect(oldKeptBecause(look({ otherDisk: true }), about, 9 * DAY)).toStrictEqual(['other-disk']);
      expect(oldLooksFrom('5\t1\t1\td\tum\t0\t\tname\ndone\n')![0]).toMatchObject({
        otherUser: true,
        otherDisk: true,
      });
      expect(oldLooksFrom('5\t1\t1\td\t\t0\t\tname\n')).toBeNull();
      expect(oldNamesFrom('root /t\ntype tmpfs\nentry /t/a\n')).toBeNull();
      expect(
        oldNamesFrom('root /\ntype x\nroot /t\ntype tmpfs\nentry /t/a\nroot /t\ntype tmpfs\ndone\n'),
      ).toStrictEqual([{ path: '/t', inMemory: true, names: ['a'] }]);
      await withPlace(async ({ root, folder, look: lookNow, why }) => {
        // Nothing is closed to root, as in a container.
        if (process.getuid?.() === 0) return;
        folder('closed');
        chmodSync(join(root, 'closed'), 0o000);
        expect(
          (await lookAtOldFiles({ roots: [root], folders: [], now: later })).files[0]!.because,
        ).toContain('unknown');
        chmodSync(join(root, 'closed'), 0o700);
        expect(why(await lookNow())['closed']).toStrictEqual([]);
      });
    });
  });

  await describe('old temporary files — removing', async () => {
    await it('looks again at each: what changed meanwhile stays, and nothing outside goes', async () => {
      await withPlace(async ({ dir, root, folder, look: lookNow }) => {
        const outside = join(dir, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'precious'), 'words');
        folder('gone');
        folder('locked');
        chmodSync(join(root, 'locked'), 0o555);
        symlinkSync(outside, join(root, 'link'));
        symlinkSync(outside, join(folder('with-link'), 'link'));
        folder('git-now');
        folder('not-chosen');
        const { files, blind } = await lookNow();
        if (blind.length > 0) return;
        const chosen = files.filter(({ name }) => name !== 'not-chosen');
        mkdirSync(join(root, 'git-now', '.git'));
        const { removed, stayed } = await removeOldFiles(
          [
            ...chosen,
            file('../outside', { root }),
            file('precious', { root: outside }),
            file('never-was', { root }),
          ],
          { roots: [root], folders: () => [], now: later },
        );
        expect(removed.map(({ name }) => name).sort()).toStrictEqual(['gone', 'link', 'locked', 'with-link']);
        expect(stayed.map(({ name, because }) => [name, because.join()]).sort()).toStrictEqual([
          ['../outside', 'unknown'],
          ['git-now', 'git'],
          ['precious', 'unknown'],
        ]);
        expect(readdirSync(root).sort()).toStrictEqual(['git-now', 'not-chosen']);
        expect(existsSync(join(outside, 'precious'))).toBe(true);
      });
    });

    await it('what was changed between the look and the yes', async () => {
      await withPlace(async ({ root, folder, look: lookNow }) => {
        folder('a');
        const { files } = await lookNow();
        const { removed, stayed } = await removeOldFiles(files, { roots: [root], folders: () => [] });
        expect(removed).toStrictEqual([]);
        expect(stayed[0]!.because).toContain('recent');
        expect(existsSync(join(root, 'a', 'data.bin'))).toBe(true);
      });
    });

    await it('one that must stay does not keep its neighbours, nor go with them', async () => {
      await withPlace(async ({ root, folder }) => {
        const names = ['one-1', 'one-2', 'one-3', 'one-4'];
        for (const name of names) folder(name);
        // Come after the look of the desk: only the script itself can see them.
        mkdirSync(join(root, 'one-2', '.git'));
        spawnSync('mkfifo', [join(root, 'one-3', 'pipe')]);
        const limit = String(Math.floor(later() / 1000));
        const { stdout } = spawnSync('sh', ['-c', OLD_REMOVE_SCRIPT], {
          input: `${[root, limit, ...names].join('\n')}\n`,
          encoding: 'utf8',
        });
        expect([...oldLeftFrom(stdout)!].sort()).toStrictEqual(['one-2', 'one-3']);
        expect(readdirSync(root).sort()).toStrictEqual(['one-2', 'one-3']);
        expect(existsSync(join(root, 'one-2', 'data.bin'))).toBe(true);
      });
    });

    await it('in parts, by number, by files inside, and one folder for temporary files at a time', () => {
      const sizes = (files: readonly OldFile[]) => [...partsOf(files)].map((part) => part.length);
      const many = (count: number, more: Partial<OldFile> = {}) =>
        Array.from({ length: count }, (_, at) => file(`many-${at}`, more));
      expect(sizes(many(450))).toStrictEqual([200, 200, 50]);
      expect(sizes(many(5, { files: 2000 }))).toStrictEqual([2, 2, 1]);
      expect(sizes(many(2, { files: 9000 }))).toStrictEqual([1, 1]);
      expect(sizes([...many(2), ...many(3, { root: '/v' })])).toStrictEqual([2, 3]);
      expect(sizes([])).toStrictEqual([]);
    });

    // Two parts with one entry each: every part starts programs, and those wait long on a busy computer.
    await it('part after part, and says how far it is', async () => {
      await withPlace(async ({ dir, root }) => {
        const roots = [root, join(dir, 'second')];
        mkdirSync(roots[1]!);
        for (const one of roots) writeFileSync(join(one, 'left-over'), '');
        const steps: string[] = [];
        const { removed, stayed } = await removeOldFiles(
          roots.map((one) => file('left-over', { root: one, kind: 'file' })),
          {
            roots,
            folders: () => [],
            now: later,
            onProgress: (done, total) => void steps.push(`${done}/${total}`),
          },
        );
        expect(steps).toStrictEqual(['1/2', '2/2']);
        for (const { root: one } of removed) expect(readdirSync(one)).toStrictEqual([]);
        // What stays does so only because of a program that cannot be looked into, wherever the tests run.
        for (const { because } of stayed) expect(because).toStrictEqual(['unknown']);
        expect(removed.length + stayed.length).toBe(2);
      });
    });
  });

  await describe('old temporary files — by name', async () => {
    await it('what one program made is one line, and a name somebody chose stays whole', () => {
      const titles = (...names: string[]) =>
        oldFamilies(names.map((name) => file(name))).map(({ title, files }) => `${title} ${files.length}`);
      expect(titles('lt-a1B2c3', 'lt-Zx9Yw8', 'lt-abcdef').sort()).toStrictEqual(['lt-… 3']);
      expect(titles('my-pictures', 'my-documents').sort()).toStrictEqual(['my-documents 1', 'my-pictures 1']);
      expect(titles('tmpab12cd3e', 'tmpzz_9x8y7').sort()).toStrictEqual(['tmp… 2']);
      expect(titles('tmp.a1b2c3D4e5', 'tmp.Q1w2e3R4t5')).toStrictEqual(['tmp.… 2']);
      expect(titles('shot-101.png', 'shot-102.png', 'shot-103.log').sort()).toStrictEqual([
        'shot-103.log 1',
        'shot-….png 2',
      ]);
    });

    await it('the largest first, each folder for temporary files for itself', () => {
      const families = oldFamilies([
        file('a-123', { bytes: 1 }),
        file('a-124', { bytes: 2 }),
        file('b', { bytes: 9 }),
        file('a-125', { bytes: 5, root: '/v' }),
      ]);
      expect(families.map(({ root, title, bytes }) => [root, title, bytes])).toStrictEqual([
        ['/t', 'b', 9],
        ['/v', 'a-125', 5],
        ['/t', 'a-…', 3],
      ]);
    });
  });
};
