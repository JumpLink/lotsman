/** Which worktrees go by themselves after an archive, and all that must not (ADR 0060, points 11 to 13). */

import { describe, expect, it } from '@gjsify/unit';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  archivedFolderText,
  atStakeText,
  folderOver,
  isDue,
  OVER_TIMES,
  parseArchivedFolder,
  parseAtStake,
  sessionOver,
  waitOn,
  type FolderAtStake,
  type FolderWait,
  type OwnFolderNote,
} from '@lotsman/core';
import type { SessionHead } from '@lotsman/session';

import {
  ArchivedFolders,
  overTimes,
  type ArchivedFoldersOptions,
} from '../../../src/core/archived-folders.ts';
import type { FolderKeeperOptions, KeeperStep } from '../../../src/core/folder-keeper.ts';
import { thisProcess } from '../../../src/core/update-lock.ts';
import { bench, keeperOf, never, nobody, sideBySide, staysOf, type Bench } from './folder-bench.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ARCHIVED = '2026-01-01T10:00:00.000Z';

const head = (id: string, more: Partial<SessionHead> = {}): SessionHead =>
  ({ id, cwd: '/elsewhere', updatedAt: '2026-01-01T09:00:00.000Z', ...more }) as SessionHead;

const NOTE: OwnFolderNote = {
  state: 'made',
  repository: 'example',
  common: '/work/example/.git',
  path: '/data/worktrees/ab12cd/example',
  branch: 'x',
  start: 'a'.repeat(40),
  mark: '0123',
  madeAt: 1,
  sessions: ['ses_1'],
};
const over = (heads: readonly SessionHead[], note: Partial<OwnFolderNote> = {}) =>
  folderOver({ ...NOTE, ...note }, heads, sessionOver(heads));

/** A computer of the test's own: its sessions, its clock, its setting. */
class World {
  heads: SessionHead[];
  readonly works = new Set<string>();
  isOn = true;
  passed = 0;
  readonly log: string[] = [];
  own: ArchivedFolders;
  readonly #bench: Bench;
  readonly #keeper: Partial<FolderKeeperOptions>;

  constructor(one: Bench, keeper: Partial<FolderKeeperOptions> = {}) {
    this.#bench = one;
    // What the test wrote is a day old, for everything but the tests about that.
    this.#keeper = { now: () => Date.now() + 24 * HOUR, ...keeper };
    this.heads = [head('ses_1', { cwd: one.cwd, archivedAt: ARCHIVED })];
    this.own = this.#start();
  }

  #start(
    more: Partial<ArchivedFoldersOptions> = {},
    keeper: Partial<FolderKeeperOptions> = {},
  ): ArchivedFolders {
    return new ArchivedFolders({
      folders: this.#bench.folders,
      keeper: keeperOf(this.#bench.folders, { ...this.#keeper, ...keeper }),
      stateDir: this.#bench.root,
      heads: () => this.heads,
      works: (id) => this.works.has(id),
      isOn: () => this.isOn,
      log: (line) => void this.log.push(line),
      clock: () => this.passed,
      ...more,
    });
  }

  /** Lotsman ended and is back. */
  restart(keeper: Partial<FolderKeeperOptions> = {}, more: Partial<ArchivedFoldersOptions> = {}): void {
    this.own.close();
    this.own = this.#start(more, keeper);
  }

  /** Time passes, with a look every five minutes. */
  async wait(ms: number): Promise<void> {
    await this.own.pass();
    for (let left = ms; left > 0; left -= 5 * MINUTE) {
      this.passed += 5 * MINUTE;
      await this.own.pass();
    }
  }

  get dir(): string {
    return this.#bench.root;
  }

  get isThere(): boolean {
    return existsSync(join(this.#bench.cwd, '.git'));
  }
}

export default async () => {
  await describe('archived folders: the rules', async () => {
    await it('is over an hour after the archive, by its own mark or its parent’s', () => {
      expect(over([head('ses_1', { archivedAt: ARCHIVED })])?.waitMs).toBe(HOUR);
      expect(over([head('up', { archivedAt: ARCHIVED }), head('ses_1', { parent: 'up' })])?.waitMs).toBe(
        HOUR,
      );
      expect(over([head('ses_1', { movedTo: { device: 'd', name: 'n', at: ARCHIVED } })])?.waitMs).toBe(HOUR);
      expect(over([head('ses_1')], { ended: { ses_1: 5 } })?.waitMs).toBe(24 * HOUR);
    });

    await it('waits two weeks for a chat that archived itself, unless somebody decided', () => {
      const aged = { archivedAt: ARCHIVED, archivedBy: 'age' as const };
      const end = over([head('ses_1', aged)])!;
      expect([end.waitMs, end.againMs]).toStrictEqual([14 * 24 * HOUR, 24 * HOUR]);
      expect(over([head('up', aged), head('ses_1', { parent: 'up' })])?.waitMs).toBe(14 * 24 * HOUR);
      expect(over([head('up', aged), head('ses_1', { parent: 'up', archivedAt: ARCHIVED })])?.waitMs).toBe(
        HOUR,
      );
      expect(over([head('ses_1', aged)], { ended: { ses_1: 5 } })?.waitMs).toBe(24 * HOUR);
      const moved = { ...aged, movedTo: { device: 'd', name: 'n', at: ARCHIVED } };
      expect(over([head('ses_1', moved)])?.waitMs).toBe(HOUR);
      // Of two that share one, the longer wait counts.
      const both = [head('ses_1', { archivedAt: ARCHIVED }), head('ses_2', aged)];
      expect(over(both, { sessions: ['ses_1', 'ses_2'] })?.waitMs).toBe(14 * 24 * HOUR);
      // Archived by hand after it was back: another end.
      expect(over([head('ses_1', { archivedAt: ARCHIVED })])?.mark === end.mark).toBe(false);
      expect(waitOn(undefined, end, 0)).toStrictEqual({
        mark: end.mark,
        waited: 0,
        next: 14 * 24 * HOUR,
        again: 24 * HOUR,
      });
    });

    await it('is not over while anybody goes on, and not when that cannot be told', () => {
      const away = head('ses_1', { archivedAt: ARCHIVED });
      expect(over([])).toBe(null);
      expect(over([head('ses_1')])).toBe(null);
      expect(over([head('ses_2', { archivedAt: ARCHIVED })])).toBe(null);
      expect(over([away], { sessions: ['ses_1', 'ses_2'] })).toBe(null);
      expect(over([away, head('guest', { cwd: `${NOTE.path}/src` })])).toBe(null);
      expect(over([away, head('guest', { cwd: `${NOTE.path}-2` })])?.waitMs).toBe(HOUR);
      expect(over([away], { sessions: [] })).toBe(null);
      // A parent on another device says nothing about this one.
      const far = head('ses_1', { parent: 'up', parentDevice: 'd' });
      expect(over([head('up', { archivedAt: ARCHIVED }), far])).toBe(null);
    });

    await it('one that was started over does not count, and is no end by itself', () => {
      const both = { sessions: ['ses_1', 'ses_2'], replaced: ['ses_1'] };
      expect(over([head('ses_1'), head('ses_2')], both)).toBe(null);
      expect(over([head('ses_1'), head('ses_2', { archivedAt: ARCHIVED })], both)?.waitMs).toBe(HOUR);
      expect(over([head('ses_1')], { replaced: ['ses_1'] })).toBe(null);
    });

    await it('a subagent is over with its parent', () => {
      const sub = head('sub', { cwd: NOTE.path, parent: 'ses_1', agentChild: true });
      expect(over([head('ses_1'), sub], { ended: { ses_1: 5 } })?.waitMs).toBe(24 * HOUR);
      expect(over([head('ses_1'), sub])).toBe(null);
    });

    await it('another archive, or anything said since, begins the wait anew', () => {
      const first = over([head('ses_1', { archivedAt: ARCHIVED })])!;
      let wait: FolderWait = waitOn(undefined, first, 5 * HOUR);
      expect([wait.waited, isDue(wait)]).toStrictEqual([0, false]);
      wait = waitOn(wait, first, HOUR - 1);
      expect(isDue(wait)).toBe(false);
      expect(isDue(waitOn(wait, first, 1))).toBe(true);
      expect(waitOn(wait, first, -9 * HOUR).waited).toBe(HOUR - 1);
      const again = over([head('ses_1', { archivedAt: '2026-01-01T10:30:00.000Z' })])!;
      expect(waitOn(wait, again, HOUR).waited).toBe(0);
      const said = over([head('ses_1', { archivedAt: ARCHIVED, updatedAt: '2026-01-02T00:00:00.000Z' })])!;
      expect(waitOn(wait, said, HOUR).waited).toBe(0);
    });

    await it('reads what comes over the link, and nothing it does not know', () => {
      const asks = { what: 'asks', ignored: { names: ['.env'], count: 1, key: 'k' } } as const;
      for (const view of [
        { what: 'saved' },
        { what: 'waits', long: true },
        { what: 'stays', why: 'program', toSave: null },
        asks,
      ] as const)
        expect(parseArchivedFolder(JSON.parse(JSON.stringify(view)))).toStrictEqual(view);
      for (const odd of [null, 3, { what: 'other' }, { what: 'asks' }, { what: 'asks', ignored: { key: 1 } }])
        expect(parseArchivedFolder(odd)).toBe(null);
      expect(parseAtStake({ what: 'there', commits: 1 })).toBe(null);
      expect(archivedFolderText({ what: 'saved' })).toBe('Folder saved and removed');
      expect(atStakeText({ what: 'saved', commits: 2, files: 1 })).toContain('2 commits and 1 changed file');
    });

    await it('a shorter hour is for tests in a home of their own', () => {
      expect(overTimes({})).toStrictEqual(OVER_TIMES);
      expect(overTimes({ LOTSMAN_FOLDER_HOUR_MS: '1000' })).toStrictEqual(OVER_TIMES);
      expect(overTimes({ LOTSMAN_FOLDER_HOUR_MS: '0', LOTSMAN_DATA_DIR: '/x' })).toStrictEqual(OVER_TIMES);
      expect(overTimes({ LOTSMAN_FOLDER_HOUR_MS: '1000', LOTSMAN_DATA_DIR: '/x' }).ended).toBe(24_000);
    });
  });

  await describe('archived folders: on real repositories', async () => {
    const beside = sideBySide();
    const add = (
      name: string,
      run: (world: World, one: Bench) => Promise<void>,
      setup = '',
      keeper: Partial<FolderKeeperOptions> = {},
    ): void => beside.add(name, () => bench(setup, (one) => run(new World(one, keeper), one)));

    add('goes after an hour that was seen, and a message brings the same back', async (world, one) => {
      await one.run('echo new > untracked; echo more >> README; git add README; echo later >> README');
      const before = await one.state();
      await world.wait(55 * MINUTE);
      expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([true, { what: 'waits' }]);
      await world.wait(5 * MINUTE);
      expect([world.isThere, one.phase(), world.own.about('ses_1')]).toStrictEqual([
        false,
        'saved',
        { what: 'saved' },
      ]);
      await one.keeper().restoreFor(one.cwd, null);
      expect(await one.state()).toBe(before);
    });

    add(
      'asks about ignored files of a chat that archived itself only after its two weeks, and looks once a day',
      async (world, one) => {
        await one.run('echo secret > .env');
        const [away] = world.heads as [SessionHead];
        world.heads = [{ ...away, archivedBy: 'age' }];
        // The same rule with weeks of three hours.
        world.restart({}, { times: { ...OVER_TIMES, aged: 3 * HOUR } });
        await world.wait(2 * HOUR + 55 * MINUTE);
        expect(world.own.about('ses_1')).toStrictEqual({ what: 'waits', long: true });
        await world.wait(5 * MINUTE);
        expect([world.isThere, world.own.about('ses_1')?.what]).toStrictEqual([true, 'asks']);
        const waits = JSON.parse(readFileSync(join(world.dir, 'archived-folders.json'), 'utf8')).waits;
        const [wait] = Object.values(waits) as [FolderWait];
        expect(wait.next - wait.waited).toBe(24 * HOUR);
      },
      'cd main; echo "*.env" > .gitignore; git add .gitignore; git commit -qm ignore; git push -q 2>/dev/null || :',
    );

    add('a computer that slept, a clock that was set and a late timer are no hour', async (world) => {
      await world.wait(10 * MINUTE);
      world.passed += 9 * HOUR;
      await world.own.pass();
      expect([world.isThere, world.own.about('ses_1')?.what]).toStrictEqual([true, 'waits']);
      // The clock of the records: years ago, in the future, and nothing to be read.
      for (const archivedAt of ['1999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 'yesterday']) {
        world.heads = [{ ...world.heads[0]!, archivedAt }];
        await world.wait(55 * MINUTE);
        expect(world.isThere).toBe(true);
      }
    });

    add('counts on after a restart, without the time nobody saw', async (world) => {
      await world.wait(40 * MINUTE);
      world.restart();
      world.passed += 9 * HOUR;
      await world.wait(15 * MINUTE);
      expect(world.isThere).toBe(true);
      await world.wait(5 * MINUTE);
      expect(world.isThere).toBe(false);
    });

    add('stays when the sessions cannot be read, are none, or do not have its own', async (world) => {
      const all = world.heads;
      await world.wait(55 * MINUTE);
      const { own } = world;
      for (const heads of [[], [head('ses_9', { archivedAt: ARCHIVED })]]) {
        world.heads = heads;
        await world.wait(3 * HOUR);
        expect(world.isThere).toBe(true);
      }
      Object.defineProperty(world, 'heads', {
        configurable: true,
        get: () => {
          throw new Error('locked');
        },
      });
      let failed = 0;
      for (let n = 0; n < 30; n++) {
        world.passed += 5 * MINUTE;
        await own.pass().catch(() => failed++);
      }
      expect([failed, world.isThere]).toStrictEqual([30, true]);
      Object.defineProperty(world, 'heads', { value: all, writable: true });
      // The hour begins anew: it was not seen as archived in between.
      await world.wait(50 * MINUTE);
      expect(world.isThere).toBe(true);
    });

    add('an undone archive and a message begin anew', async (world) => {
      const [away] = world.heads as [SessionHead];
      const { archivedAt: _at, ...back } = away;
      await world.wait(55 * MINUTE);
      world.heads = [back as SessionHead];
      await world.wait(3 * HOUR);
      expect(world.isThere).toBe(true);
      world.heads = [{ ...away, archivedAt: '2026-01-01T15:00:00.000Z' }];
      await world.wait(55 * MINUTE);
      expect(world.isThere).toBe(true);
      // Undone and archived again between two looks.
      world.heads = [{ ...away, archivedAt: '2026-01-01T16:00:00.000Z' }];
      await world.wait(55 * MINUTE);
      expect(world.isThere).toBe(true);
    });

    add('stays while somebody else goes on in it, has it, or works', async (world, one) => {
      const [away] = world.heads as [SessionHead];
      world.heads = [away, head('guest', { cwd: join(one.cwd, 'src') })];
      await world.wait(3 * HOUR);
      expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([
        true,
        { what: 'stays', why: 'session', toSave: null },
      ]);
      world.heads = [away];
      world.works.add('ses_1');
      await world.wait(3 * HOUR);
      expect([world.isThere, world.own.about('ses_1')?.what]).toStrictEqual([true, 'stays']);
      world.works.clear();
      one.folders.write(one.id, { ...one.folders.note(one.id)!, sessions: ['ses_1', 'ses_2'] });
      await world.wait(3 * HOUR);
      expect(world.isThere).toBe(true);
    });

    add('an end counts a day, and a message takes it back', async (world, one) => {
      const [{ archivedAt: _at, ...goesOn }] = world.heads as [SessionHead];
      world.heads = [goesOn as SessionHead];
      one.folders.end('ses_1', null);
      await world.wait(23 * HOUR);
      expect(world.isThere).toBe(true);
      one.folders.goesOn('ses_1');
      await world.wait(48 * HOUR);
      expect([world.isThere, one.folders.note(one.id)?.ended]).toStrictEqual([true, undefined]);
      one.folders.end('ses_1', null);
      await world.wait(24 * HOUR);
      expect(world.isThere).toBe(false);
    });

    add('switched off, nothing goes and nothing is counted', async (world) => {
      await world.wait(55 * MINUTE);
      world.isOn = false;
      await world.wait(9 * HOUR);
      expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([true, null]);
      world.isOn = true;
      await world.wait(55 * MINUTE);
      expect(world.isThere).toBe(true);
    });

    add(
      'asks about ignored files, keeps exactly those, and asks about others',
      async (world, one) => {
        await one.run('echo secret > .env');
        await world.wait(HOUR);
        const asks = world.own.about('ses_1');
        expect(asks?.what === 'asks' && [world.isThere, asks.ignored.names]).toStrictEqual([true, ['.env']]);
        const key = asks?.what === 'asks' ? asks.ignored.key : '';
        await world.own.answer('ses_1', 'another', true);
        expect(world.isThere).toBe(true);
        expect(await world.own.answer('ses_1', key, false)).toStrictEqual({ what: 'kept' });
        world.restart();
        await world.wait(3 * HOUR);
        expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([true, { what: 'kept' }]);
        await one.run('echo more > other.env');
        await world.wait(HOUR);
        const second = world.own.about('ses_1');
        expect(second?.what === 'asks' && second.ignored.names).toStrictEqual(['.env', 'other.env']);
        // Yes to the ones that were asked about before is no yes to these.
        await world.own.answer('ses_1', key, true);
        expect(world.isThere).toBe(true);
        const now = second?.what === 'asks' ? second.ignored.key : '';
        expect(await world.own.answer('ses_1', now, true)).toStrictEqual({ what: 'saved' });
        expect(world.isThere).toBe(false);
      },
      'cd main; echo "*.env" > .gitignore; git add .gitignore; git commit -qm ignore; git push -q 2>/dev/null || :',
    );

    add(
      'stays while something changed within the hour, and is looked at an hour later',
      async (world, one) => {
        await one.run('echo now > fresh');
        await world.wait(HOUR);
        expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([
          true,
          { what: 'stays', why: 'recent', toSave: null },
        ]);
        expect(readFileSync(join(one.root, 'archived-folders.json'), 'utf8')).toContain('"recent"');
        expect(world.log.filter((line) => line.includes('recent')).length).toBe(1);
      },
      '',
      { now: Date.now },
    );

    add('a session that comes back while it is being saved keeps it', async (world, one) => {
      const [{ archivedAt: _at, ...back }] = world.heads as [SessionHead];
      const stops: FolderKeeperOptions['stops'] = {
        after: (step) => void (step === 'renamed' && (world.heads = [back as SessionHead])),
      };
      const before = await one.state();
      const other = new World(one, { stops });
      // Both look at the same sessions.
      Object.defineProperty(other, 'heads', { get: () => world.heads });
      other.restart();
      await other.wait(HOUR);
      expect([other.isThere, one.phase(), await one.state()]).toStrictEqual([true, 'made', before]);
    });

    add('one without a note of its own, or with another mark, stays', async (world, one) => {
      await one.run(
        'git worktree list --porcelain >/dev/null; echo other > "$(git rev-parse --git-dir)/lotsman"',
      );
      await world.wait(3 * HOUR);
      expect([world.isThere, world.own.about('ses_1')]).toStrictEqual([
        true,
        { what: 'stays', why: 'foreign', toSave: null },
      ]);
      writeFileSync(join(one.folders.notesDir, `${one.id}.json`), '{}');
      await world.wait(3 * HOUR);
      expect(world.isThere).toBe(true);
    });

    const gone = new Set(['ses_1']);
    const nothing = (): FolderAtStake | null => null;

    add('a delete takes the saved state, once the person was told', async (world, one) => {
      await one.run('echo new > untracked');
      await one.keeper().remove(one.id, nobody);
      const told = await world.own.atStake('ses_1', gone);
      expect(told).toStrictEqual({ what: 'saved', commits: 0, files: 1 });
      world.heads = [];
      world.own.forget(gone, () => told);
      expect([one.folders.ids(), existsSync(one.folders.bundle(one.id))]).toStrictEqual([[], false]);
    });

    add(
      'one that was saved between the question and the yes goes, unless it is more now',
      async (world, one) => {
        await one.run('echo new > untracked');
        const told = await world.own.atStake('ses_1', gone);
        expect(told?.what).toBe('there');
        await one.run('echo more > second');
        await one.keeper().remove(one.id, nobody);
        world.heads = [head('ses_9')];
        const note = one.folders.note(one.id)!;
        world.own.forget(gone, () => told);
        expect([one.phase(), existsSync(one.folders.bundle(one.id))]).toStrictEqual(['saved', true]);
        one.folders.write(one.id, note);
        world.own.forget(gone, () => ({ ...told!, files: 2 }));
        expect([one.folders.ids(), existsSync(one.folders.bundle(one.id))]).toStrictEqual([[], false]);
      },
    );

    add('belongs to its own chat, and not to a guest in it (ADR 0068)', async (_world, one) => {
      const inside = join(one.cwd, 'src');
      const owns = (cwd: string, id: string) => one.folders.isOwnOf(cwd, id);
      expect([owns(one.cwd, 'ses_1'), owns(inside, 'ses_1')]).toStrictEqual([true, true]);
      expect([owns(inside, 'guest'), owns('/elsewhere', 'ses_1')]).toStrictEqual([false, false]);
    });

    add('without a word about it, or for another session, a delete leaves it', async (world, one) => {
      await one.keeper().remove(one.id, nobody);
      world.heads = [...world.heads, head('guest', { cwd: join(one.cwd, 'src'), archivedAt: ARCHIVED })];
      expect(await world.own.atStake('ses_1', gone)).toBe(null);
      world.heads = world.heads.slice(1);
      world.own.forget(gone, nothing);
      expect(one.folders.note(one.id)?.sessions).toStrictEqual(['guest']);
      world.own.forget(new Set(['guest']), nothing);
      const note = one.folders.note(one.id);
      expect([note?.sessions, note?.deleted?.agreed, existsSync(one.folders.bundle(one.id))]).toStrictEqual([
        [],
        false,
        true,
      ]);
      expect(one.folders.unused()).toStrictEqual([]);
      await one.folders.tidy([]);
      expect(one.phase()).toBe('saved');
      const [listed] = await one.keeper().list([]);
      expect([listed?.deleted, listed?.sessions]).toStrictEqual([true, []]);
      const removed = await one.keeper().remove(one.id, { ...nobody, forGood: true });
      expect([removed.removed, one.folders.ids()]).toStrictEqual([true, []]);
    });

    add('a folder that is there goes with its chat, as much as was said and no more', async (world, one) => {
      await one.run('echo x > done; git add done; git commit -qm one; echo new > untracked');
      const told = await world.own.atStake('ses_1', gone);
      expect(told).toStrictEqual({ what: 'there', commits: 1, files: 1 });
      expect([one.phase(), one.folders.ids().length]).toStrictEqual(['made', 1]);
      world.heads = [head('ses_9')];
      world.own.forget(gone, () => told);
      await one.run('echo more > second');
      await world.wait(5 * MINUTE);
      expect([world.isThere, one.phase()]).toStrictEqual([true, 'made']);
      await one.run('rm second');
      await world.wait(HOUR);
      expect([world.isThere, one.folders.ids(), existsSync(one.folders.bundle(one.id))]).toStrictEqual([
        false,
        [],
        false,
      ]);
    });

    add('says that a folder with ignored files stays, and then it does', async (world, one) => {
      await one.run('echo secret > .env; echo .env > "$(git rev-parse --git-common-dir)/info/exclude"');
      const told = await world.own.atStake('ses_1', gone);
      expect(told?.what).toBe('stays');
      world.heads = [head('ses_9')];
      world.own.forget(gone, () => told);
      await world.wait(3 * HOUR);
      expect([world.isThere, one.folders.note(one.id)?.deleted?.agreed]).toStrictEqual([true, false]);
      expect(staysOf(await one.keeper().remove(one.id, { ...nobody, forGood: true }))).toStrictEqual([]);
    });

    /** Lotsman ends at `step`, with everything as it is then, and is back. `false`: it never came to that step. */
    const endsAt = async (step: KeeperStep, world: World, one: Bench): Promise<boolean> => {
      let dead = (): void => undefined;
      const died = new Promise<boolean>((done) => (dead = () => done(true)));
      const { me } = thisProcess();
      world.restart({
        process: { me: { pid: 1, world: me.world, start: 'long ago' }, startOf: () => null },
        stops: { after: (now) => (now === step ? (dead(), new Promise(() => undefined)) : undefined) },
      });
      const isCut = await Promise.race([died, world.wait(HOUR).then(() => false)]);
      world.restart();
      await one.keeper().settle();
      return isCut;
    };
    const STEPS: readonly KeeperStep[] = [
      'saved',
      'bundle-in-place',
      'removal-noted',
      'renamed',
      'looked-again',
      'deletion-noted',
      'deleted',
      'forgotten',
    ];

    // Every step of a removal is in `folder-keeper-cut.test.ts`; here it is about the timer that comes to it again.
    for (const step of ['bundle-in-place', 'renamed', 'deletion-noted'] as const)
      add(
        `Lotsman ends after “${step}”: the next one goes on, and all of it comes back`,
        async (world, one) => {
          await one.run('echo x > done; git add done; git commit -qm one; echo new > untracked');
          const before = await one.state();
          expect(await endsAt(step, world, one)).toBe(true);
          if (world.isThere) expect(await one.state()).toBe(before);
          await world.wait(HOUR);
          expect([world.isThere, one.phase()]).toStrictEqual([false, 'saved']);
          await one.keeper().restoreFor(one.cwd, null);
          expect(await one.state()).toBe(before);
        },
      );

    for (const step of STEPS)
      add(
        `its chat is deleted, and Lotsman ends after “${step}”: nothing is left over`,
        async (world, one) => {
          await one.run('echo new > untracked');
          const told = await world.own.atStake('ses_1', gone);
          world.heads = [head('ses_9')];
          world.own.forget(gone, () => told);
          expect(await endsAt(step, world, one)).toBe(true);
          await world.wait(HOUR);
          expect([world.isThere, one.folders.ids(), existsSync(one.folders.bundle(one.id))]).toStrictEqual([
            false,
            [],
            false,
          ]);
        },
      );

    add(
      'Lotsman is closed meanwhile: what has begun is finished, and nothing new begins',
      async (world, one) => {
        const other = await one.folders.make(join(one.root, 'main'), { branch: 'feat/b' }, never);
        other.keepFor('ses_2');
        world.heads.push(head('ses_2', { cwd: other.cwd, archivedAt: ARCHIVED }));
        let closed = 0;
        const after = (now: KeeperStep): void => {
          if (now !== 'renamed') return;
          closed++;
          world.own.close();
        };
        world.restart({ stops: { after } });
        await world.wait(HOUR);
        const states = one.folders.ids().map((id) => one.folders.note(id)?.state);
        expect([closed, states.sort()]).toStrictEqual([1, ['made', 'saved']]);
      },
    );

    await beside.run();
  });
};
