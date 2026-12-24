/**
 * What a paired device's requests cost the device that serves them: time, reads and bytes per `s.list` and
 * `s.read`, over a synthetic store of about 200 sessions and 100 MB, through two real nodes on loopback.
 *
 * Every request is made with the store behind it as it was and as it is: `before` answers from a pass over all
 * transcripts (`SessionStore.all`, what the node did until 2026-12), `after` from `ownSessions`. "blocked" is
 * the longest the main loop stood still, which is what every chat of the process feels. While a session is
 * written (`streaming`), one line is appended before each request, by another store object. The middle of
 * five requests is printed, and the first one's time, which for a long transcript counts its lines once.
 *
 * The store is made in `app/dist/store-reads/` and removed again. **Exits 1** when a list or an unchanged read
 * reads more than `MAX_BYTES`. Reads are counted by the system (`/proc/self/io`), so Linux only. Both nodes run
 * in this process, so the time holds the work of the asking side as well. About 20 s.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/store-reads.ts --app gjs --outfile app/dist/store-reads.gjs.mjs
 * ./node_modules/.bin/gjsify run app/dist/store-reads.gjs.mjs
 * ```
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DeviceList, generateIdentity, PairingSession, parsePairingUri, PeerEndpoint } from '@gjsify/peer';
import { allowRights, DEVICES_APP_ID, DeviceNode, type SessionSource } from '@lotsman/core';
import {
  createSessionStore,
  forPrincipal,
  listedOf,
  LOCAL_PRINCIPAL,
  newSession,
  SETTLED_MS,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';

import { ownSessions } from '../../src/core/own-sessions.ts';
import { tailOf } from '../support/session-source.ts';

const SESSIONS = 200;
/** The session that is read is a long one, about 8 MB. */
const LONG_LINES = 10_000;
const LINES = 480;
const LONG = 'ses_0';
const ROUNDS = 5;
/** Two hundred heads have about 80 KB, a snapshot of 150 lines about 130 KB. */
const MAX_BYTES = 1_000_000;

const dir = join('app', 'dist', 'store-reads');
const file = join(dir, 'sessions.json');
const at = (seconds: number): string => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const WORDS = 'synthetic words of an answer '.repeat(30);
const line = (i: number): TranscriptEntry => ({
  kind: i % 8 === 0 ? 'user' : 'agent',
  text: `${i} ${WORDS}`,
  at: at(i),
});

function makeStore(): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'sessions.d'), { recursive: true });
  writeFileSync(file, '{"version":2,"layout":"sessions.d"}\n');
  const lines = Array.from({ length: LONG_LINES }, (_, i) => `${JSON.stringify(line(i))}\n`);
  for (let s = 0; s < SESSIONS; s++) {
    const id = `ses_${s}`;
    const { turns: _turns, ...head } = newSession({
      id,
      agent: 'stand-in',
      cwd: `/synthetic/project-${s % 9}`,
      // One in ten has no title of its own and is named by its first answer.
      title: s % 10 === 3 ? null : `Synthetic session ${s}`,
      at: at(s),
    });
    // Half have a title of the agent's, which is weighed against the first prompt.
    const titled = s % 2 === 0 ? { ...head, agentTitle: `Work on part ${s}` } : head;
    writeFileSync(join(dir, 'sessions.d', `${id}.json`), `${JSON.stringify(titled, null, 2)}\n`);
    writeFileSync(
      join(dir, 'sessions.d', `${id}.jsonl`),
      lines.slice(0, id === LONG ? LONG_LINES : LINES).join(''),
    );
  }
}

/** The node's answers as they were made before: every request a pass over every transcript. */
function wholePass(store: SessionStore): SessionSource {
  const records = () => forPrincipal(store.all(), LOCAL_PRINCIPAL);
  return {
    heads: () => records().map(listedOf),
    tail: (id, window) => {
      const record = records().find((candidate) => candidate.id === id);
      return record && tailOf(store.get(id) ?? record, window);
    },
  };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const io = (): { reads: number; bytes: number } => {
  const text = readFileSync('/proc/self/io', 'utf8');
  const of = (key: string): number => Number(new RegExp(`${key}: (\\d+)`).exec(text)?.[1]);
  return { reads: of('syscr'), bytes: of('rchar') };
};

let failed = false;
async function measure(name: string, limit: boolean, body: () => Promise<unknown>, first?: () => void) {
  const all: { ms: number; blocked: number; reads: number; bytes: number }[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    first?.();
    let blocked = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      blocked = Math.max(blocked, performance.now() - last);
      last = performance.now();
    }, 1);
    const from = io();
    const started = performance.now();
    await body();
    const ms = performance.now() - started;
    const to = io();
    await pause(5);
    clearInterval(beat);
    all.push({ ms, blocked, reads: to.reads - from.reads, bytes: to.bytes - from.bytes });
  }
  const middle = (of: (one: (typeof all)[number]) => number): number =>
    all.map(of).sort((x, y) => x - y)[Math.floor(ROUNDS / 2)]!;
  const bytes = middle((one) => one.bytes);
  const over = limit && bytes > MAX_BYTES;
  if (over) failed = true;
  console.log(
    `${name.padEnd(34)} ${middle((one) => one.ms)
      .toFixed(1)
      .padStart(7)} ms (first ${all[0]!.ms.toFixed(1).padStart(5)})  blocked ` +
      `${middle((one) => one.blocked)
        .toFixed(0)
        .padStart(4)} ms  ${String(middle((one) => one.reads)).padStart(6)} reads  ` +
      `${(bytes / 1e6).toFixed(2).padStart(7)} MB${over ? '  TOO MUCH' : ''}`,
  );
}

async function pair() {
  const side = () => ({ identity: generateIdentity(), list: new DeviceList() });
  const [a, b] = [side(), side()];
  let session: PairingSession | undefined;
  const shower = new PeerEndpoint({
    identity: a.identity,
    app: DEVICES_APP_ID,
    name: 'Origin',
    devices: a.list,
    pairing: () => session,
  });
  const port = await shower.listen(0, '127.0.0.1');
  session = new PairingSession({
    app: DEVICES_APP_ID,
    deviceId: a.identity.deviceId,
    fingerprint: a.identity.fingerprint,
    name: 'Origin',
    addresses: [`127.0.0.1:${port}`],
  });
  const scanner = new PeerEndpoint({
    identity: b.identity,
    app: DEVICES_APP_ID,
    name: 'Viewer',
    devices: b.list,
  });
  await scanner.pair(parsePairingUri(session.uri));
  await scanner.close();
  await shower.close();
  return { a, b };
}

async function run(): Promise<void> {
  makeStore();
  const { a, b } = await pair();
  const viewerId = a.list.list()[0]!.id;
  const originId = b.list.list()[0]!.id;
  allowRights(a.list, viewerId, ['view']);
  const store = createSessionStore(file);
  const writer = createSessionStore(file);
  const sources = { before: wholePass(store), after: ownSessions(store) };
  let source: SessionSource = sources.before;
  const node = (own: typeof a, name: string, sessions?: SessionSource): DeviceNode =>
    new DeviceNode({
      identity: own.identity,
      devices: own.list,
      name,
      questions: { read: () => [], write: () => undefined },
      answer: () => Promise.reject(new Error('no question here')),
      port: 0,
      host: '127.0.0.1',
      beacon: false,
      ...(sessions ? { sessions } : {}),
    });
  const origin = node(a, 'Origin', {
    heads: () => source.heads(),
    tail: (id, window) => source.tail(id, window),
  });
  const viewer = node(b, 'Viewer');
  b.list.addAddress(originId, `127.0.0.1:${await origin.start()}`);
  await viewer.start();
  try {
    while (!viewer.connected(originId)) await pause(20);
    let lines = LONG_LINES;
    const stream = (): void => {
      writer.appendMany(new Map([[LONG, [line(lines)]]]));
      lines++;
    };
    const started = performance.now();
    ownSessions(createSessionStore(file)).heads();
    console.log(`first list of a process: ${(performance.now() - started).toFixed(1)} ms`);
    for (const which of ['before', 'after'] as const) {
      source = sources[which];
      const after = which === 'after';
      // Past the time in which a directory just touched is not relied on (`SETTLED_MS`), as between two polls.
      await pause(SETTLED_MS + 100);
      await measure(`${which}  s.list, nothing changed`, after, () => viewer.listSessions(originId));
      await measure(`${which}  s.list, one streaming`, after, () => viewer.listSessions(originId), stream);
      await measure(`${which}  s.read, snapshot`, after, () => viewer.readSession(originId, LONG));
      await measure(`${which}  s.read, nothing new`, after, () => viewer.readSession(originId, LONG, lines));
      const follow = () => viewer.readSession(originId, LONG, lines - 1);
      await measure(`${which}  s.read, one streaming`, after, follow, stream);
    }
  } finally {
    await viewer.stop();
    await origin.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

run()
  .catch((error: unknown) => {
    console.error(error);
    failed = true;
  })
  .finally(() => process.exit(failed ? 1 : 0));
