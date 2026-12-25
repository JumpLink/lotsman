/**
 * Who uses the processor (ADR 0063), on real processes: a synthetic "agent" that starts a scope of its own and, with
 * an image, a container. Each is held to a part of a processor, so the device is never overloaded.
 *
 *   gjsify build tests/probes/processor-use.ts --app gjs --outfile dist/processor-use.gjs.mjs
 *   LOTSMAN_PROBE_IMAGE=<a local image with sh> systemd-run --user --scope -p CPUQuota=200% -p MemoryMax=2G \
 *     gjsify run dist/processor-use.gjs.mjs
 *
 * Its scope and the container are groups of their own, so the outer limit does not reach them; they have
 * 80 and 60 % of one processor. Takes about 25 s and exits 1 when something is attributed wrongly.
 */

import '../support/run-folder.ts';

import { spawnSync } from 'node:child_process';

import { liveAgentGroups, lookAtProcessor, openAgent, setSessionScopes } from '@lotsman/core';

import { processorNow, readPressure } from '../../src/core/processor-watch.ts';

const MIB = 1024 ** 2;
const image = process.env['LOTSMAN_PROBE_IMAGE'];
/** Ends by itself. Not `timeout`: as the first process of a container that gives up at once. */
const LOOPS = 'for i in 1 2 3 4 5 6; do (while :; do :; done) & done; sleep 25; kill 0';
const name = `lotsman-probe-${process.pid}`;

setSessionScopes({
  slice: 'app-lotsmantest.slice',
  limits: {
    session: { memoryHigh: 195 * MIB, memoryMax: 200 * MIB, swapMax: 0, tasksMax: 60 },
    all: { memoryMax: 500 * MIB, swapMax: 0, tasksMax: 200 },
  },
});

/** Never answers the handshake; what it started is all this is about. */
const script = [
  `systemd-run --user --scope --quiet -p CPUQuota=80% -p MemoryMax=200M sh -c '${LOOPS}' &`,
  ...(image
    ? [
        `podman run --rm --name ${name} --cpus 0.6 --memory 100m --network none --pull never ${image} ` +
          `sh -c '${LOOPS}' &`,
      ]
    : []),
  'sleep 40',
].join('\n');
void openAgent({
  command: { id: 'synthetic', title: 'synthetic', program: 'sh', args: ['-c', script] },
  gate: {} as never,
}).catch(() => undefined);

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
await wait(6000);
const [group] = liveAgentGroups();
const began = Date.now();
let longest = 0;
let last = Date.now();
const beat = setInterval(() => {
  longest = Math.max(longest, Date.now() - last);
  last = Date.now();
}, 5);
const users = await lookAtProcessor(6, () => [{ group: group!.id, session: 'ses_synthetic', idle: false }]);
clearInterval(beat);
console.log(`looked for ${Date.now() - began} ms, the main loop waited ${longest} ms at most`);
for (const user of users)
  console.log(
    `  ${user.kind}${user.kind === 'session' ? ` ${user.session}` : ''}: ${user.threads.toFixed(2)} threads`,
  );
console.log(`pressure ${JSON.stringify(readPressure())}, now ${JSON.stringify(await processorNow())}`);

const mine = users.find((user) => user.kind === 'session')?.threads ?? 0;
const expected = image ? 1.4 : 0.8;
const right = mine > expected * 0.8 && mine < expected * 1.25;
console.log(
  right ? 'ok: all of it is the session’s' : `WRONG: ${mine.toFixed(2)} instead of ${expected} threads`,
);
const code = right ? 0 : 1;
await group?.end(500);
// A container outlives whoever started it.
if (image) spawnSync('podman', ['rm', '-f', '-t', '0', name], { stdio: 'ignore' });
process.exit(code);
