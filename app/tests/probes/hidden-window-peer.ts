/**
 * The other device of `hidden-window.ts`: fills an empty profile (`LOTSMAN_PROBE_DIR`) with sessions of its own,
 * pairs with it over loopback and then behaves like a PC with its window open. Synthetic throughout.
 *
 * - It serves `LOTSMAN_PROBE_THERE` sessions (default 120), and one of them moves every
 *   `LOTSMAN_PROBE_MOVE_MS` (default 5000), as when agents work there; `0`: nothing moves.
 * - It asks the profile for its list every `LOTSMAN_PROBE_ASK_MS` (default 10000); `0`: never.
 * - A line on stdin is a command: `ask` opens a question here, which the profile must hear of, and `answer` closes
 *   it, as when the person answered here.
 *
 * Prints how many lists it served and how often it was told that nothing changed, as JSON, on every command.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { DeviceList, generateIdentity, PairingSession, parsePairingUri, PeerEndpoint } from '@gjsify/peer';
import { allowRights, DEVICES_APP_ID, DeviceNode, type Question } from '@lotsman/core';
import { newSession, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { deviceIdentity, devicePaths, readDevices, writeDevices } from '../../src/core/devices-state.ts';
import { sourceOf } from '../support/session-source.ts';

const env = (name: string, otherwise: number): number =>
  Number(process.env[`LOTSMAN_PROBE_${name}`] ?? otherwise);
const dir = process.env['LOTSMAN_PROBE_DIR'];
if (!dir) throw new Error('set LOTSMAN_PROBE_DIR to an empty directory');
const [here, there, moveMs, askMs] = [
  env('HERE', 42),
  env('THERE', 120),
  env('MOVE_MS', 5000),
  env('ASK_MS', 10_000),
];

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const turn = (i: number): TranscriptEntry[] => [
  { kind: 'user', text: `Synthetic question ${i}`, at: ago(i), prompt: true },
  { kind: 'agent', text: `Synthetic answer ${i}. ${'More synthetic words. '.repeat(20)}`, at: ago(i) },
];
/** Titles, folders and children in the proportions of a real list: about 700 bytes of JSON a session. */
const session = (id: string, i: number, parents: string): SessionRecord => ({
  ...newSession({
    id,
    agent: 'stand-in',
    cwd: `/synthetic/project-${i % 9}`,
    title: `Synthetic session ${i}: a title as long as the ones agents write themselves`,
    at: ago(i * 47),
  }),
  ...(i % 4 === 3 ? { parent: `${parents}${i - 1}` } : {}),
  turns: turn(i),
});

// The profile's own sessions, in the store's layout.
const data = join(dir, 'data');
mkdirSync(join(data, 'sessions.d'), { recursive: true, mode: 0o700 });
writeFileSync(join(data, 'sessions.json'), '{"version":2,"layout":"sessions.d"}\n');
for (let i = 0; i < here; i++) {
  const { turns, ...head } = session(`ses_here_${i}`, i, 'ses_here_');
  writeFileSync(join(data, 'sessions.d', `${head.id}.json`), `${JSON.stringify(head, null, 2)}\n`);
  writeFileSync(
    join(data, 'sessions.d', `${head.id}.jsonl`),
    turns.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
  );
}

// Paired as a person would do it: the profile shows a code, this device scans it.
const state = join(dir, 'state');
mkdirSync(state, { recursive: true, mode: 0o700 });
const paths = devicePaths(state);
const profile = { identity: deviceIdentity(paths), list: readDevices(paths) };
const self = { identity: generateIdentity(), list: new DeviceList() };
// Answered questions stay a week in the store that is looked at every second.
const asks = Array.from({ length: 40 }, (_, i) => ({
  id: `W${i + 1}`,
  user: 'window',
  task: 'window',
  kind: 'permission',
  sessionId: `ses_here_${i}`,
  action: { tool: 'synthetic', kind: 'execute', digest: '0'.repeat(64) },
  text: `Allow once: synthetic ${'words of a synthetic command '.repeat(30)}`,
  createdAt: ago(60 + i),
  expiresAt: ago(-600),
  status: 'answered',
  answer: 'yes',
  answeredAt: ago(59 + i),
  resolution: 'allowed once in the window',
}));
writeFileSync(join(state, 'questions.json'), JSON.stringify(asks, null, 2), { mode: 0o600 });
let pairing: PairingSession | undefined;
const shower = new PeerEndpoint({
  identity: profile.identity,
  app: DEVICES_APP_ID,
  name: 'Synthetic phone',
  devices: profile.list,
  pairing: () => pairing,
});
const shown = await shower.listen(0, '127.0.0.1');
pairing = new PairingSession({
  app: DEVICES_APP_ID,
  deviceId: profile.identity.deviceId,
  fingerprint: profile.identity.fingerprint,
  name: 'Synthetic phone',
  addresses: [`127.0.0.1:${shown}`],
});
const scanner = new PeerEndpoint({
  identity: self.identity,
  app: DEVICES_APP_ID,
  name: 'Synthetic PC',
  devices: self.list,
});
await scanner.pair(parsePairingUri(pairing.uri));
await scanner.close();
await shower.close();
const phone = self.list.list()[0]!.id;
allowRights(self.list, phone, ['view', 'grant', 'reply', 'start']);

let sessions = Array.from({ length: there }, (_, i) => session(`ses_there_${i}`, i, 'ses_there_'));
let questions: Question[] = [];
let served = 0;
const source = sourceOf(() => sessions);
const node = new DeviceNode({
  identity: self.identity,
  devices: self.list,
  name: 'Synthetic PC',
  questions: { read: () => questions, write: (next) => void (questions = next) },
  answer: () => Promise.reject(new Error('nothing to answer here')),
  sessions: {
    ...source,
    heads: () => (served++, source.heads()),
    running: (id) => process.env['LOTSMAN_PROBE_RUNNING'] === '1' && id === 'ses_there_1',
  },
  port: 0,
  host: '127.0.0.1',
});
profile.list.addAddress(self.identity.deviceId, `127.0.0.1:${await node.start()}`);
allowRights(profile.list, self.identity.deviceId, ['view', 'grant', 'reply', 'start']);
writeDevices(paths, profile.list);
console.log(JSON.stringify({ ready: true, listBytes: JSON.stringify(sessions).length }));

let moved = 0;
if (moveMs > 0)
  setInterval(() => {
    moved++;
    const at = new Date().toISOString();
    sessions = sessions.map((record, i) => (i === moved % 3 ? { ...record, updatedAt: at } : record));
  }, moveMs);
let asked = 0;
if (askMs > 0)
  setInterval(() => {
    if (!node.connected(phone)) return;
    asked++;
    node.listSessions(phone).catch((error: unknown) => console.error(String(error)));
  }, askMs);

createInterface({ input: process.stdin }).on('line', (command) => {
  if (command === 'ask') {
    const at = new Date().toISOString();
    questions = [
      ...questions,
      {
        id: `W${questions.length + 1}`,
        user: 'window',
        task: 'window',
        kind: 'reply',
        sessionId: 'ses_there_0',
        action: null,
        text: 'Which synthetic colour?',
        createdAt: at,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        status: 'open',
        answer: null,
        answeredAt: null,
        resolution: null,
      },
    ];
  }
  if (command === 'answer')
    questions = questions.map((question) => ({
      ...question,
      status: 'answered',
      answer: 'yes',
      answeredAt: new Date().toISOString(),
      resolution: 'answered here',
    }));
  console.log(JSON.stringify({ served, asked, moved, connected: node.connected(phone) }));
});
