/** What an agent reads about the disk space, and the invented numbers behind `LOTSMAN_APP_DISK` (ADR 0057). */

import {
  DISK_STAGE,
  diskStageOf,
  diskText,
  type FileSystem,
  type LowDisk,
  type Worktree,
  type WorktreeState,
} from '@lotsman/core';

import type { SessionFolder } from './worktree-desk.ts';

const NAMES = { home: 'home', system: 'system', temporary: 'temporary files', folder: 'your working folder' };
const HOW = { 0: 'enough', 1: 'low', 2: 'nearly full' } as const;

/** In English: its reader is a model. No mount point, because a disk can be called anything. */
export function diskReportText(systems: readonly FileSystem[]): string {
  if (systems.length === 0) return 'The free space cannot be read here.';
  const lines = systems.map(
    (one) =>
      `- ${one.roles.map((role) => NAMES[role]).join(', ')}: ${diskText(one.free)} of ` +
      `${diskText(one.total)} free, ${HOW[diskStageOf(one)]}`,
  );
  const short = systems.some((one) => diskStageOf(one) !== DISK_STAGE.fine);
  return [
    'Free space now:',
    ...lines,
    ...(short
      ? [
          '',
          'Do not start a large build or download on one that is low or nearly full. Clean up what you made ' +
            'yourself and no longer need, and delete nothing else: the person sees what takes the space, and ' +
            'what can go, under "Disk Use" in Lotsman\'s main menu.',
        ]
      : []),
  ].join('\n');
}

/** What the tool hands over beside the text. */
export const diskReportData = (systems: readonly FileSystem[]): Record<string, unknown> => ({
  fileSystems: systems.map((one) => ({
    holds: one.roles,
    freeBytes: one.free,
    totalBytes: one.total,
    state: HOW[diskStageOf(one)],
  })),
});

const GB = 1000 ** 3;

/** The states `LOTSMAN_APP_DISK` shows, for a look at the banner on a device that has enough; else `null`. */
export function stagedDisk(name: string | undefined): LowDisk | null {
  const system = { mount: '/', roles: ['system', 'temporary'] as const, total: 240 * GB };
  if (name === 'low') return { ...system, free: 8.4 * GB, stage: DISK_STAGE.low };
  if (name === 'full') return { ...system, free: 0.4 * GB, stage: DISK_STAGE.veryLow };
  return null;
}

export const stagedFileSystems = (low: LowDisk): readonly FileSystem[] => [
  { mount: '/home', roles: ['home'], total: 1800 * GB, free: 212 * GB },
  low,
];

/** Invented worktrees, one of each kind, with the window's own sessions in the first two. */
export function stagedWorktrees(sessions: readonly SessionFolder[]): readonly Worktree[] {
  const state: WorktreeState = {
    head: '0'.repeat(40),
    branch: 'refs/heads/feat/example',
    merged: true,
    onDefaultBranch: false,
    unpushed: 0,
    changed: 0,
    localFiles: [],
    unfinished: false,
    submodules: false,
    usedAt: 0,
  };
  const tree = (
    name: string,
    change: Partial<WorktreeState> = {},
    more: Partial<Worktree> = {},
  ): Worktree => ({
    path: `/home/user/worktrees/${name}`,
    branch: `refs/heads/feat/${name}`,
    locked: false,
    repository: 'example-app',
    common: '/home/user/example-app/.git',
    state: { ...state, ...change },
    sessions: [],
    inUse: false,
    holdsAnother: false,
    ...more,
  });
  const [first, second] = sessions;
  return [
    tree('search-in-lists', {}, first ? { sessions: [{ id: first.id, goesOn: false }] } : {}),
    tree('a-rather-long-name-for-a-branch-about-settings'),
    tree('quiet-colours', {}, { repository: 'example-library' }),
    tree('still-going', {}, { sessions: [{ id: second?.id ?? '', goesOn: true }] }),
    tree('half-done', { merged: false, unpushed: 3, changed: 2 }),
    tree('with-settings', { localFiles: ['.env', 'notes/', 'test.db'] }),
    tree('not-readable', {}, { state: null }),
  ];
}
