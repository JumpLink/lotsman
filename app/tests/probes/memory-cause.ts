/**
 * What uses the memory, read from the real `/proc` (ADR 0053): twelve synthetic launchers of 200 MB that look left over
 * from an agent. Prints what it found of them, how long it took and how many programs there are; no other name.
 *
 *   gjsify build tests/probes/memory-cause.ts --app gjs --outfile dist/memory-cause.gjs.mjs
 *   gjsify run dist/memory-cause.gjs.mjs
 */

import '../support/run-folder.ts';

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lookAtMemory, memoryText } from '@lotsman/core';

const COPIES = 12;
const directory = mkdtempSync(join(tmpdir(), 'lotsman-probe-'));
const script = join(directory, 'example-launcher.py');
writeFileSync(script, 'import time\nheld = bytearray(200 * 1024 * 1024)\ntime.sleep(40)\n');
const env = { ...process.env, LOTSMAN_AGENT_GROUP: randomUUID() };
const children = Array.from({ length: COPIES }, () =>
  spawn('python3', [script, '--key=not-to-be-seen'], { env, stdio: 'ignore' }),
);
try {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  for (const shares of [false, true]) {
    const before = Date.now();
    const found = await lookAtMemory({ sessions: () => [], shares: () => shares });
    const ours = found?.programs.find(({ name }) => name === 'example-launcher.py');
    console.log(
      `${shares ? 'with' : 'without'} PSS: ${Date.now() - before} ms, ${found?.programs.length} programs`,
    );
    console.log(
      ours
        ? `  ${ours.count} copies, ${memoryText(ours.bytes)}, ${ours.loose} left over`
        : '  the launchers are not among the largest programs here',
    );
    console.log(`  the key is ${JSON.stringify(found).includes('not-to-be-seen') ? 'VISIBLE' : 'not in it'}`);
  }
} finally {
  for (const child of children) child.kill('SIGKILL');
  rmSync(directory, { recursive: true, force: true });
}
process.exit(0);
