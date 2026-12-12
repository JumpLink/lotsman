/**
 * Does every conversation's capture hear, not only the first of a process? The app's echo canceller
 * is loaded four times in a row, and each time its source is captured at once, the way a conversation
 * does. Before the canceller waited for the microphone's link, every capture after the first of a
 * process got one chunk and then nothing: "Listening…" and no reaction.
 *
 * **Silent**: nothing is played, and no speech model is loaded. A capture counts as hearing when the
 * microphone delivers chunks; a quiet room delivers them too. It touches the session's PipeWire only
 * the way the app does (a module in a `pw-cli` child, gone when it exits).
 *
 * A capture of the default microphone runs first: the first capture of a process is slow to open,
 * which hid the fault from a probe that only ever opened one.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/echo-cancel-repeat.ts --app gjs --outfile /tmp/ec-repeat.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/ec-repeat.gjs.mjs
 * ```
 *
 * Exits 1 when a capture is deaf, 2 when the host has no canceller to test (no `pw-cli`, no module,
 * no microphone).
 */
import process from 'node:process';

import { pipewireEchoCancel } from '../../src/frontends/gui/echo-cancel.ts';
import { loadGjsify } from '../../src/frontends/gui/dictation-engine.ts';

const LOADS = 4;
const LISTEN_MS = 1500;
/** A live capture delivers about 190 chunks a second; a deaf one delivered exactly one. */
const HEARING_CHUNKS = 20;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const { microphone } = await loadGjsify();

async function chunksFrom(deviceId: string | undefined): Promise<number> {
  const source = microphone.open(deviceId);
  source.start();
  let chunks = 0;
  void (async () => {
    while ((await source.read()) !== null) chunks++;
  })();
  await sleep(LISTEN_MS);
  source.stop();
  return chunks;
}

const canceller = pipewireEchoCancel({});
if (!canceller) {
  console.log('no echo canceller on this host');
  process.exit(2);
}
console.log(`default microphone: ${await chunksFrom(undefined)} chunks`);
let deaf = 0;
for (let load = 1; load <= LOADS; load++) {
  if (!(await canceller.open()) || canceller.target === null) {
    console.log(`load ${load}: the canceller did not open`);
    process.exit(2);
  }
  const chunks = await chunksFrom(canceller.target);
  canceller.close();
  const hears = chunks >= HEARING_CHUNKS;
  if (!hears) deaf++;
  console.log(`load ${load}: ${chunks} chunks in ${LISTEN_MS} ms — ${hears ? 'hears' : 'DEAF'}`);
  await sleep(500);
}
console.log(deaf === 0 ? `ok: all ${LOADS} captures hear` : `FAILED: ${deaf} of ${LOADS} captures deaf`);
process.exit(deaf === 0 ? 0 : 1);
