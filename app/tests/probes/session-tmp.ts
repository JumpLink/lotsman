/**
 * What the look at sessions' temporary folders costs (ADR 0057 point 18), on real files that the probe makes in
 * `app/dist` and removes again: how long a pass takes over a folder of 200,000 files, and how long the main loop
 * waits meanwhile.
 *
 * cd app && npx gjsify build tests/probes/session-tmp.ts --app gjs --outfile dist/session-tmp-probe.mjs &&
 *   npx gjsify run dist/session-tmp-probe.mjs [files]
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { SessionTmpCleaner } from '../../src/core/session-tmp-cleaner.ts';
import { SessionFolders } from '../../src/core/session-tmp.ts';

const files = Number(process.argv.at(-1)) || 200_000;
// In the cache, not in `/tmp`: that is where the folders are, and its files are on disk.
const dir = realpathSync(mkdtempSync(join(process.env['HOME'] ?? resolve('dist'), '.cache', 'lp-')));
let ahead = 0;
try {
  const folders = new SessionFolders({
    root: join(dir, 'r'),
    stateDir: join(dir, 's'),
    log: (line) => console.log(line),
    now: () => Date.now() + ahead,
  });
  const { path } = folders.folderFor(null, null)!;
  spawnSync('sh', [
    '-c',
    'cd "$1" && for d in $(seq 1 $(($2 / 1000))); do mkdir $d; (cd $d && seq 1 1000 | xargs touch); done',
    'sh',
    path,
    String(files),
  ]);
  // An agent's start looks for the session's folder in the main loop.
  for (let at = 0; at < 1000; at++) folders.folderFor(null, null)!.keepFor(`ses_${at}`);
  // As another process that has not seen it yet.
  const other = new SessionFolders({ root: join(dir, 'r'), stateDir: join(dir, 's'), log: () => undefined });
  const start = Date.now();
  other.folderFor('ses_500', null);
  console.log(`the folder of one of 1000 sessions: ${Date.now() - start} ms`);
  let waited = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    waited = Math.max(waited, Date.now() - last - 5);
    last = Date.now();
  }, 5);
  const run = async (what: string): Promise<void> => {
    const cleaner = new SessionTmpCleaner({
      folders,
      stateDir: join(dir, 's'),
      // None of the thousand is known, so they go on, and only because they are empty they go.
      heads: () => [],
      log: (line) => console.log(line),
      now: () => Date.now() + ahead,
    });
    waited = 0;
    const from = Date.now();
    const { removed } = await cleaner.pass();
    console.log(
      `${what}: ${Date.now() - from} ms, main loop waited ${waited} ms at most, removed ${removed.length}`,
    );
  };
  await run('nothing due');
  ahead = 2 * 24 * 60 * 60 * 1000;
  await run(`${files} files`);
  clearInterval(timer);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
