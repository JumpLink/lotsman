/**
 * A second device on loopback for an end-to-end run of `lotsman listen` and the window (ADR 0034 §8):
 * pairs itself with the profile in `LOTSMAN_STATE_DIR` (writes that profile's `devices/devices.json`,
 * creates its identity if there is none), then runs a device node with one synthetic session and one
 * open permission card, and prints every answer it gets. With `start`, the profile resumes that session
 * on a fixture agent through the device tunnel (plan 4.8) and prompts it.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/standin-device.ts --app node --outfile /tmp/standin-device.mjs
 * LOTSMAN_STATE_DIR=/tmp/smoke/state node /tmp/standin-device.mjs   # before `listen` starts
 * ```
 *
 * `STANDIN_PAGE=<file>`: the agent of that session showed this HTML file as a page (ADR 0066), served when it is asked for.
 *
 * Synthetic only: a throwaway identity in memory, a made-up session, no agent. Never point
 * `LOTSMAN_STATE_DIR` at a real profile: the stand-in adds itself there as a paired device.
 */

import { readFileSync } from 'node:fs';

import { DeviceList, PairingSession, PeerEndpoint, generateIdentity, parsePairingUri } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  AgentSession,
  DeviceNode,
  OPENCODE_COMMAND,
  SessionService,
  LinkCaller,
  allowRights,
  checkFragment,
  denyRights,
  fragmentText,
  pageName,
  parseHostInfo,
  serveHostLink,
  type AgentSessionOptions,
  permissionCard,
  type Question,
  type QuestionBook,
} from '@lotsman/core';
import { newSession, type SessionRecord, type TranscriptEntry } from '@lotsman/session';
import { AcpClient } from '@lotsman/acp/client';

import { FixtureAgent } from '../support/fixture-agent.ts';

import { devicePaths, deviceIdentity, readDevices, writeDevices } from '../../src/core/devices-state.ts';
import { sourceOf } from '../support/session-source.ts';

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
allowRights(self.list, profileHere.id, ['view', 'grant', 'reply', 'start']);

const html = process.env['STANDIN_PAGE'] ? readFileSync(process.env['STANDIN_PAGE'], 'utf8') : null;
function shown(page: string): TranscriptEntry {
  const checked = checkFragment(
    {
      title: 'Two plans',
      summary: 'The first takes three days, the second takes two.',
      blocks: [{ kind: 'page', html: '<p>kept apart' }],
    },
    { pages: true },
  );
  if (!checked.ok) throw new Error(checked.problems.join('\n'));
  return {
    kind: 'agent',
    text: `\n\n${fragmentText(checked.fragment)}\n\n`,
    at: at(3),
    toolCallId: 'show-1',
    fragment: { id: 'show-1', data: checked.fragment, page: pageName(page) },
  };
}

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
    ...(html === null ? [] : [shown(html)]),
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

const agent = new FixtureAgent({ permissionOptions: VIEW.options });
const service = new SessionService({
  build: (options: AgentSessionOptions) =>
    new AgentSession({
      ...options,
      open: async (o) => {
        const client = new AcpClient({ transport: agent.transport, gate: o.gate });
        await client.initialize();
        return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
      },
    }),
});

const node: DeviceNode = new DeviceNode({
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
  sessions: {
    ...sourceOf(
      () => [session],
      (_id, name) => (html !== null && name === pageName(html) ? html : null),
    ),
    running: (id) => service.status(id) === 'running',
  },
  // The profile writes to the session (plan 4.8): a host on a fixture agent, the profile as principal.
  tunnels: (deviceId, link) =>
    serveHostLink(link, {
      service,
      optionsFor: (spec) => ({ ...spec }),
      resume: (id) =>
        id === session.id ? { spec: { command: OPENCODE_COMMAND }, session: { id, cwd: session.cwd } } : null,
      info: () => ({
        os: 'linux',
        arch: 'x64',
        home: '/synthetic/project-x',
        agents: [{ id: 'fixture:host', label: 'Fixture agent' }],
      }),
      startFor: ({ agent: id, cwd }) => {
        if (id !== 'fixture:host') throw new Error(`unknown agent ${id}`);
        if (!cwd.startsWith('/synthetic/')) throw new Error(`there is no folder ${cwd} here`);
        return { spec: { command: OPENCODE_COMMAND }, agent: { id: 'fixture', source: 'host' }, cwd };
      },
      principal: () => node.principalOf(deviceId),
    }),
  port: 0,
  host: '127.0.0.1',
  beacon: false,
  log: (line) => console.log(`standin-device: ${line}`),
});
const port = await node.start();
profile.list.addAddress(self.identity.deviceId, `127.0.0.1:${port}`);
// `STANDIN_ASK_START=1`: the profile does not give the stand-in `start`; the stand-in then asks to
// start a session there, so the window asks its person (plan 4.7).
const askStart = process.env['STANDIN_ASK_START'] === '1';
if (askStart) {
  allowRights(profile.list, self.identity.deviceId, ['view']);
  denyRights(profile.list, self.identity.deviceId, ['start']);
}
writeDevices(paths, profile.list);
if (askStart)
  void (async () => {
    while (!node.connected(profileHere.id)) await new Promise((r) => setTimeout(r, 500));
    const caller = new LinkCaller(node.openTunnel(profileHere.id));
    try {
      const info = parseHostInfo(await caller.call('info'));
      const agent = info?.agents[0]?.id;
      if (!agent) throw new Error('the profile offers no agent');
      console.log(`standin-device: asking to start ${agent} in /tmp`);
      await caller.call('start', { agent, cwd: '/tmp' });
      console.log('standin-device: START ALLOWED');
    } catch (error) {
      console.log(`standin-device: START REFUSED ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
console.log(`standin-device: paired as ${self.identity.deviceId.slice(0, 8)}, listening on ${port}`);
const stop = (): void => void node.stop().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
