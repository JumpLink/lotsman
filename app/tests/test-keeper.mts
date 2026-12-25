// Saving, removing and bringing back a chat's worktree, on real repositories (`gjsify run test:keeper`). A run of its
// own for the reason `test-folders.mts` has.
import './support/run-folder.ts';

import { run } from '@gjsify/unit';

import folderKeeper from './unit/core/folder-keeper.test.ts';
import folderKeeperCut from './unit/core/folder-keeper-cut.test.ts';
import lostFolder from './unit/core/lost-folder.test.ts';
import archivedFolders from './unit/core/archived-folders.test.ts';

run({
  folderKeeper,
  folderKeeperCut,
  lostFolder,
  archivedFolders,
});
