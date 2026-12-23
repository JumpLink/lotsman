import { describe, expect, it } from '@gjsify/unit';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  DISK_STAGE,
  diskNotice,
  DiskStages,
  diskStageOf,
  diskText,
  diskToTell,
  fileSystemName,
  fileSystemsFrom,
  parseTold,
  stillTold,
  withTold,
  type DiskPlace,
  type FileSystem,
} from '@lotsman/core';

import { diskReportText } from '../../../src/core/disk-notice.ts';
import { DiskWatch, readFileSystems, toldFile } from '../../../src/core/disk-watch.ts';

const GB = 1000 ** 3;
const disk = (free: number, total = 230 * GB, mount = '/'): FileSystem => ({
  mount,
  roles: ['system'],
  total,
  free,
});
const df = (device: string, total: number, free: number, mount: string): string =>
  `${device} ${Math.round(total / 1024)} ${Math.round((total - free) / 1024)} ${Math.round(free / 1024)} 50% ${mount}\n`;

const PLACES: readonly DiskPlace[] = [
  { role: 'home', path: '/home/user' },
  { role: 'system', path: '/' },
  { role: 'system', path: '/var' },
  { role: 'temporary', path: '/tmp' },
  { role: 'temporary', path: '/var/tmp' },
];

/** A folder of the test's own, in the build output: a test must not need room in `/tmp`. */
export async function withFolder(run: (dir: string) => void | Promise<void>): Promise<void> {
  mkdirSync('dist', { recursive: true });
  const dir = mkdtempSync(join(resolve('dist'), 'disk-test-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('fileSystemsFrom', async () => {
    await it('names each file system once, with all that lives on it', async () => {
      const found = fileSystemsFrom(
        PLACES,
        [
          df('/dev/mapper/home', 1800 * GB, 200 * GB, '/home'),
          df('/dev/sda3', 230 * GB, 8 * GB, '/'),
          df('/dev/sda3', 230 * GB, 8 * GB, '/'),
          df('tmpfs', 32 * GB, 19 * GB, '/tmp'),
          df('/dev/sda3', 230 * GB, 8 * GB, '/'),
        ],
        '/dev/sda3 / ext4 rw,relatime 0 0\n',
      );
      expect(found.map(({ mount, roles }) => [mount, roles])).toStrictEqual([
        ['/home', ['home']],
        ['/', ['system', 'temporary']],
        ['/tmp', ['temporary']],
      ]);
    });

    await it('knows two subvolumes as one disk, and two tmpfs as two', async () => {
      const found = fileSystemsFrom(
        PLACES,
        [
          df('/dev/sda3', 230 * GB, 90 * GB, '/home'),
          df('/dev/sda3', 230 * GB, 90 * GB, '/'),
          '',
          df('tmpfs', 8 * GB, 7 * GB, '/tmp'),
          df('tmpfs', 4 * GB, 3 * GB, '/var/tmp'),
        ],
        '',
      );
      expect(found.map(({ mount }) => mount)).toStrictEqual(['/home', '/tmp', '/var/tmp']);
      expect(found[0]!.roles).toStrictEqual(['home', 'system']);
    });

    await it('leaves out what is always full: an image, and what nobody can write to', async () => {
      const found = fileSystemsFrom(
        PLACES,
        [
          df('/dev/sda3', 230 * GB, 90 * GB, '/var/home'),
          df('composefs', 0.02 * GB, 0, '/'),
          df('/dev/sda3', 230 * GB, 90 * GB, '/var'),
          df('/dev/loop1', 5 * GB, 0, '/tmp'),
          'df: something went wrong',
        ],
        '/dev/loop1 /tmp squashfs ro,nodev 0 0\n',
      );
      expect(found.map(({ mount }) => mount)).toStrictEqual(['/var/home']);
    });
  });

  await describe('disk stages', async () => {
    await it('go by share and amount together', async () => {
      // 97 % used, and little left.
      expect(diskStageOf(disk(7.8 * GB))).toBe(DISK_STAGE.low);
      // 97 % used of a huge disk is a lot of room.
      expect(diskStageOf(disk(120 * GB, 4000 * GB))).toBe(DISK_STAGE.fine);
      // Less than ten gigabytes, and still most of a small disk.
      expect(diskStageOf(disk(6 * GB, 8 * GB))).toBe(DISK_STAGE.fine);
      expect(diskStageOf(disk(0.7 * GB, 8 * GB))).toBe(DISK_STAGE.low);
      expect(diskStageOf(disk(0.2 * GB, 8 * GB))).toBe(DISK_STAGE.veryLow);
      expect(diskStageOf(disk(2.9 * GB))).toBe(DISK_STAGE.veryLow);
    });

    await it('need two looks to begin, except when nearly nothing is left', async () => {
      const stages = new DiskStages();
      expect(stages.look([disk(8 * GB)]).length).toBe(0);
      expect(stages.unsure).toBe(true);
      expect(stages.look([disk(8 * GB)])[0]?.stage).toBe(DISK_STAGE.low);
      expect(stages.unsure).toBe(false);
      expect(new DiskStages().look([disk(1 * GB)])[0]?.stage).toBe(DISK_STAGE.veryLow);

      const peak = new DiskStages();
      peak.look([disk(8 * GB)]);
      peak.look([disk(40 * GB)]);
      expect(peak.look([disk(8 * GB)]).length).toBe(0);
    });

    await it('end only with a distance, so nothing flickers', async () => {
      const stages = new DiskStages();
      stages.look([disk(9.9 * GB)]);
      stages.look([disk(9.9 * GB)]);
      expect(stages.look([disk(10.1 * GB)])[0]?.stage).toBe(DISK_STAGE.low);
      expect(stages.look([disk(14.9 * GB)])[0]?.stage).toBe(DISK_STAGE.low);
      expect(stages.look([disk(15.1 * GB)]).length).toBe(0);
      stages.look([disk(2 * GB)]);
      expect(stages.look([disk(4 * GB)])[0]?.stage).toBe(DISK_STAGE.veryLow);
      expect(stages.look([disk(5 * GB)])[0]?.stage).toBe(DISK_STAGE.low);
    });

    await it('are told once, and again when it got worse or was fine in between', async () => {
      const low = [{ ...disk(8 * GB), stage: DISK_STAGE.low }];
      const told = withTold({}, low);
      expect(diskToTell(low, {})?.mount).toBe('/');
      expect(diskToTell(low, told)).toBe(null);
      expect(diskToTell([{ ...disk(1 * GB), stage: DISK_STAGE.veryLow }], told)?.mount).toBe('/');
      expect(stillTold(told, [disk(8 * GB)])).toStrictEqual(told);
      expect(stillTold(told, [disk(90 * GB)])).toStrictEqual({});
      // Not there in this look: nothing is known about it.
      expect(stillTold(told, [])).toStrictEqual(told);
      expect(parseTold({ '/': 1, '/x': 7, '/y': 'no' })).toStrictEqual({ '/': 1 });
      expect(parseTold([1])).toStrictEqual({});
    });
  });

  await describe('disk words', async () => {
    await it('say which space it is and how much is left', async () => {
      const low = { ...disk(8.4 * GB), stage: DISK_STAGE.low };
      expect(diskNotice(low)).toBe('The system disk is running out of space: 8.4 GB left.');
      expect(diskNotice({ ...low, roles: ['home', 'system'] })).toBe(
        'The disk is running out of space: 8.4 GB left.',
      );
      expect(diskNotice({ ...low, roles: ['temporary'], free: 0.2 * GB, stage: DISK_STAGE.veryLow })).toBe(
        'The space for temporary files is almost full: 200 MB left. Builds can fail.',
      );
      expect(fileSystemName({ roles: ['system', 'temporary'] })).toBe('System');
      expect([0, 1000, 999 * 1000 ** 2, 2 * GB, 123.4 * GB, 1968 * GB].map(diskText)).toStrictEqual([
        '0 MB',
        '1 MB',
        '999 MB',
        '2 GB',
        '123 GB',
        '2 TB',
      ]);
    });

    await it('tell an agent whether there is room, without a path', async () => {
      const text = diskReportText([
        disk(1 * GB, 230 * GB, '/mnt/private-name'),
        { ...disk(90 * GB), roles: ['home'] },
      ]);
      expect(text).toContain('system: 1 GB of 230 GB free, nearly full');
      expect(text).toContain('Do not start a large build');
      expect(text).not.toContain('private-name');
      expect(diskReportText([disk(90 * GB)])).not.toContain('Do not start');
      expect(diskReportText([])).toContain('cannot be read');
    });
  });

  await describe('DiskWatch', async () => {
    await it('tells once per time of little space, also after a restart', async () => {
      await withFolder(async (dir) => {
        let free = 8 * GB;
        const said: (string | null)[] = [];
        const make = () =>
          new DiskWatch({
            stateDir: dir,
            log: () => undefined,
            onNotice: (low) => said.push(low && diskNotice(low)),
            read: async () => [disk(free)],
          });
        const first = make();
        await first.look();
        expect(said).toStrictEqual([null]);
        await first.look();
        expect(said.at(-1)).toContain('8 GB left');
        first.told();
        expect(said.at(-1)).toBe(null);
        expect(statSync(toldFile(dir)).mode & 0o777).toBe(0o600);
        first.close();

        const second = make();
        await second.look();
        await second.look();
        expect(second.notice).toBe(null);
        free = 100 * GB;
        await second.look();
        expect(JSON.parse(readFileSync(toldFile(dir), 'utf8'))).toStrictEqual({});
        free = 8 * GB;
        await second.look();
        await second.look();
        expect(second.notice?.mount).toBe('/');
        second.close();
      });
    });

    await it('reads the real file systems with df', async () => {
      if (process.platform !== 'linux') return;
      const found = await readFileSystems([
        { role: 'folder', path: process.cwd() },
        { role: 'folder', path: '/no/such/folder' },
        { role: 'home', path: process.cwd() },
      ]);
      expect(found.length).toBe(1);
      expect(found[0]!.roles).toStrictEqual(['folder', 'home']);
      expect(found[0]!.total > found[0]!.free).toBe(true);
    });
  });
};
