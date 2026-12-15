/**
 * A second device on loopback for an end-to-end run of `lotsman listen` and the window (ADR 0034 §8):
 * pairs itself with the profile in `LOTSMAN_STATE_DIR` (writes that profile's `devices/devices.json`,
 * creates its identity if there is none), then runs a device node with one synthetic session and one
 * open permission card, and prints every answer it gets.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/standin-device.ts --app node --outfile /tmp/standin-device.mjs
 * LOTSMAN_STATE_DIR=/tmp/smoke/state node /tmp/standin-device.mjs   # before `listen` starts
 * ```
 *
 * Synthetic only: a throwaway identity in memory, a made-up session, no agent. Never point
 * `LOTSMAN_STATE_DIR` at a real profile: the stand-in adds itself there as a paired device.
 */

import { DeviceList, PairingSession, PeerEndpoint, generateIdentity, parsePairingUri } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DeviceNode,
  allowRights,
  permissionCard,
  type Question,
  type QuestionBook,
} from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';

import { devicePaths, deviceIdentity, readDevices, writeDevices } from '../../src/core/devices-state.ts';

const stateDir = process.env['LOTSMAN_STATE_DIR'];
if (!stateDir) {
  console.error('standin-device: set LOTSMAN_STATE_DIR to a throwaway profile');
  process.exit(2);
}
const NAME = 'Stand-in Laptop';
const paths = devicePaths(stateDir);
const profile = { identity: deviceIdentity(paths), list: readDevices(paths) };
const self = { identity: generateIdentity(), list: new DeviceList() };

// Pairing as a person would do it, over loopback: the profile shows a code, the stand-in scans it.
let pairing: PairingSession | undefined;
const shower = new PeerEndpoint({
  identity: profile.identity,
  app: DEVICES_APP_ID,
  name: 'Smoke Desktop',
  devices: profile.list,
  pairing: () => pairing,
});
const showPort = await shower.listen(0, '127.0.0.1');
pairing = new PairingSession({
  app: DEVICES_APP_ID,
  deviceId: profile.identity.deviceId,
  fingerprint: profile.identity.fingerprint,
  name: 'Smoke Desktop',
  addresses: [`127.0.0.1:${showPort}`],
});
const scanner = new PeerEndpoint({
  identity: self.identity,
  app: DEVICES_APP_ID,
  name: NAME,
  devices: self.list,
});
await scanner.pair(parsePairingUri(pairing.uri));
await scanner.close();
await shower.close();

const profileHere = self.list.list()[0]!;
// The profile may see this device's sessions and decide its cards.
allowRights(self.list, profileHere.id, ['view', 'grant', 'reply']);

const at = (s: number): string => new Date(Date.now() - 60_000 + s * 1000).toISOString();
const session: SessionRecord = {
  ...newSession({
    id: 'ses_standin',
    agent: 'stand-in',
    cwd: '/synthetic/project-x',
    title: 'Synthetic refactor',
    at: at(0),
  }),
  turns: [
    { kind: 'user', text: 'Tidy up the synthetic module, please.', at: at(1) },
    { kind: 'agent', text: 'I will run the synthetic formatter first.', at: at(2) },
  ],
};
const VIEW = {
  tool: 'synthetic_formatter',
  kind: 'execute',
  locations: ['/synthetic/project-x'],
  rawInput: '{"cmd":"format"}',
  options: [
    { optionId: 'allow', kind: 'allow_once' as const, name: 'Allow' },
    { optionId: 'reject', kind: 'reject_once' as const, name: 'Reject' },
  ],
};
let questions: Question[] = [
  {
    id: 'W1',
    user: 'window',
    task: 'Synthetic refactor',
    kind: 'permission',
    sessionId: 'ses_standin',
    action: { tool: VIEW.tool, kind: VIEW.kind, digest: 'd'.repeat(64) },
    text: 'Allow synthetic_formatter?',
    createdAt: at(3),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    status: 'open',
    answer: null,
    answeredAt: null,
    resolution: null,
    card: permissionCard(VIEW),
  },
];
const book: QuestionBook = {
  read: () => questions.map((q) => ({ ...q })),
  write: (next) => void (questions = next),
};

const node = new DeviceNode({
  identity: self.identity,
  devices: self.list,
  name: NAME,
  questions: book,
  answer: async (id, text) => {
    console.log(`standin-device: ANSWERED ${id} ${text}`);
    questions = questions.map((q) =>
      q.id === id
        ? {
            ...q,
            status: 'answered',
            answer: text === 'no' ? 'no' : 'yes',
            answeredAt: new Date().toISOString(),
          }
        : q,
    );
    return { mode: 'allowed', message: `${id} allowed`, question: null, run: null };
  },
  sessions: { records: () => [session], running: () => false },
  port: 0,
  host: '127.0.0.1',
  beacon: false,
  log: (line) => console.log(`standin-device: ${line}`),
});
const port = await node.start();
profile.list.addAddress(self.identity.deviceId, `127.0.0.1:${port}`);
writeDevices(paths, profile.list);
console.log(`standin-device: paired as ${self.identity.deviceId.slice(0, 8)}, listening on ${port}`);
const stop = (): void => void node.stop().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
