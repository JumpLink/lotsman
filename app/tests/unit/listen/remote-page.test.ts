/**
 * A page of another device (ADR 0066), from the process that keeps it to the one that shows it: over a channel at home
 * and over a real relay. Synthetic devices, sessions and pages; nothing leaves this computer.
 */

import { describe, expect, it } from '@gjsify/unit';

import { MAX_MESSAGE_BYTES } from '@gjsify/peer';
import {
  allowRights,
  denyRights,
  fetchPage,
  PAGE_MAX_BYTES,
  pageName,
  remotePageText,
  type DeviceNode,
} from '@lotsman/core';
import { createSessionStore, newSession } from '@lotsman/session';
import { join } from 'node:path';

import { devicePaths, deviceStore } from '../../../src/core/devices-state.ts';
import { startOrigin, type Origin } from '../../support/page-origin.ts';
import { hasRoom, nodeIn, twoDevices, until, withRelay } from '../../support/two-devices.ts';

/** As large as a page may be, and no two pieces alike. Each of the letters is two or three bytes: pieces cut through them. */
function largest(): string {
  let html = '<!doctype html><meta charset="utf-8"><p>';
  const lines: string[] = [];
  for (let i = 0, bytes = html.length; ; i++) {
    const line = `Zeile ${i}: für 5 € über die Brücke\n`;
    bytes += Buffer.byteLength(line);
    if (bytes > PAGE_MAX_BYTES) break;
    lines.push(line);
  }
  html += lines.join('');
  return html.padEnd(html.length + PAGE_MAX_BYTES - Buffer.byteLength(html), '.');
}
const SMALL = '<!doctype html><p>Another page';

type Devices = Awaited<ReturnType<typeof twoDevices>>;

/** What the desktop has: a session with two pages, one without, and one of somebody else's. */
function keep(dir: string, html: string): string {
  const sessions = join(dir, 'sessions.json');
  const store = createSessionStore(sessions);
  const at = '2026-12-01T10:00:00.000Z';
  const base = (id: string) => newSession({ id, agent: 'stand-in', cwd: '/synthetic/project-x', at });
  store.create(base('ses_a'));
  store.create(base('ses_b'));
  store.create({ ...base('ses_other'), principal: 'person:somebody' });
  for (const page of [html, SMALL]) store.keepPage('ses_a', pageName(page), page);
  store.keepPage('ses_other', pageName(SMALL), SMALL);
  return sessions;
}

function setRights(d: Devices, may: boolean): void {
  const store = deviceStore(devicePaths(d.dirs.desktop));
  const { list } = store.read();
  if (may) allowRights(list, d.phoneId, ['view']);
  else denyRights(list, d.phoneId, ['view']);
  store.write(list);
}

/** The page as the card gets it, or the sentence on the card. */
async function load(node: DeviceNode, d: Devices, session: string, name: string): Promise<string | null> {
  try {
    return await fetchPage(name, (at) => node.readPagePiece(d.desktopId, session, name, at));
  } catch (error) {
    return remotePageText(error, 'Test Desktop');
  }
}

export default async () => {
  await describe('a page of another device, two processes', async () => {
    await it('comes whole when it is asked for, and only what that device may see', async () => {
      await withRelay(async ({ dir }) => {
        const d = await twoDevices(dir);
        const html = largest();
        const name = pageName(html);
        expect(Buffer.byteLength(html)).toBe(PAGE_MAX_BYTES);
        setRights(d, true);
        const phone = nodeIn(d.dirs.phone, 'Test Phone');
        let origin: Origin | null = null;
        try {
          origin = await startOrigin({ state: d.dirs.desktop, sessions: keep(dir, html) });
          phone.list.addAddress(d.desktopId, `127.0.0.1:${origin.port}`);
          await phone.node.start();
          await until(() => phone.node.connected(d.desktopId), 'the channel');

          expect((await load(phone.node, d, 'ses_a', name)) === html).toBe(true);
          expect(await load(phone.node, d, 'ses_a', pageName(SMALL))).toBe(SMALL);

          const gone = 'The page is not on Test Desktop any more.';
          // Not through another session, not of another person, and no file by its path.
          expect(await load(phone.node, d, 'ses_b', name)).toBe(gone);
          expect(await load(phone.node, d, 'ses_other', pageName(SMALL))).toBe(gone);
          expect(await load(phone.node, d, 'ses_a', 'f'.repeat(32))).toBe(gone);
          for (const bad of ['../sessions', '', name.toUpperCase()]) {
            const refused = await phone.node.readPagePiece(d.desktopId, 'ses_a', bad, 0).then(
              () => 'served',
              (error: { code?: string }) => error.code,
            );
            expect(refused).toBe('malformed');
          }

          // Taken away while the page is on its way: the next piece does not come.
          let pieces = 0;
          let why = '';
          await fetchPage(name, async (at) => {
            if (pieces++ === 2) {
              setRights(d, false);
              await new Promise((resolve) => setTimeout(resolve, 400));
            }
            return phone.node.readPagePiece(d.desktopId, 'ses_a', name, at);
          }).catch((error: unknown) => (why = remotePageText(error, 'Test Desktop')));
          expect(why).toBe('Test Desktop does not show its sessions to this device.');
          expect(pieces).toBe(3);
        } finally {
          await phone.node.stop();
          origin?.child.kill('SIGKILL');
        }
      });
    });

    await it('says at once that it did not arrive when the other device goes away', async () => {
      await withRelay(async ({ dir }) => {
        const d = await twoDevices(dir);
        const html = largest();
        const name = pageName(html);
        setRights(d, true);
        const phone = nodeIn(d.dirs.phone, 'Test Phone');
        const origin = await startOrigin({ state: d.dirs.desktop, sessions: keep(dir, html) });
        try {
          phone.list.addAddress(d.desktopId, `127.0.0.1:${origin.port}`);
          await phone.node.start();
          await until(() => phone.node.connected(d.desktopId), 'the channel');
          let pieces = 0;
          const began = Date.now();
          const said = await fetchPage(name, (at) => {
            if (pieces++ === 3) origin.child.kill('SIGKILL');
            return phone.node.readPagePiece(d.desktopId, 'ses_a', name, at);
          }).catch((error: unknown) => remotePageText(error, 'Test Desktop'));
          // The piece that was asked for may still have come.
          expect(pieces >= 4 && pieces <= 6).toBe(true);
          expect(said).toBe('The page did not arrive from Test Desktop. Check the connection and try again.');
          expect(Date.now() - began < 10_000).toBe(true);
        } finally {
          await phone.node.stop();
          origin.child.kill('SIGKILL');
        }
      });
    });

    await it('comes over the relay in pieces a message holds, and lets others through between them', async () => {
      await withRelay(async ({ dir, line }) => {
        const d = await twoDevices(dir);
        const html = largest();
        const name = pageName(html);
        setRights(d, true);
        await d.desktop.setUpRelay(line('desktop'));
        await d.phone.setUpRelay(line('phone'));
        d.desktop.setInternet(d.phoneId, true);
        d.phone.setInternet(d.desktopId, true);
        const folders = { state: d.dirs.desktop, sessions: keep(dir, html) };
        // At home once, for the room they meet in later.
        const first = await startOrigin(folders);
        const home = nodeIn(d.dirs.phone, 'Test Phone');
        try {
          home.list.addAddress(d.desktopId, `127.0.0.1:${first.port}`);
          await home.node.start();
          await until(
            () => hasRoom(d.dirs.phone, d.desktopId) && hasRoom(d.dirs.desktop, d.phoneId),
            'the room',
          );
        } finally {
          await home.node.stop();
          first.child.kill('SIGKILL');
        }
        const origin = await startOrigin(folders);
        const away = nodeIn(d.dirs.phone, 'Test Phone');
        try {
          await away.node.start();
          await until(() => away.node.connected(d.desktopId), 'the channel over the relay', 20_000);
          expect(away.node.presence()[0]!.relayed).toBe(true);
          let largestAnswer = 0;
          const order: string[] = [];
          const page = fetchPage(name, async (at) => {
            const piece = await away.node.readPagePiece(d.desktopId, 'ses_a', name, at);
            largestAnswer = Math.max(largestAnswer, Buffer.byteLength(JSON.stringify(piece)));
            order.push('piece');
            return piece;
          });
          const lists = (async () => {
            for (let i = 0; i < 3; i++) {
              // Both sides may have dialled: then one channel goes, and a list is asked for again as the window does.
              const list = async () => {
                await until(() => away.node.connected(d.desktopId), 'a channel');
                return away.node.listSessions(d.desktopId);
              };
              await list().catch((error: { code?: string }) => {
                if (error.code !== 'closed') throw error;
                return list();
              });
              order.push('list');
            }
          })();
          const [came] = await Promise.all([page, lists]);
          expect(came === html).toBe(true);
          expect(order.lastIndexOf('piece') > order.indexOf('list')).toBe(true);
          // Far from the limit, so that a chat waits for little.
          expect(largestAnswer * 4 < MAX_MESSAGE_BYTES).toBe(true);
          expect(away.node.presence()[0]!.relayed).toBe(true);
        } finally {
          await away.node.stop();
          origin.child.kill('SIGKILL');
        }
      });
    });
  });
};
