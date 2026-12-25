// The suites that work on real repositories, folders and programs, as a run of their own (`gjsify run test:folders`):
// they took two thirds of the time, and one run has 120 s. The others are in `test.mts`.
import './support/run-folder.ts';

import { run } from '@gjsify/unit';

import diskSpace from './unit/core/disk-space.test.ts';
import oldFiles from './unit/core/old-files.test.ts';
import sessionTmp from './unit/core/session-tmp.test.ts';
import worktrees from './unit/core/worktrees.test.ts';
import ownFolders from './unit/core/own-folders.test.ts';
import folderReady from './unit/core/folder-ready.test.ts';
import folderKeeper from './unit/core/folder-keeper.test.ts';
import folderKeeperCut from './unit/core/folder-keeper-cut.test.ts';

run({
  diskSpace,
  oldFiles,
  sessionTmp,
  worktrees,
  ownFolders,
  folderReady,
  folderKeeper,
  folderKeeperCut,
});
