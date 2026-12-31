/**
 * Sessions of other devices (ADR 0034, plan 4.1–4.2): two peer nodes on loopback. The origin serves
 * `s.list` and `s.read` from synthetic records only with `view`, checked per call; a window question
 * crosses with its session and its card (no `*_always`); the viewer's `RemoteSessions` follows a
 * transcript in memory. Real TLS channels, synthetic devices and sessions, no beacon.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DeviceList,
  MAX_MESSAGE_BYTES,
  PairingSession,
  PeerEndpoint,
  generateIdentity,
  parsePairingUri,
} from '@gjsify/peer';
import type { DeviceIdentity } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DeviceNode,
  KnownLists,
  PARENT_ON_READER,
  READ_WINDOW,
  RemoteSessions,
  allowRights,
  cardAnswer,
  denyRights,
  listAnswer,
  parseQuestionCard,
  parseWireTranscript,
  permissionCard,
  targetOf,
  toWireEntry,
  toWireTranscript,
  transcriptEntryOf,
  type DeviceNodeOptions,
  type Question,
  type QuestionBook,
  type SessionFetcher,
  type WireTranscript,
} from '@lotsman/core';
import { createSessionStore, newSession, type SessionRecord, type TranscriptEntry } from '@lotsman/session';
import { ownSessions } from '../../../src/core/own-sessions.ts';
import { sourceOf, tailOf } from '../../support/session-source.ts';

function memoryBook(initial: Question[] = []): QuestionBook {
  let list = initial;
  return { read: () => list.map((q) => ({ ...q })), write: (next) => void (list = next) };
}

async function until(check: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function pair(): Promise<{
  a: { identity: DeviceIdentity; list: DeviceList };
  b: { identity: DeviceIdentity; list: DeviceList };
}> {
  const a = { identity: generateIdentity(), list: new DeviceList() };
  const b = { identity: generateIdentity(), list: new DeviceList() };
  let session: PairingSession | undefined;
  const shower = new PeerEndpoint({
    identity: a.identity,
    app: DEVICES_APP_ID,
    name: 'Test Desktop',
    devices: a.list,
    pairing: () => session,
  });
  const port = await shower.listen(0, '127.0.0.1');
  session = new PairingSession({
    app: DEVICES_APP_ID,
    deviceId: a.identity.deviceId,
    fingerprint: a.identity.fingerprint,
    name: 'Test Desktop',
    addresses: [`127.0.0.1:${port}`],
  });
  const scanner = new PeerEndpoint({
    identity: b.identity,
    app: DEVICES_APP_ID,
    name: 'Test Phone',
    devices: b.list,
  });
  await scanner.pair(parsePairingUri(session.uri));
  await scanner.close();
  await shower.close();
  return { a, b };
}

const FAST = { link: { baseDelayMs: 40, maxDelayMs: 200, staggerMs: 20 }, syncMs: 50 };

function entry(i: number, patch: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return {
    kind: i % 2 === 0 ? 'user' : 'agent',
    text: `synthetic line ${i}`,
    at: new Date(2026, 0, 1, 0, 0, i).toISOString(),
    ...patch,
  };
}

function record(id: string, turns: TranscriptEntry[]): SessionRecord {
  const base = newSession({
    id,
    agent: 'stand-in',
    cwd: '/synthetic/home/project-x',
    title: `Synthetic ${id}`,
    at: new Date(2026, 0, 1).toISOString(),
  });
  return { ...base, turns };
}

const readWindow = (served: SessionRecord, after?: number): WireTranscript =>
  toWireTranscript(tailOf(served, { max: READ_WINDOW, ...(after === undefined ? {} : { after }) }));

const VIEW = {
  tool: 'synthetic_tool',
  kind: 'execute',
  locations: ['/synthetic/file'],
  rawInput: '{"cmd":"synthetic"}',
  options: [
    { optionId: 'a1', kind: 'allow_once' as const, name: 'Allow' },
    { optionId: 'a2', kind: 'allow_always' as const, name: 'Always' },
    { optionId: 'r1', kind: 'reject_once' as const, name: 'No' },
  ],
};

export default async () => {
  await describe('remote sessions: wire shapes', async () => {
    await it('a card drops every *_always, and the wire cannot put one back', async () => {
      const card = permissionCard(VIEW);
      expect(card.kind === 'permission' && card.options.map((o) => o.kind)).toStrictEqual([
        'allow_once',
        'reject_once',
      ]);
      const forged = {
        ...card,
        options: [
          ...(card.kind === 'permission' ? card.options : []),
          { optionId: 'x', kind: 'allow_always', name: 'x' },
        ],
      };
      const back = parseQuestionCard(JSON.parse(JSON.stringify(forged)));
      expect(back?.kind === 'permission' && back.options.length).toBe(2);
      if (card.kind === 'permission') {
        expect(cardAnswer(card, 'a1')).toBe('yes');
        expect(cardAnswer(card, 'r1')).toBe('no');
        expect(cardAnswer(card, null)).toBe('no');
      }
    });

    await it('a transcript line carries no tool input and no images', async () => {
      const line = toWireEntry(
        entry(1, {
          kind: 'tool',
          tool: { kind: 'execute', title: 'Run', status: 'completed', rawInput: { secret: 'synthetic' } },
          images: [{ mimeType: 'image/png', data: 'AAAA', width: 1, height: 1 }],
        }),
      );
      expect(JSON.stringify(line).includes('secret')).toBe(false);
      expect(JSON.stringify(line).includes('AAAA')).toBe(false);
      expect(line.tool).toStrictEqual({ kind: 'execute', title: 'Run', status: 'completed' });
    });

    await it('carries which line was sent, how many pictures it had, and why the turn failed', async () => {
      const image = { mimeType: 'image/png', data: 'AAAA', width: 1, height: 1 };
      const failure = { kind: 'usage-limit', reason: 'Used up.', until: '2026-12-29T10:00:00.000Z' };
      const turns = [
        entry(1, { kind: 'user', text: '', prompt: true, images: [image] }),
        entry(2, { kind: 'system', failure }),
      ];
      const wire = JSON.parse(JSON.stringify(readWindow(record('ses_f', turns)))) as WireTranscript;
      const back = parseWireTranscript(wire)?.entries.map(transcriptEntryOf);
      expect(back?.[0]?.prompt).toBe(true);
      expect(back?.[0]?.picturesLeft).toBe(1);
      expect(back?.[1]?.failure).toStrictEqual(failure);
      const forged = { ...wire, entries: [{ ...wire.entries[1], failure: { kind: 7 }, prompt: true }] };
      const kept = parseWireTranscript(forged)?.entries[0];
      expect(kept?.failure).toBe(undefined);
      expect(kept?.prompt).toBe(undefined);
    });

    await it('reads the newest window, then on from an index', async () => {
      const long = record(
        'ses_long',
        Array.from({ length: READ_WINDOW + 20 }, (_u, i) => entry(i)),
      );
      const first = readWindow(long);
      expect(first.from).toBe(20);
      expect(first.entries.length).toBe(READ_WINDOW);
      expect(readWindow(long, long.turns.length - 2).entries.length).toBe(2);
      expect(readWindow(long, 0).from).toBe(20); // too far back: a snapshot again
    });

    await it('sends the newest lines that fit into one message, and the viewer reads on from there', async () => {
      const turns = Array.from({ length: 400 }, (_u, i) => entry(i, { text: `${i} ${'ü'.repeat(19_000)}` }));
      const answers: WireTranscript[] = [];
      const remote = new RemoteSessions({
        listSessions: async () => [],
        readSession: async (_d, id, after) => {
          const answer = readWindow(record(id, turns), after);
          answers.push(answer);
          return parseWireTranscript(JSON.parse(JSON.stringify(answer)))!;
        },
      });
      await remote.follow('dev', 'ses_1');
      expect(Buffer.byteLength(JSON.stringify(answers[0])) < MAX_MESSAGE_BYTES).toBe(true);
      expect(answers[0]!.entries.length > 20).toBe(true);
      expect(answers[0]!.from + answers[0]!.entries.length).toBe(400);
      turns.push(entry(400));
      expect(await remote.follow('dev', 'ses_1')).toBe(true);
      expect(answers[1]!.entries.length).toBe(1);
      expect(remote.transcript('dev', 'ses_1').at(-1)?.text).toBe('synthetic line 400');
    });

    await it('the viewer follows, and takes a new snapshot when a session starts over', async () => {
      let turns = [entry(0), entry(1)];
      const fetcher: SessionFetcher = {
        listSessions: async () => [],
        readSession: async (_d, id, after): Promise<WireTranscript> => readWindow(record(id, turns), after),
      };
      const remote = new RemoteSessions(fetcher);
      expect(await remote.follow('dev', 'ses_1')).toBe(true);
      expect(await remote.follow('dev', 'ses_1')).toBe(false);
      turns = [...turns, entry(2)];
      expect(await remote.follow('dev', 'ses_1')).toBe(true);
      expect(remote.transcript('dev', 'ses_1').map((e) => e.text)).toStrictEqual([
        'synthetic line 0',
        'synthetic line 1',
        'synthetic line 2',
      ]);
      turns = [entry(9)];
      await remote.follow('dev', 'ses_1');
      expect(remote.transcript('dev', 'ses_1').map((e) => e.text)).toStrictEqual(['synthetic line 9']);
    });
  });

  await describe('remote sessions: a transcript that was cut (ADR 0044)', async () => {
    await it('shows what is there when it was cut and has grown past the viewer since', async () => {
      let served = record(
        'ses_1',
        Array.from({ length: 10 }, (_u, i) => entry(i)),
      );
      const asked: (number | undefined)[] = [];
      const remote = new RemoteSessions({
        listSessions: async () => [],
        readSession: async (_d, _id, after) => {
          asked.push(after);
          return parseWireTranscript(JSON.parse(JSON.stringify(readWindow(served, after))))!;
        },
      });
      await remote.follow('dev', 'ses_1');
      const turns = [...served.turns.slice(0, 4), ...Array.from({ length: 8 }, (_u, i) => entry(i + 20))];
      served = { ...served, turns, revision: 1 };
      expect(await remote.follow('dev', 'ses_1')).toBe(true);
      expect(remote.transcript('dev', 'ses_1').map((e) => e.text)).toStrictEqual(turns.map((e) => e.text));
      expect(asked).toStrictEqual([undefined, 10, undefined]);
      // Once taken, the new transcript is followed line by line again.
      expect(await remote.follow('dev', 'ses_1')).toBe(false);
      expect(asked.length).toBe(4);
    });
  });

  await describe('remote sessions: a failed list (#334)', async () => {
    const listed = [
      {
        id: 'ses_1',
        agent: 'opencode',
        folder: 'synthetic',
        label: 'One',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const failing = (error: unknown) => {
      let fail = false;
      const fetcher: SessionFetcher = {
        listSessions: async () => {
          if (fail) throw error;
          return listed;
        },
        readSession: async () => {
          throw new Error('not read here');
        },
      };
      return { remote: new RemoteSessions(fetcher), failNow: () => void (fail = true) };
    };

    await it('keeps the last list when the device does not answer in time', async () => {
      const { remote, failNow } = failing(
        Object.assign(new Error('no answer to s.list'), { code: 'timeout' }),
      );
      expect(await remote.refresh('dev', 'Phone', true)).toBe(true);
      failNow();
      expect(await remote.refresh('dev', 'Phone', true)).toBe(false);
      expect(remote.has('dev', 'ses_1')).toBe(true);
    });

    await it('keeps the last list when the channel is not open yet', async () => {
      const { remote, failNow } = failing(new Error('not connected'));
      await remote.refresh('dev', 'Phone', true);
      failNow();
      await remote.refresh('dev', 'Phone', true);
      expect(remote.has('dev', 'ses_1')).toBe(true);
    });

    await it('forgets the device on a refusal', async () => {
      const { remote, failNow } = failing(Object.assign(new Error('no view'), { code: 'forbidden' }));
      await remote.refresh('dev', 'Phone', true);
      failNow();
      expect(await remote.refresh('dev', 'Phone', true)).toBe(true);
      expect(remote.devices()).toStrictEqual([]);
    });
  });

  await describe('remote sessions: a list that did not change', async () => {
    const list = (label = 'One') => [
      { id: 'ses_1', agent: 'opencode', folder: 'synthetic', label, updatedAt: '2026-01-01T00:00:00.000Z' },
    ];
    /** An origin across a wire; `old`: one from before the tag. */
    const origin = (old = false) => {
      const at = { sessions: list(), replies: [] as unknown[], error: null as unknown };
      const call = async (have: string): Promise<unknown> => {
        if (at.error) throw at.error;
        const reply = listAnswer(at.sessions, old ? undefined : have);
        at.replies.push(reply);
        return JSON.parse(JSON.stringify(reply));
      };
      return { at, call };
    };

    await it('is not sent again, and the reader gets the very same array', async () => {
      const { at, call } = origin();
      const lists = new KnownLists();
      const first = await lists.ask('dev', call);
      expect(first).toStrictEqual(list());
      expect(await lists.ask('dev', call)).toBe(first);
      expect(Object.keys(at.replies[1] as object)).toStrictEqual(['same']);
      at.sessions = list('Two');
      expect((await lists.ask('dev', call))![0]!.label).toBe('Two');
      expect(await lists.ask('other', call)).toStrictEqual(list('Two'));
      expect('sessions' in (at.replies[3] as object)).toBe(true);
    });

    await it('a device from before the tag sends its list, and one that does not ask gets no tag', async () => {
      const { at, call } = origin(true);
      const lists = new KnownLists();
      expect(await lists.ask('dev', call)).toStrictEqual(list());
      expect(await lists.ask('dev', call)).toStrictEqual(list());
      expect(at.replies[1]).toStrictEqual({ sessions: list() });
      // "The same" from one that never named a list, and an answer that is none.
      expect(await lists.ask('dev', async () => ({ same: '' }))).toBe(null);
      expect(await lists.ask('dev', async () => null)).toBe(null);
    });

    await it('keeps what it has when nobody answers, and asks for all of it after a refusal', async () => {
      const { at, call } = origin();
      const lists = new KnownLists();
      const first = await lists.ask('dev', call);
      const failing = async (code: string) => {
        at.error = Object.assign(new Error(code), { code });
        await lists.ask('dev', call).catch(() => undefined);
        at.error = null;
        return lists.ask('dev', call);
      };
      expect(await failing('timeout')).toBe(first);
      expect(await failing('forbidden')).toStrictEqual(first);
      expect('sessions' in (at.replies.at(-1) as object)).toBe(true);
    });

    await it('counts a change only when there is something else to draw', async () => {
      let sessions = list();
      const remote = new RemoteSessions({
        listSessions: async () => sessions,
        readSession: async () => {
          throw new Error('not read here');
        },
      });
      expect(await remote.refresh('dev', 'Phone', true)).toBe(true);
      const drawn = remote.changes;
      expect(await remote.refresh('dev', 'Phone', true)).toBe(false);
      sessions = list(); // another array that says the same: a device from before the tag
      expect(await remote.refresh('dev', 'Phone', true)).toBe(false);
      expect(remote.presence('dev', 'Phone', true)).toBe(false);
      expect(remote.presence('unknown', 'Tablet', true)).toBe(false);
      expect(remote.changes).toBe(drawn);

      sessions = list('Two');
      expect(await remote.refresh('dev', 'Phone', true)).toBe(true);
      expect(remote.presence('dev', 'Phone', false)).toBe(true);
      expect(remote.devices()[0]!.sessions.length).toBe(1);
      expect(await remote.refresh('dev', 'Renamed', true)).toBe(true);
      expect(remote.devices()[0]!.name).toBe('Renamed');
      expect(remote.changes).toBe(drawn + 3);
    });
  });

  await describe('remote sessions: two nodes on loopback', async () => {
    await it('serves sessions with view only, sends a window question with its card, follows a transcript', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      denyRights(a.list, phone.id, ['view', 'reply', 'grant', 'start']);
      // A child of a session on the reading phone, and one of a session on a third device (§11).
      const records = [
        record('ses_a', [entry(0), entry(1)]),
        { ...record('ses_b', [entry(0)]), avatarIcon: 'starred-symbolic' },
        { ...record('ses_c', []), parent: 'ses_on_phone', parentDevice: phone.id, avatarIcon: 'not-an-icon' },
        { ...record('ses_d', []), parent: 'ses_third', parentDevice: 'dev_synthetic_third' },
      ];
      const now = Date.now();
      const bookA = memoryBook([
        {
          id: 'W1',
          user: 'window',
          task: 'window',
          kind: 'permission',
          sessionId: 'ses_a',
          action: { tool: VIEW.tool, kind: VIEW.kind, digest: 'd'.repeat(64) },
          text: 'Allow synthetic_tool?',
          createdAt: new Date(now - 1000).toISOString(),
          expiresAt: new Date(now + 3_600_000).toISOString(),
          status: 'open',
          answer: null,
          answeredAt: null,
          resolution: null,
          card: permissionCard(VIEW),
        },
      ]);
      const logA: string[] = [];
      const answered: string[] = [];
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: bookA,
        answer: async (id, text) => {
          answered.push(`${id}:${text}`);
          bookA.write(
            bookA
              .read()
              .map((q) =>
                q.id === id
                  ? { ...q, status: 'answered', answer: 'yes', answeredAt: new Date().toISOString() }
                  : q,
              ),
          );
          return { mode: 'allowed', message: 'ok', question: null, run: null };
        },
        sessions: {
          ...sourceOf(() => records),
          running: (id) => id === 'ses_b',
          agentRuns: (id) => id === 'ses_b' || id === 'ses_c',
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: (line) => logA.push(line),
        ...FAST,
      });
      const bookB = memoryBook();
      const logB: string[] = [];
      const nodeB = new DeviceNode({
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        questions: bookB,
        answer: async () => {
          throw new Error('B owns no question');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: (line) => logB.push(line),
        ...FAST,
      });
      const portA = await nodeA.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${portA}`);
      await nodeB.start();
      try {
        await until(() => nodeA.connected(phone.id) && nodeB.connected(desktop.id), 'the channel');

        let refused = '';
        await nodeB.listSessions(desktop.id).catch((error: Error) => void (refused = error.message));
        expect(refused.includes('does not show its sessions')).toBe(true);

        allowRights(a.list, phone.id, ['view', 'grant']);
        const sessions = await nodeB.listSessions(desktop.id);
        expect(sessions.map((s) => [s.id, s.folder, s.activity ?? null])).toStrictEqual([
          ['ses_a', 'project-x', 'waiting'],
          ['ses_b', 'project-x', 'running'],
          ['ses_c', 'project-x', null],
          ['ses_d', 'project-x', null],
        ]);
        // Whose agent it may restart needs `start`, read again on every list (#433).
        const restartable = (list: typeof sessions) => list.filter((s) => s.mayRestart).map((s) => s.id);
        expect(restartable(sessions)).toStrictEqual([]);
        allowRights(a.list, phone.id, ['start']);
        expect(restartable(await nodeB.listSessions(desktop.id))).toStrictEqual(['ses_b', 'ses_c']);
        // So does archiving and deleting (ADR 0055). An archived one is listed last, and says so.
        expect(sessions.some((s) => s.mayArchive || s.archived)).toBe(false);
        records[1] = { ...records[1]!, archivedAt: new Date(now).toISOString() };
        const shelved = await nodeB.listSessions(desktop.id);
        expect(shelved.map((s) => [s.id, s.archived ?? false, s.mayArchive ?? false])).toStrictEqual([
          ['ses_a', false, true],
          ['ses_c', false, true],
          ['ses_d', false, true],
          ['ses_b', true, true],
        ]);
        delete records[1]!.archivedAt;
        // A favourite comes first, however old, and only what nobody started can be one (ADR 0067).
        records[1] = { ...records[1]!, favouriteAt: new Date(now).toISOString() };
        const starred = await nodeB.listSessions(desktop.id);
        expect(starred.map((s) => [s.id, s.favourite ?? false, s.mayFavourite ?? false])).toStrictEqual([
          ['ses_b', true, true],
          ['ses_a', false, true],
          ['ses_c', false, false],
          ['ses_d', false, false],
        ]);
        delete records[1]!.favouriteAt;
        // The naming agent's symbol travels (ADR 0039); one off the list does not.
        expect(sessions.map((s) => s.icon ?? null)).toStrictEqual([null, 'starred-symbolic', null, null]);
        expect(sessions.slice(2).map((s) => [s.parent, s.parentDevice])).toStrictEqual([
          ['ses_on_phone', PARENT_ON_READER],
          ['ses_third', 'dev_synthetic_third'],
        ]);
        expect(JSON.stringify(sessions).includes('/synthetic/home')).toBe(false);

        const remote = new RemoteSessions(nodeB);
        expect(await remote.refresh(desktop.id, 'Test Desktop', true)).toBe(true);
        expect(remote.has(desktop.id, 'ses_a')).toBe(true);
        await remote.follow(desktop.id, 'ses_a');
        expect(remote.transcript(desktop.id, 'ses_a').length).toBe(2);
        records[0] = { ...records[0]!, turns: [...records[0]!.turns, entry(2)] };
        expect(await remote.follow(desktop.id, 'ses_a')).toBe(true);
        expect(remote.transcript(desktop.id, 'ses_a').length).toBe(3);

        await until(() => bookB.read().length === 1, 'the mirror');
        const mirror = bookB.read()[0]!;
        expect(targetOf(mirror)).toStrictEqual({ device: desktop.id, sessionId: 'ses_a', question: 'W1' });
        expect(mirror.card?.kind === 'permission' && mirror.card.options.length).toBe(2);

        const result = await nodeB.forward(mirror, 'yes');
        expect(result.mode).toBe('allowed');
        expect(answered).toStrictEqual(['W1:yes']);
        expect(logA.some((line) => line === 'W1 answered on Test Phone')).toBe(true);

        denyRights(a.list, phone.id, ['view']);
        expect(await remote.refresh(desktop.id, 'Test Desktop', true)).toBe(true);
        expect(remote.devices().length).toBe(0); // view taken away: forgotten
      } finally {
        await nodeB.stop();
        await nodeA.stop();
      }
    });

    await it('a list reads no transcript, and a read only the one it is asked for', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      allowRights(a.list, phone.id, ['view']);
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-served-'));
      const store = createSessionStore(join(dir, 'sessions.json'));
      for (const id of ['ses_a', 'ses_b']) store.create(record(id, [entry(0), entry(1)]));
      // Whoever opens this transcript fails, on either runtime: it is a directory.
      const closed = join(dir, 'sessions.d', 'ses_b.jsonl');
      rmSync(closed);
      mkdirSync(closed);
      const node = (own: typeof a, name: string, more: Partial<DeviceNodeOptions>) =>
        new DeviceNode({
          identity: own.identity,
          devices: own.list,
          name,
          questions: memoryBook(),
          answer: async () => {
            throw new Error('no question');
          },
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          ...FAST,
          ...more,
        });
      const nodeA = node(a, 'Test Desktop', { sessions: ownSessions(store) });
      const nodeB = node(b, 'Test Phone', {});
      b.list.addAddress(desktop.id, `127.0.0.1:${await nodeA.start()}`);
      await nodeB.start();
      try {
        await until(() => nodeB.connected(desktop.id), 'the channel');
        expect(() => store.all()).toThrow();
        const listed = await nodeB.listSessions(desktop.id);
        expect(listed.map((s) => s.label).sort()).toStrictEqual(['Synthetic ses_a', 'Synthetic ses_b']);
        expect(await nodeB.listSessions(desktop.id)).toBe(listed);
        store.update('ses_a', (known) => ({ ...known, title: 'Synthetic other' }));
        const changed = await nodeB.listSessions(desktop.id);
        expect(changed.map((s) => s.label).sort()).toStrictEqual(['Synthetic other', 'Synthetic ses_b']);
        // What it may no longer see is not kept for it either.
        denyRights(a.list, phone.id, ['view']);
        let refused = '';
        await nodeB.listSessions(desktop.id).catch((error: Error) => void (refused = error.message));
        expect(refused).toContain('does not show its sessions');
        allowRights(a.list, phone.id, ['view']);
        expect(await nodeB.listSessions(desktop.id)).toStrictEqual(changed);
        expect((await nodeB.readSession(desktop.id, 'ses_a')).entries.length).toBe(2);
        expect((await nodeB.readSession(desktop.id, 'ses_a', 2)).entries.length).toBe(0);
        // More than one message on the channel holds.
        const turns = Array.from({ length: READ_WINDOW }, (_u, i) => entry(i, { text: 'x'.repeat(20_000) }));
        store.update('ses_a', (known) => ({ ...known, turns }));
        const long = await nodeB.readSession(desktop.id, 'ses_a');
        expect(long.from + long.entries.length).toBe(READ_WINDOW);
        expect(long.entries.length > 40).toBe(true);
        let unknown = '';
        await nodeB.readSession(desktop.id, 'ses_x').catch((error: Error) => void (unknown = error.message));
        expect(unknown).toContain('there is no session ses_x');
      } finally {
        await nodeB.stop();
        await nodeA.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('takes a session over between two nodes: rights, the transfer in pieces, commit, and the news', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      const log: string[] = [];
      const moved: string[] = [];
      const big = 'x'.repeat(250_000);
      const nodeA = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: memoryBook(),
        answer: async () => {
          throw new Error('no question');
        },
        sessions: sourceOf(() => [record('ses_t', [entry(0)])]),
        takeOver: {
          describe: (id) => (id === 'ses_t' ? { agent: 'pi', cwd: '/synthetic/home/project-x' } : null),
          blocker: () => null,
          runHandoffRound: async (_id, to) => `Handed over to ${to}.`,
          exportTransfer: async () => ({
            record: record('ses_t', [entry(0)]),
            state: { agent: 'pi', text: big },
          }),
          version: () => 'v1',
          finish: async (id, to) => {
            log.push(`finish ${id} ${to.name}`);
            return {};
          },
        },
        moved: (event) => moved.push(`A ${event.id} ${event.to === phone.id ? 'phone' : '?'}`),
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        ...FAST,
      });
      const nodeB = new DeviceNode({
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        questions: memoryBook(),
        answer: async () => {
          throw new Error('B owns no question');
        },
        moved: (event) => moved.push(`B ${event.id} ${event.from === desktop.id ? 'desktop' : '?'}`),
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        ...FAST,
      });
      const portA = await nodeA.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${portA}`);
      await nodeB.start();
      try {
        await until(() => nodeA.connected(phone.id) && nodeB.connected(desktop.id), 'the channel');
        const seen: string[] = [];
        const target = {
          hasAgent: () => true,
          review: async (report: string | null) => {
            seen.push(`review ${report}`);
            return 'accept' as const;
          },
          adopt: async (transfer: unknown) => {
            const payload = transfer as { record: SessionRecord; state: { text: string } | null };
            seen.push(`adopt ${payload.record.id} ${payload.state?.text.length}`);
          },
        };
        const ask = () =>
          nodeB.takeOver(
            desktop.id,
            { sessionId: 'ses_t', agent: 'pi', fromName: 'Test Desktop', toName: 'Test Phone', round: true },
            target,
          );

        // Nothing without the right: the source says so, and nothing was reserved or run.
        const refused = await ask();
        expect(refused.state).toBe('refused');
        expect('reason' in refused && refused.reason.includes('may not take')).toBe(true);
        expect(log).toStrictEqual([]);

        // `move` alone is not enough: the session must also be shown to that device.
        allowRights(a.list, phone.id, ['move']);
        expect((await ask()).state).toBe('refused');

        allowRights(a.list, phone.id, ['view', 'move']);
        expect(await ask()).toStrictEqual({ state: 'moved' });
        expect(seen).toStrictEqual(['review Handed over to Test Phone.', 'adopt ses_t 250000']);
        expect(log).toStrictEqual(['finish ses_t Test Phone']);
        await until(() => moved.some((line) => line.startsWith('B')), 'the news on the phone');
        expect(moved.includes('A ses_t phone')).toBe(true);
        expect(moved.includes('B ses_t desktop')).toBe(true);
      } finally {
        await nodeB.stop();
        await nodeA.stop();
      }
    });
  });
};
