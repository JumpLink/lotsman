/** A page from another device (ADR 0066): what is believed of it, the sentences, and when it goes. */

import { createHash } from 'node:crypto';

import { describe, expect, it } from '@gjsify/unit';

import {
  fetchPage,
  linkedDevices,
  PAGE_MAX_BYTES,
  PAGE_PIECE_BYTES,
  PageDesk,
  RemotePageError,
  remotePageText,
  toWirePagePiece,
  type CardPage,
  type LinkCaller,
  type PageCalls,
} from '@lotsman/core';

import { RemotePages } from '../../../src/core/remote-pages.ts';

const nameOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const problem = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'arrived',
    (error: unknown) => (error instanceof RemotePageError ? error.problem : `another error: ${error}`),
  );
const fails = (code: string | undefined) => () => Promise.reject(Object.assign(new Error('no'), { code }));

const PAGE = `<!doctype html><p>${'Grüße aus Köln. '.repeat(20_000)}`;
const NAME = nameOf(PAGE);
const card = (session = 'ses_a', fragment = 'c1'): CardPage => ({
  session,
  fragment,
  name: NAME,
  title: 'Trip',
  agent: 'claude',
});

/** A desk with pages of its own (`<p>here`) and what its windows were given. */
function stage() {
  const opened: { page: CardPage; html: string; calls: PageCalls; closed: boolean }[] = [];
  const desk = new PageDesk({
    why: () => null,
    read: () => '<p>here',
    open: (page, html, calls) => {
      const one = { page, html, calls, closed: false };
      opened.push(one);
      return { ended: new Promise(() => undefined), close: () => void (one.closed = true) };
    },
  });
  return { desk, opened };
}

export default async () => {
  await describe('a page from another device, piece by piece', async () => {
    await it('is asked for in order and put together, also through the middle of a letter', async () => {
      const asked: number[] = [];
      const html = await fetchPage(NAME, async (at) => {
        asked.push(at);
        // As it comes off the wire.
        return JSON.parse(JSON.stringify(toWirePagePiece(PAGE, at)));
      });
      expect(html === PAGE).toBe(true);
      expect(asked).toStrictEqual(asked.map((_, i) => i * PAGE_PIECE_BYTES));
      expect(asked.length).toBe(Math.ceil(Buffer.byteLength(PAGE) / PAGE_PIECE_BYTES));
      expect(asked.length).toBeGreaterThan(2);
    });

    await it('has no piece behind its end, and none of a page that is too large', async () => {
      expect(toWirePagePiece('<p>x', 4)).toBe(null);
      expect(toWirePagePiece('x'.repeat(PAGE_MAX_BYTES + 1), 0)).toBe(null);
      expect(toWirePagePiece('x'.repeat(PAGE_MAX_BYTES), 0)?.size).toBe(PAGE_MAX_BYTES);
    });

    await it('is not believed: size, place, shape and content are checked', async () => {
      const good = toWirePagePiece('<p>x', 0)!;
      const wrong: unknown[] = [
        null,
        'text',
        {},
        { ...good, size: PAGE_MAX_BYTES + 1 },
        { ...good, size: 0 },
        { ...good, size: 1.5 },
        { ...good, size: 3 },
        { ...good, at: 1 },
        { ...good, data: '' },
        { ...good, data: 7 },
        { ...good, size: PAGE_MAX_BYTES, data: 'A'.repeat(1_000_000) },
      ];
      for (const answer of wrong) {
        let asked = 0;
        const said = await problem(
          fetchPage(nameOf('<p>x'), async () => {
            asked += 1;
            return answer;
          }),
        );
        expect([said, asked]).toStrictEqual(['damaged', 1]);
      }
      // The right shape and another page.
      expect(await problem(fetchPage(NAME, async () => good))).toBe('damaged');
      // A size that changes on the way.
      const grows = async (at: number) => ({
        ...toWirePagePiece(PAGE, at)!,
        size: Buffer.byteLength(PAGE) + at,
      });
      expect(await problem(fetchPage(NAME, grows))).toBe('damaged');
    });

    await it('is not fetched any further when nobody waits for it', async () => {
      let asked = 0;
      const html = await fetchPage(
        NAME,
        async (at) => {
          asked += 1;
          return toWirePagePiece(PAGE, at);
        },
        () => asked < 2,
      );
      expect([html, asked]).toStrictEqual([null, 2]);
    });

    await it('says why it did not come, an older version at either end too', async () => {
      const cases: [string | undefined, string, string][] = [
        ['forbidden', 'refused', 'Test Desktop does not show its sessions to this device.'],
        ['unknown-session', 'gone', 'The page is not on Test Desktop any more.'],
        ['unknown-page', 'gone', 'The page is not on Test Desktop any more.'],
        ['unknown-method', 'old', 'Lotsman on Test Desktop is too old to send pages. Update it there.'],
        [
          'closed',
          'broken',
          'The page did not arrive from Test Desktop. Check the connection and try again.',
        ],
        [
          'timeout',
          'broken',
          'The page did not arrive from Test Desktop. Check the connection and try again.',
        ],
        [
          'toString',
          'broken',
          'The page did not arrive from Test Desktop. Check the connection and try again.',
        ],
        [
          undefined,
          'broken',
          'The page did not arrive from Test Desktop. Check the connection and try again.',
        ],
      ];
      for (const [code, kind, text] of cases) {
        expect(await problem(fetchPage(NAME, fails(code)))).toBe(kind);
        expect(remotePageText(new RemotePageError(kind as never), 'Test Desktop')).toBe(text);
      }
      // This device's own `listen` runs since before an update.
      const caller = {
        call: (op: string) => Promise.reject(new Error(`unknown call ${op}`)),
      } as unknown as LinkCaller;
      const { readPagePiece } = linkedDevices(caller).fetcher;
      const said = problem(fetchPage(NAME, (at) => readPagePiece!('d1', 'ses_a', NAME, at)));
      expect(await said).toBe('old-host');
      expect(remotePageText(new RemotePageError('old-host'), 'Test Desktop')).toBe(
        'The background service of Lotsman on this device is older than this window. Restart it.',
      );
    });
  });

  await describe('the pages of another device in this window', async () => {
    await it('load once for two presses, and open in a window here', async () => {
      const s = stage();
      let give: (html: string | null) => void = () => undefined;
      let loads = 0;
      const there = s.desk.from('d1', () => {
        loads += 1;
        return new Promise((resolve) => (give = resolve));
      });
      there.listen({ shows: (id) => id === 'ses_a', say: () => undefined });
      there.open(card(), 'gone');
      there.open(card(), 'gone');
      expect([there.state(card()).kind, loads, s.opened.length]).toStrictEqual(['loading', 1, 0]);
      give('<p>there');
      await settled();
      expect(there.state(card())).toStrictEqual({ kind: 'open' });
      expect(s.opened.map(({ html }) => html)).toStrictEqual(['<p>there']);
    });

    await it('stay apart from a session with the same id here and on a third device', async () => {
      const s = stage();
      const heard: string[] = [];
      const one = s.desk.from('d1', async () => '<p>one');
      const two = s.desk.from('d2', async () => '<p>two');
      let shown = 'one';
      const listenTo = (pages: Pick<PageDesk, 'listen'>, who: string) =>
        pages.listen({
          shows: (id) => id === 'ses_a' && shown === who,
          say: (text) => void heard.push(`${who}: ${text}`),
        });
      listenTo(s.desk, 'here');
      listenTo(one, 'one');
      listenTo(two, 'two');
      one.open(card(), 'gone');
      await settled();
      expect([s.desk.state(card()).kind, one.state(card()).kind, two.state(card()).kind]).toStrictEqual([
        'closed',
        'open',
        'closed',
      ]);
      const { calls } = s.opened[0]!;
      calls.say('a');
      expect(calls.mayAsk()).toBe(true);
      // The same id, but that is another chat.
      shown = 'here';
      calls.say('b');
      expect(calls.mayAsk()).toBe(false);
      expect(heard).toStrictEqual(['one: a']);
      s.desk.open(card(), 'gone');
      expect(two.close()).toBe(0);
      expect(one.close(({ session }) => session === 'ses_a')).toBe(1);
      expect(s.opened.map(({ closed }) => closed)).toStrictEqual([true, false]);
    });

    await it('open no window over another chat, and none after they were closed on the way', async () => {
      const s = stage();
      const gives: ((html: string | null) => void)[] = [];
      const wanted: (() => boolean)[] = [];
      const there = s.desk.from('d1', (_session, _name, isWanted) => {
        wanted.push(isWanted);
        return new Promise((resolve) => gives.push(resolve));
      });
      let shown = true;
      there.listen({ shows: () => shown, say: () => undefined });
      there.open(card(), 'gone');
      shown = false;
      gives[0]!('<p>x');
      await settled();
      expect([there.state(card()).kind, s.opened.length]).toStrictEqual(['closed', 0]);
      shown = true;
      there.open(card(), 'gone');
      expect(wanted[1]!()).toBe(true);
      there.close();
      expect(wanted[1]!()).toBe(false);
      there.open(card(), 'gone');
      // The answer to the one that was given up does not open the new one.
      gives[1]!('<p>late');
      await settled();
      expect([there.state(card()).kind, s.opened.length]).toStrictEqual(['loading', 0]);
      gives[2]!('<p>new');
      await settled();
      expect(s.opened.map(({ html }) => html)).toStrictEqual(['<p>new']);
    });

    await it('say on the card and when saving why they did not come, and may be tried again', async () => {
      const s = stage();
      let code: string | null = 'closed';
      const pages = new RemotePages(s.desk, {
        readPagePiece: async (_device, _id, _page, at) => {
          if (code !== null) throw Object.assign(new Error('no'), { code });
          return toWirePagePiece(PAGE, at);
        },
      });
      pages.update([{ id: 'd1', name: 'Test Desktop', sessions: [{ id: 'ses_a' }] }]);
      const there = pages.on('d1');
      expect(pages.on('d1')).toBe(there);
      there.listen({ shows: () => true, say: () => undefined });
      const text = 'The page did not arrive from Test Desktop. Check the connection and try again.';
      there.open(card(), 'gone');
      await settled();
      expect(there.state(card())).toStrictEqual({ kind: 'closed', note: text });
      const saved = await Promise.resolve(there.read(card())).catch((error: Error) => error.message);
      expect(saved).toBe(text);
      code = null;
      expect((await there.read(card())) === PAGE).toBe(true);
      there.open(card(), 'gone');
      expect(there.state(card()).kind).toBe('loading');
      for (let i = 0; i < 20 && s.opened.length === 0; i++) await settled();
      expect(s.opened[0]?.html === PAGE).toBe(true);
    });

    await it('go with their session or their device, and stay while it is only away', async () => {
      const s = stage();
      const pages = new RemotePages(s.desk, {
        readPagePiece: async (_device, _id, _page, at) => toWirePagePiece(PAGE, at),
      });
      const listed = (id: string, ...sessions: string[]) => ({
        id,
        name: id,
        sessions: sessions.map((one) => ({ id: one })),
      });
      for (const device of ['d1', 'd2']) pages.on(device).listen({ shows: () => true, say: () => undefined });
      const open = async (device: string, session: string) => {
        const before = s.opened.length;
        pages.on(device).open(card(session), 'gone');
        for (let i = 0; i < 20 && s.opened.length === before; i++) await settled();
      };
      const closed = () => s.opened.map((one) => one.closed);
      pages.update([listed('d1', 'ses_a', 'ses_b'), listed('d2', 'ses_a')]);
      await open('d1', 'ses_a');
      await open('d1', 'ses_b');
      await open('d2', 'ses_a');
      // Started there a moment ago and not on the list yet.
      await open('d1', 'ses_new');
      expect(closed()).toStrictEqual([false, false, false, false]);
      // A device that is away keeps its last list, so the same comes again.
      pages.update([listed('d1', 'ses_a', 'ses_b'), listed('d2', 'ses_a')]);
      expect(closed()).toStrictEqual([false, false, false, false]);
      pages.update([listed('d1', 'ses_b'), listed('d2', 'ses_a')]);
      expect(closed()).toStrictEqual([true, false, false, false]);
      pages.update([listed('d1', 'ses_b')]);
      expect(closed()).toStrictEqual([true, false, true, false]);
      pages.update([]);
      expect(closed()).toStrictEqual([true, true, true, true]);
    });
  });
};
