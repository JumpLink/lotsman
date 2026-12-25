/** What an agent reads about the disk space, and the invented numbers behind `LOTSMAN_APP_DISK` (ADR 0057). */

import {
  DISK_STAGE,
  diskStageOf,
  diskText,
  type FileSystem,
  type LowDisk,
  type OldFile,
  type Worktree,
  type WorktreeState,
} from '@lotsman/core';

import type { OldFilesLook } from './old-files.ts';
import type { FolderUser, KeptFolder } from './folder-keeper.ts';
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

/** Invented temporary files, some of every kind. */
export function stagedOldFiles(): OldFilesLook {
  const DAY = 24 * 60 * 60 * 1000;
  const MB = 1000 ** 2;
  const one = (name: string, bytes: number, days: number, more: Partial<OldFile> = {}): OldFile => ({
    root: '/tmp',
    name,
    kind: 'folder',
    bytes,
    files: 12,
    changedAt: Date.now() - days * DAY,
    byHand: 0,
    handNames: [],
    because: [],
    ...more,
  });
  const many = (count: number, make: (at: number) => OldFile): OldFile[] =>
    Array.from({ length: count }, (_none, at) => make(at));
  return {
    roots: [
      { path: '/tmp', inMemory: true },
      { path: '/var/tmp', inMemory: false },
    ],
    files: [
      ...many(4310, (at) => one(`example-test-${100000 + at}`, 0.6 * MB, 2 + (at % 9))),
      ...many(24, (at) => one(`browser-profile-${2000 + at}`, 38 * MB, 6)),
      one('build-of-a-library-with-a-rather-long-name', 412 * MB, 4, { files: 8214 }),
      one('update.img', 730 * MB, 31, { root: '/var/tmp', kind: 'file', files: 1 }),
      ...many(212, (at) => one(`picture-${3000 + at}.png`, 0.3 * MB, 3, { kind: 'file', files: 1 })),
      one('sketches', 3 * MB, 5, {
        byHand: 4,
        handNames: ['logo.svg', 'plan.md', 'colours.txt', 'icon.svg'],
      }),
      one('fix-for-the-list.patch', 0.02 * MB, 9, {
        kind: 'file',
        files: 1,
        byHand: 1,
        handNames: ['fix-for-the-list.patch'],
      }),
      ...many(96, (at) => one(`fixture-${5000 + at}`, 0.1 * MB, 3, { byHand: 1, handNames: ['notes.md'] })),
      one('claude-1000', 96 * MB, 3, { because: ['living'] }),
      ...many(31, (at) => one(`session-${7000 + at}`, 44 * MB, 1, { because: ['program'] })),
      ...many(120, (at) => one(`fresh-${8000 + at}`, 2 * MB, 0, { because: ['recent'] })),
      ...many(5, (at) => one(`checkout-${at}`, 61 * MB, 12, { because: ['git'] })),
      ...many(9, (at) => one(`systemd-private-${at}`, 0, 1, { because: ['other-user'] })),
    ],
    blind: [],
    more: false,
  };
}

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
    tree('still-going', {}, { locked: true, sessions: [{ id: second?.id ?? '', goesOn: true }] }),
    tree('half-done', { merged: false, unpushed: 3, changed: 2 }),
    tree('with-settings', { localFiles: ['.env', 'notes/', 'test.db'] }),
    tree('not-readable', {}, { state: null }),
  ];
}

/** Invented working folders of chats (ADR 0060): one that can go, one with ignored files, one at work, one saved. */
export function stagedChatFolders(users: readonly FolderUser[]): readonly KeptFolder[] {
  const folder = (name: string, at: number, more: Partial<KeptFolder> = {}): KeptFolder => ({
    id: name.slice(0, 6),
    path: `/home/user/.local/share/lotsman/worktrees/${name.slice(0, 6)}/example-app`,
    repository: 'example-app',
    branch: `refs/heads/feat/${name}`,
    sessions: users.slice(at, at + 1).map(({ id }) => id),
    saved: null,
    replaced: false,
    deleted: false,
    bytes: null,
    stays: [],
    ignored: null,
    toSave: null,
    ...more,
  });
  return [
    folder('quiet-colours', 0),
    folder('with-settings', 1, { ignored: { names: ['.env', 'data/test.db'], count: 2, key: '0' } }),
    folder('still-going', 2, { stays: ['session', 'unfinished'] }),
    folder('put-away', 3, {
      saved: { commit: '0'.repeat(40), branch: 'refs/heads/feat/put-away', at: 0, commits: 2, files: 5 },
      bytes: 140_000,
    }),
  ];
}
