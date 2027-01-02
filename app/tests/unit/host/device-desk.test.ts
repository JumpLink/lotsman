/**
 * Other devices' sessions through `listen`'s node (ADR 0034 §8): the window runs no node while `listen`
 * holds it, and reads lists and transcripts and answers a card over the session host's link. Two peer
 * nodes on loopback (the origin, and `listen`'s), a real local link in front of `listen`'s, synthetic
 * devices and sessions.
 */

import { describe, expect, it } from '@gjsify/unit';

import { DeviceList, PairingSession, PeerEndpoint, generateIdentity, parsePairingUri } from '@gjsify/peer';
import type { DeviceIdentity } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  LINK_FILE_MAX_BYTES,
  base64ToBytes,
  bytesToBase64,
  callDevices,
  DeviceNode,
  LinkCaller,
  OfferRelay,
  RemoteSessions,
  SessionService,
  allowRights,
  denyRights,
  fetchPage,
  pageName,
  connectLink,
  linkedDevices,
  listenLink,
  parseDevicePeers,
  permissionCard,
  serveHostLink,
  type DeviceDesk,
  type Question,
  type QuestionBook,
  type TakeOverPayload,
} from '@lotsman/core';
import { newSession, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { remotePeers } from '../../../src/core/remote-peers.ts';
import { remoteSource } from '../../../src/core/remote-source.ts';
import { sourceOf } from '../../support/session-source.ts';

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

const PAGE = `<!doctype html><p>${'synthetic page '.repeat(20_000)}`;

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
  await describe('devices through listen: pure parts', async () => {
    await it('peers: revoked and unknown devices are not shown', async () => {
      const peers = remotePeers(
        [
          { id: 'd1', name: 'One' },
          { id: 'd2', name: 'Two', revoked: true },
          { id: 'd3', name: 'Three' },
        ],
        [
          { id: 'd1', connected: false, lastSeen: null },
          { id: 'd2', connected: true, lastSeen: null },
        ],
      );
      expect(peers).toStrictEqual([{ id: 'd1', name: 'One', online: false }]);
      expect(parseDevicePeers([{ id: 'x', name: 'X', online: true }, { id: 1 }, 'junk'])).toStrictEqual([
        { id: 'x', name: 'X', online: true },
      ]);
      expect(parseDevicePeers(null)).toStrictEqual([]);
    });

    await it("the window reads its own node, or listen's link while listen holds the node", async () => {
      let state = 'running';
      let link: ReturnType<typeof linkedDevices> | null = null;
      const own = {
        state: () => state,
        peers: () => [{ id: 'own', name: 'Own', online: true }],
        fetcher: {
          listSessions: () => Promise.resolve([]),
          readSession: () => Promise.reject(new Error('own')),
        },
        takeOver: () => Promise.resolve({ state: 'declined' as const }),
      };
      const source = remoteSource(own, () => link);
      expect((await source.peers())[0]?.id).toBe('own');
      state = 'listen';
      expect(source.listenHoldsNode()).toBe(true);
      expect(await source.peers()).toStrictEqual([{ id: 'own', name: 'Own', online: true }]);
      link = {
        peers: () => Promise.resolve([{ id: 'far', name: 'Far', online: false }]),
        fetcher: own.fetcher,
        answer: () => Promise.resolve(''),
        takeOver: () => Promise.resolve({ state: 'moved', cleanup: 'through listen' }),
        sendFile: () => Promise.resolve('tid'),
        offers: {
          prepare: () => Promise.resolve('listen ran the round'),
          offer: () => Promise.resolve({ accepted: true, message: '' }),
          outcome: () => Promise.resolve({ state: 'moved' as const }),
        },
        takeOffers: () => Promise.resolve(),
        copyCall: () => Promise.resolve('through listen'),
        takeCopies: () => Promise.resolve(),
      };
      expect(await source.copyCall('far', 'copy.done', {})).toBe('through listen');
      expect(await source.offers.prepare('far', 's', true)).toBe('listen ran the round');
      expect(source.listenHoldsNode()).toBe(false);
      expect((await source.peers())[0]?.id).toBe('far');
      const request = { sessionId: 's', agent: 'pi', fromName: 'A', toName: 'B', round: false };
      const target = {
        hasAgent: () => true,
        review: () => Promise.resolve('accept' as const),
        adopt: () => Promise.resolve(),
      };
      expect(await source.takeOver('far', request, target)).toStrictEqual({
        state: 'moved',
        cleanup: 'through listen',
      });
      state = 'running';
      expect(await source.takeOver('own', request, target)).toStrictEqual({ state: 'declined' });
    });
  });

  await describe('devices through listen: two nodes and a link', async () => {
    await it('lists, follows and answers a card of another device through listen', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      allowRights(a.list, phone.id, ['view', 'grant']);
      const records = [record('ses_a', [entry(0), entry(1)])];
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
      const answered: string[] = [];
      const finished: string[] = [];
      let stale = false;
      let versions = 0;
      const origin = new DeviceNode({
        identity: a.identity,
        devices: a.list,
        name: 'Test Desktop',
        questions: bookA,
        answer: async (id, text) => {
          answered.push(`${id}:${text}`);
          return { mode: 'allowed', message: 'ok', question: null, run: null };
        },
        sessions: {
          ...sourceOf(
            () => records,
            (id, name) => (id === 'ses_a' && name === pageName(PAGE) ? PAGE : null),
          ),
          running: () => false,
        },
        takeOver: {
          describe: (id) => (id === 'ses_a' ? { agent: 'pi', cwd: '/synthetic/home/project-x' } : null),
          blocker: () => null,
          runHandoffRound: async (_id, to) => `Handed over to ${to}.`,
          exportTransfer: async () => ({
            record: record('ses_a', [entry(0)]),
            state: { agent: 'pi', text: 'x'.repeat(250_000) },
          }),
          version: () => (stale ? `v${versions++}` : 'v1'),
          finish: async (id, to) => {
            finished.push(`${id} ${to.device}`);
            return {};
          },
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: () => undefined,
        ...FAST,
      });
      const bookB = memoryBook();
      // `listen`'s node: a mirror's answer goes to the origin, as `answerQuestion` does with `forward`.
      const listenNode = new DeviceNode({
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        questions: bookB,
        answer: async () => {
          throw new Error('listen owns no question');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false,
        log: () => undefined,
        ...FAST,
      });
      let running = false;
      const desk: DeviceDesk = {
        peers: () => remotePeers([{ id: desktop.id, name: 'Test Desktop' }], listenNode.presence()),
        listSessions: (device) => listenNode.listSessions(device),
        readSession: (device, id, after) => listenNode.readSession(device, id, after),
        readPagePiece: (device, id, page, at) => listenNode.readPagePiece(device, id, page, at),
        answer: async (id, text) => {
          const mirror = bookB.read().find((q) => q.id === id);
          if (!mirror) return 'no such question';
          return (await listenNode.forward(mirror, text)).message;
        },
        takeOverCall: (device, method, params) => listenNode.takeOverCall(device, method, params),
      };
      const server = await listenLink((link) =>
        serveHostLink(link, {
          service: new SessionService(),
          optionsFor: () => {
            throw new Error('no sessions in this test');
          },
          devices: () => (running ? desk : null),
        }),
      );
      const caller = new LinkCaller(await connectLink(server.address));
      const window = linkedDevices(caller);
      const portA = await origin.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${portA}`);
      try {
        let refused = '';
        await window.peers().catch((error: Error) => void (refused = error.message));
        expect(refused).toBe('no device node runs here');

        await listenNode.start();
        running = true;
        await until(() => listenNode.connected(desktop.id), 'the channel');

        const source = remoteSource(
          {
            state: () => 'listen',
            peers: () => [],
            fetcher: {
              listSessions: () => Promise.reject(new Error('no node in this window')),
              readSession: () => Promise.reject(new Error('no node in this window')),
            },
          },
          () => window,
        );
        const peers = await source.peers();
        expect(peers).toStrictEqual([{ id: desktop.id, name: 'Test Desktop', online: true }]);

        const remote = new RemoteSessions(source.fetcher);
        expect(await remote.refresh(desktop.id, 'Test Desktop', true)).toBe(true);
        expect(remote.has(desktop.id, 'ses_a')).toBe(true);
        await remote.follow(desktop.id, 'ses_a');
        expect(remote.transcript(desktop.id, 'ses_a').length).toBe(2);
        records[0] = { ...records[0]!, turns: [...records[0]!.turns, entry(2)] };
        expect(await remote.follow(desktop.id, 'ses_a')).toBe(true);
        expect(remote.transcript(desktop.id, 'ses_a').length).toBe(3);

        let bad = '';
        await caller
          .call('devices.read', { device: desktop.id, id: 'ses_a', after: -1 })
          .catch((error: Error) => void (bad = error.message));
        expect(bad).toBe('bad position');

        // A page (ADR 0066), piece by piece through `listen`, which only passes them on.
        const piece = (id: string, at: number) =>
          source.fetcher.readPagePiece!(desktop.id, id, pageName(PAGE), at);
        const page = await fetchPage(pageName(PAGE), (at) => piece('ses_a', at));
        expect(page === PAGE).toBe(true);
        const codeOf = (work: Promise<unknown>) =>
          work.then(
            () => 'served',
            (error: { code?: string; message: string }) => error.code ?? error.message,
          );
        expect(await codeOf(piece('ses_b', 0))).toBe('unknown-page');
        expect(await codeOf(piece('ses_a', PAGE.length))).toBe('unknown-page');
        expect(await codeOf(piece('ses_a', -1))).toBe('bad position');

        await until(() => bookB.read().length === 1, 'the mirror');
        // An unchanged list stays the same array for the window, and only its tag crosses the link.
        const again = await source.fetcher.listSessions(desktop.id);
        expect(await source.fetcher.listSessions(desktop.id)).toBe(again);
        const mirror = bookB.read()[0]!;
        expect(typeof (await window.answer(mirror.id, 'yes'))).toBe('string');
        expect(answered).toStrictEqual(['W1:yes']);

        // A session comes over through listen's node (ADR 0040): the steps cross the link, the card and
        // the filing stay with the window. The device's no arrives as its own sentence.
        const steps: string[] = [];
        const target = {
          hasAgent: () => true,
          review: async (report: string | null) => {
            steps.push(`review ${report}`);
            return 'accept' as const;
          },
          adopt: async (transfer: unknown) => {
            const { record: moving, state } = transfer as TakeOverPayload;
            steps.push(`adopt ${moving.id} ${state?.text.length}`);
          },
          discard: async () => void steps.push('discard'),
        };
        const take = () =>
          source.takeOver(
            desktop.id,
            {
              sessionId: 'ses_a',
              agent: 'pi',
              fromName: 'Test Desktop',
              toName: 'Test Phone',
              round: true,
            },
            target,
          );
        const refusedTake = await take();
        expect(refusedTake.state).toBe('refused');
        expect('reason' in refusedTake && refusedTake.reason.includes('may not take')).toBe(true);
        allowRights(a.list, phone.id, ['view', 'grant', 'move']);
        expect(await take()).toStrictEqual({ state: 'moved' });
        expect(steps).toStrictEqual(['review Handed over to Test Phone.', 'adopt ses_a 250000']);
        expect(finished).toStrictEqual([`ses_a ${phone.id}`]);
        // The source refuses the commit: that no reaches the window as one, so it discards.
        stale = true;
        const late = await take();
        expect(late.state).toBe('failed');
        expect(steps[steps.length - 1]).toBe('discard');
        // Only the steps of a take-over pass; nothing else of the device channel does.
        let other = '';
        await caller
          .call('devices.take-over', { device: desktop.id, method: 's.list', params: {} })
          .catch((error: Error) => void (other = error.message));
        expect(other).toBe('s.list is no step of a take-over');

        // A refusal keeps its code across listen's link, so the window can tell it from a timeout
        // and drop the rows of a device that took `view` away (#334).
        denyRights(a.list, phone.id, ['view']);
        let code: unknown;
        await source.fetcher
          .listSessions(desktop.id)
          .catch((error: unknown) => void (code = (error as { code?: unknown }).code));
        expect(code).toBe('forbidden');
        expect(await codeOf(piece('ses_a', 0))).toBe('forbidden');
        expect(await remote.refresh(desktop.id, 'Test Desktop', true)).toBe(true);
        expect(remote.has(desktop.id, 'ses_a')).toBe(false);
      } finally {
        caller.link.close();
        await server.close();
        await listenNode.stop();
        await origin.stop();
      }
    });
  });

  await describe('a session offered to another device (ADR 0040)', async () => {
    await it('a node that stops ends its open offers, and a refused offer is logged', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      allowRights(a.list, phone.id, ['view', 'move']);
      const log: string[] = [];
      const base = {
        questions: memoryBook(),
        answer: async () => {
          throw new Error('no question here');
        },
        port: 0,
        host: '127.0.0.1',
        beacon: false as const,
        ...FAST,
      };
      const from = new DeviceNode({ ...base, identity: a.identity, devices: a.list, name: 'Test Desktop' });
      const to = new DeviceNode({
        ...base,
        identity: b.identity,
        devices: b.list,
        name: 'Test Phone',
        log: (line) => log.push(line),
        takeOffer: async () => ({ accepted: true, message: '' }),
      });
      const port = await from.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${port}`);
      try {
        await to.start();
        await until(() => from.connected(phone.id), 'the channel');
        expect((await from.offers.offer(phone.id, 'ses_a', null)).accepted).toBe(false);
        expect(log.some((line) => line.includes('refused') && line.includes('Start sessions'))).toBe(true);
        allowRights(b.list, desktop.id, ['start']);
        expect((await from.offers.offer(phone.id, 'ses_a', null)).accepted).toBe(true);
        const outcome = from.offers.outcome('ses_a');
        await from.stop();
        expect((await outcome).state).toBe('kept');
      } finally {
        await from.stop();
        await to.stop();
      }
    });

    await it('goes from one listen to the window behind another, and both sides hear how it ended', async () => {
      const { a, b } = await pair();
      const phone = a.list.list()[0]!;
      const desktop = b.list.list()[0]!;
      allowRights(a.list, phone.id, ['view', 'move']);
      const log: string[] = [];
      const node = (
        side: { identity: DeviceIdentity; list: DeviceList },
        name: string,
        more: Partial<ConstructorParameters<typeof DeviceNode>[0]>,
      ) =>
        new DeviceNode({
          identity: side.identity,
          devices: side.list,
          name,
          questions: memoryBook(),
          answer: async () => {
            throw new Error('no question here');
          },
          port: 0,
          host: '127.0.0.1',
          beacon: false,
          log: () => undefined,
          ...FAST,
          ...more,
        });
      const from = node(a, 'Test Desktop', {
        sessions: sourceOf(() => [record('ses_a', [entry(0)])]),
        takeOver: {
          describe: () => ({ agent: 'pi', cwd: '/synthetic/home/project-x' }),
          blocker: () => null,
          runHandoffRound: async (_id, to) => {
            log.push(`round ${to}`);
            return 'Pushed to branch x.';
          },
          exportTransfer: async () => ({ record: record('ses_a', [entry(0)]), state: null }),
          version: () => 'v1',
          finish: async () => {
            log.push('finish');
            return {};
          },
        },
      });
      const relay = new OfferRelay('Test Phone');
      const to = node(b, 'Test Phone', { takeOffer: (offer) => relay.receive(offer) });
      const serve = (which: DeviceNode, offerRelay?: OfferRelay) =>
        listenLink((link) =>
          serveHostLink(link, {
            service: new SessionService(),
            optionsFor: () => {
              throw new Error('no sessions in this test');
            },
            devices: () => ({
              peers: () => [],
              listSessions: (device) => which.listSessions(device),
              readSession: (device, id) => which.readSession(device, id),
              answer: async () => '',
              takeOverCall: (device, method, params) => which.takeOverCall(device, method, params),
              offers: which.offers,
              ...(offerRelay ? { offerRelay } : {}),
            }),
          }),
        );
      const fromServer = await serve(from);
      const toServer = await serve(to, relay);
      const fromCaller = new LinkCaller(await connectLink(fromServer.address));
      const toCaller = new LinkCaller(await connectLink(toServer.address));
      const source = linkedDevices(fromCaller).offers;
      const window = linkedDevices(toCaller);
      const port = await from.start();
      b.list.addAddress(desktop.id, `127.0.0.1:${port}`);
      try {
        await to.start();
        await until(() => from.connected(phone.id) && to.connected(desktop.id), 'the channel');

        const report = await source.prepare(phone.id, 'ses_a', true);
        expect(report).toBe('Pushed to branch x.');
        // `start` is the target's to give, and it says so before anything moves.
        const refused = await source.offer(phone.id, 'ses_a', report);
        expect(refused.accepted).toBe(false);
        expect(refused.message).toContain('Start sessions');
        allowRights(b.list, desktop.id, ['start']);
        // No window at the target yet: `listen` alone takes no session.
        const nobody = await source.offer(phone.id, 'ses_a', report);
        expect(nobody.accepted).toBe(false);
        expect(nobody.message).toContain('No Lotsman window');

        let verdict: 'accept' | 'decline' = 'decline';
        await window.takeOffers(async (offer) => {
          expect(offer.name).toBe('Test Desktop');
          void window.takeOver(
            offer.device,
            {
              sessionId: offer.id,
              agent: 'pi',
              fromName: offer.name,
              toName: 'Test Phone',
              round: false,
              report: offer.report,
            },
            {
              hasAgent: () => true,
              review: async () => verdict,
              adopt: async (_transfer, note) =>
                void log.push(note.includes('Pushed to branch x.') ? 'adopt with report' : 'adopt'),
            },
          );
          return { accepted: true, message: '' };
        });
        expect((await source.offer(phone.id, 'ses_a', report)).accepted).toBe(true);
        expect((await source.outcome('ses_a')).state).toBe('kept');
        expect(log).toStrictEqual(['round Test Phone']);
        verdict = 'accept';
        expect((await source.offer(phone.id, 'ses_a', report)).accepted).toBe(true);
        expect(await source.outcome('ses_a')).toStrictEqual({ state: 'moved' });
        expect(log).toStrictEqual(['round Test Phone', 'adopt with report', 'finish']);

        // The window goes away: `listen` refuses again.
        toCaller.link.close();
        await until(() => toCaller.link.closed, 'the link to close');
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect((await source.offer(phone.id, 'ses_a', null)).accepted).toBe(false);
      } finally {
        fromCaller.link.close();
        toCaller.link.close();
        await fromServer.close();
        await toServer.close();
        await to.stop();
        await from.stop();
      }
    });
  });

  await describe('devices through listen: a file to a device', async () => {
    await it('sends the bytes of an image through listen’s node while listen holds it', async () => {
      const sent: { device: string; bytes: Uint8Array; name?: string; mime?: string; meta?: unknown }[] = [];
      const desk: DeviceDesk = {
        peers: () => [],
        listSessions: () => Promise.resolve([]),
        readSession: () => Promise.reject(new Error('none')),
        answer: () => Promise.resolve(''),
        sendFile: async (device, bytes, offer) => {
          sent.push({ device, bytes, ...offer });
          return 'tid-1';
        },
      };
      const server = await listenLink((link) =>
        serveHostLink(link, {
          service: new SessionService(),
          optionsFor: () => {
            throw new Error('no sessions in this test');
          },
          devices: () => desk,
        }),
      );
      const caller = new LinkCaller(await connectLink(server.address));
      try {
        const source = remoteSource(
          {
            state: () => 'listen',
            peers: () => [],
            fetcher: {
              listSessions: () => Promise.reject(new Error('no node in this window')),
              readSession: () => Promise.reject(new Error('no node in this window')),
            },
          },
          () => linkedDevices(caller),
        );
        // Every byte value, so the encoding round trip is checked, not just ASCII.
        const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
        const tid = await source.upload('dev_phone', bytes, {
          name: 'shot.png',
          mime: 'image/png',
          meta: { session: 'ses_a' },
        });
        expect(tid).toBe('tid-1');
        expect(sent.length).toBe(1);
        expect(sent[0]?.device).toBe('dev_phone');
        expect(Array.from(sent[0]?.bytes ?? [])).toStrictEqual(Array.from(bytes));
        expect(sent[0]?.name).toBe('shot.png');
        expect(sent[0]?.mime).toBe('image/png');
        expect(sent[0]?.meta).toStrictEqual({ session: 'ses_a' });
      } finally {
        caller.link.close();
        await server.close();
      }
    });

    await it('refuses a file too large for listen’s link before sending anything', async () => {
      let calls = 0;
      const window = linkedDevices({
        call: async () => {
          calls++;
          return { tid: 'x' };
        },
      } as unknown as LinkCaller);
      let refused = '';
      await window
        .sendFile('dev_phone', new Uint8Array(7 * 1024 * 1024), {})
        .catch((error: Error) => void (refused = error.message));
      expect(refused).toContain('too large');
      expect(calls).toBe(0);
    });

    await it('refuses a file at the limit with a meta that would burst the frame, before sending', async () => {
      let calls = 0;
      const window = linkedDevices({
        call: async () => {
          calls++;
          return { tid: 'x' };
        },
      } as unknown as LinkCaller);
      const refusals: string[] = [];
      const at = new Uint8Array(LINK_FILE_MAX_BYTES);
      await window
        .sendFile('dev_phone', at, { meta: { note: 'x'.repeat(64 * 1024) } })
        .catch((error: Error) => void refusals.push(error.message));
      await window
        .sendFile('dev_phone', at, { name: 'n'.repeat(300) })
        .catch((error: Error) => void refusals.push(error.message));
      expect(refusals.length).toBe(2);
      expect(calls).toBe(0);
    });

    await it('listen checks size and offer itself, whatever the window sent', async () => {
      let sent = 0;
      const desk: DeviceDesk = {
        peers: () => [],
        listSessions: () => Promise.resolve([]),
        readSession: () => Promise.reject(new Error('none')),
        answer: () => Promise.resolve(''),
        sendFile: async () => {
          sent++;
          return 'tid';
        },
      };
      const refused = async (args: Record<string, unknown>) =>
        callDevices(desk, 'devices.send-file', { device: 'dev_phone', ...args }).then(
          () => '',
          (error: Error) => error.message,
        );
      const tooLong = 'A'.repeat((Math.ceil(LINK_FILE_MAX_BYTES / 3) + 1) * 4);
      expect(await refused({ data: tooLong })).toContain('too large');
      expect(await refused({ data: 'AAAA', name: 'n'.repeat(300) })).toContain('name');
      expect(await refused({ data: 'AAAA', meta: { note: 'x'.repeat(9000) } })).toContain('longer');
      expect(await refused({ data: 42 })).toContain('no file');
      expect(await refused({ data: 'AAAAA' })).toContain('invalid base64');
      expect(sent).toBe(0);
      expect(await refused({ data: 'AAAA', name: 'a.png' })).toBe('');
      expect(sent).toBe(1);
    });

    await it('base64 round-trips every length and refuses a cut-off text', async () => {
      for (let length = 0; length <= 7; length++) {
        const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 13) % 256);
        const text = bytesToBase64(bytes);
        expect(text.length % 4).toBe(0);
        expect(Array.from(base64ToBytes(text))).toStrictEqual(Array.from(bytes));
        expect(Array.from(base64ToBytes(text.replace(/=+$/, '')))).toStrictEqual(Array.from(bytes));
      }
      expect(() => base64ToBytes('A')).toThrow();
      expect(() => base64ToBytes('AAAAA')).toThrow();
      expect(() => base64ToBytes('AA===')).toThrow();
      expect(() => base64ToBytes('AA A')).toThrow();
    });
  });
};
