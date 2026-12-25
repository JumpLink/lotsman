/**
 * One temporary folder for everything a test run or probe makes, removed when the program ends. Import it FIRST.
 *
 * The tests make their folders with `mkdtempSync(join(tmpdir(), …))`, and a few of every run stayed behind: 29 folders
 * each time, thousands after some days, in memory where `/tmp` is a tmpfs. `TMPDIR` also reaches the programs a
 * test starts. `LOTSMAN_KEEP_TEST_FILES=1` keeps the folder and names it, to look into after a failure.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Not `tmpdir()`: on GJS that is `g_get_tmp_dir`, which keeps its first answer, so asking here would fix the old one.
// The name is short, because sockets are made below it and their path ends at 108 bytes.
const folder = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'lt-'));
process.env.TMPDIR = folder;

function tidy(): void {
  if (process.env.LOTSMAN_KEEP_TEST_FILES === '1') return console.log(`test files kept in ${folder}`);
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Something still writes into it; what is left is one folder and no reason to fail a run.
  }
}

process.on('exit', tidy);

// The probes leave through GJS's own exit, which knows nothing of `process`.
const system = (globalThis as { imports?: { system?: { exit(code: number): never } } }).imports?.system;
if (system) {
  const exit = system.exit;
  system.exit = (code) => {
    tidy();
    return exit.call(system, code);
  };
}
