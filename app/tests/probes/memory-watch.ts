/**
 * The memory watchdog on real processes (ADR 0050): two small synthetic "agents", and marks so high that this
 * device counts as out of memory. No real pressure, and nothing but what this script started can be ended.
 *
 *   gjsify build tests/probes/memory-watch.ts --app gjs --outfile dist/memory-watch.gjs.mjs
 *   gjsify run dist/memory-watch.gjs.mjs            # each agent in a scope with a 200 MB limit
 *   LOTSMAN_PROBE_PLAIN=1 gjsify run dist/memory-watch.gjs.mjs   # as in a Flatpak: without scopes
 */

import '../support/run-folder.ts';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  groupBytes,
  liveAgentGroups,
  measureAgents,
  memoryText,
  openAgent,
  outOfMemoryOf,
  setSessionScopes,
} from '@lotsman/core';

import { memoryNotice } from '../../src/core/memory-notice.ts';
import { readMemory, startMemoryWatch } from '../../src/core/memory-watch.ts';

const MIB = 1024 ** 2;
const plain = process.env['LOTSMAN_PROBE_PLAIN'] === '1';
const began = Date.now();
const say = (line: string) => console.log(`${((Date.now() - began) / 1000).toFixed(1)} s  ${line}`);

if (!plain)
  setSessionScopes({
    slice: 'app-lotsmantest.slice',
    limits: {
      session: { memoryHigh: 195 * MIB, memoryMax: 200 * MIB, swapMax: 0, tasksMax: 50 },
      all: { memoryMax: 500 * MIB, swapMax: 0, tasksMax: 200 },
    },
  });

/** Holds `mib` in a child that left the process group, and never answers the handshake. */
const agent = (id: string, mib: number) => {
  const hold = `import time; held = bytearray(${mib} * 1024 * 1024); time.sleep(50)`;
  return openAgent({
    command: { id, title: id, program: 'sh', args: ['-c', `setsid python3 -c '${hold}' & wait`] },
    gate: {} as never,
  }).then(
    () => undefined,
    (error: unknown) => {
      const ended = outOfMemoryOf(error);
      say(ended ? `${id}: out of memory, ${memoryText(ended.peakBytes ?? 0)}` : `${id}: ${String(error)}`);
    },
  );
};

const available = readMemory()!.available;
const watch = startMemoryWatch({
  service: { restIdle: async () => 0, agentSessions: () => [] },
  stateDir: mkdtempSync(join(tmpdir(), 'lotsman-probe-state-')),
  marks: { tight: available * 6, veryTight: available * 5, emergency: available * 4, share: 0 },
  claims: mkdtempSync(join(tmpdir(), 'lotsman-probe-')),
  onState: (state) => say(`stage ${state.stage}: ${memoryNotice(state)}`),
  log: say,
});
const large = agent('large', 100);
const newest = agent('newest', 30);
await new Promise((resolve) => setTimeout(resolve, 2000));
const before = Date.now();
const measured = await measureAgents(liveAgentGroups());
say(`measured in ${Date.now() - before} ms`);
for (const [group, memory] of measured)
  say(`${group.name}: ${memoryText(groupBytes(memory))}, ${group.cgroup() ? 'in its scope' : 'by its id'}`);
await large;
await new Promise((resolve) => setTimeout(resolve, 3000));
say(`still there: ${liveAgentGroups().map((group) => group.name)}`);
watch?.close();
for (const group of liveAgentGroups()) await group.stopForMemory(0);
await newest;
process.exit(0);
