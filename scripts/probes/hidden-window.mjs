/**
 * Runs `app/tests/probes/hidden-window.ts` on a throwaway profile: what a window costs that nobody sees.
 *
 * ```sh
 * cd app
 * ../node_modules/.bin/gjsify build tests/probes/hidden-window.ts --app gjs --profile development --outfile dist/hidden-window.gjs.mjs
 * ../node_modules/.bin/gjsify build tests/probes/hidden-window-peer.ts --app node --outfile dist/hidden-window-peer.mjs
 * node ../scripts/probes/hidden-window.mjs <werkstatt>/scripts/headless-run [bundle]
 * ```
 *
 * It runs in a network of its own (`unshare`, a dummy interface): the device beacon of a probe must not reach the
 * person's devices, which would have to check its signature, and theirs must not be counted here.
 *
 * `LOTSMAN_PROBE_HIDE=lock|minimize|none`, `LOTSMAN_PROBE_SECONDS`, and the peer's knobs as its file says. Prints
 * one JSON object. `LOTSMAN_PROBE_WAIT=1` measures what a person waits for instead of the cost; `served` then says
 * how many lists the other device was asked for up to that step. With `LOTSMAN_PROBE_MAX_MS` it exits 1 when the main thread computed more than that per second.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [runner, bundle = 'dist/hidden-window.gjs.mjs'] = process.argv.slice(2);
if (!runner) throw new Error('usage: hidden-window.mjs <headless-run> [bundle]');
if (!process.env.LOTSMAN_PROBE_NETWORK) {
  const setUp =
    'ip link set lo up && ip link add lan0 type dummy && ip addr add 192.0.2.5/24 dev lan0 && ' +
    'ip link set lan0 up && ip route add default via 192.0.2.1 && exec "$@"';
  const { status } = spawnSync(
    'unshare',
    [
      '--map-current-user',
      '--keep-caps',
      '--net',
      'sh',
      '-c',
      setUp,
      'sh',
      process.execPath,
      ...process.argv.slice(1),
    ],
    { stdio: 'inherit', env: { ...process.env, LOTSMAN_PROBE_NETWORK: 'own' } },
  );
  process.exit(status ?? 1);
}
const dir = mkdtempSync(join(tmpdir(), 'lotsman-hidden-window-'));
const env = {
  ...process.env,
  LOTSMAN_PROBE_DIR: dir,
  LOTSMAN_DATA_DIR: join(dir, 'data'),
  LOTSMAN_STATE_DIR: join(dir, 'state'),
  // Nothing of the person's own: no settings, no agents' folders, no cache.
  HOME: dir,
  XDG_DATA_HOME: join(dir, 'xdg-data'),
  XDG_CONFIG_HOME: join(dir, 'xdg-config'),
  XDG_STATE_HOME: join(dir, 'xdg-state'),
  XDG_CACHE_HOME: join(dir, 'xdg-cache'),
  LOTSMAN_APP_AGENT: 'stand-in',
  LOTSMAN_APP_NO_OPTIONS_PROBE: '1',
};
const peer = spawn('node', ['dist/hidden-window-peer.mjs'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: peer.stdout });
const nextLine = () => new Promise((done) => lines.once('line', done));
let code = 1;
try {
  await nextLine();
  const window = spawn(
    resolve(runner),
    ['--size', '360x720', '--', resolve('../node_modules/.bin/gjsify'), 'run', bundle],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let result = null;
  const log = [];
  const said = {};
  for (const stream of [window.stdout, window.stderr])
    createInterface({ input: stream }).on('line', (line) => {
      if (process.env.LOTSMAN_PROBE_LOG) console.error(line);
      if (line.startsWith('PROBE ')) result = JSON.parse(line.slice(6));
      else if (line.startsWith('PROBE-SAY ')) {
        const command = line.slice(10);
        void nextLine().then((state) => (said[command] = JSON.parse(state).served));
        peer.stdin.write(`${command}\n`);
      } else log.push(line);
    });
  // A probe that hangs is a failed one.
  const late = setTimeout(
    () => (log.push('it took too long'), window.kill()),
    (Number(process.env.LOTSMAN_PROBE_SECONDS ?? 40) + 60) * 1000,
  );
  await new Promise((done) => window.on('close', done));
  clearTimeout(late);
  if (!result || result.problem) {
    console.error(log.slice(-20).join('\n'));
    throw new Error(result?.problem ?? 'the window ended without a result');
  }
  peer.stdin.write('state\n');
  result.peer = JSON.parse(await nextLine());
  if (Object.keys(said).length > 0) result.served = said;
  console.log(JSON.stringify(result, null, 1));
  const most = Number(process.env.LOTSMAN_PROBE_MAX_MS ?? Infinity);
  code = result.mainMsPerSecond > most ? 1 : 0;
} finally {
  peer.kill();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
