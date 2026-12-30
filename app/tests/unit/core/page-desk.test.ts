/** The pages of a window (ADR 0066): one per card, who hears them, and that they go before any agent. */

import { describe, expect, it } from '@gjsify/unit';

import {
  PAGES_LOOK_MS,
  PageDesk,
  PagesFirst,
  STAGE,
  MemoryStages,
  memoryMarks,
  pageFileName,
  withPageWords,
  type CardPage,
  type PageCalls,
} from '@lotsman/core';

const GONE = 'The page is not on this device.';
const card = (fragment = 'c1', session = 'ses_fixture_a'): CardPage => ({
  session,
  fragment,
  name: 'a'.repeat(32),
  title: 'Trip',
  agent: 'claude',
});

function stage({ why = null as string | null, html = '<p>x' as string | null, isAlone = false } = {}) {
  const opened: { page: CardPage; calls: PageCalls; end: (note: string | null) => void; closed: boolean }[] =
    [];
  let changes = 0;
  const desk = new PageDesk({
    why: () => why,
    read: () => html,
    isAlone: () => isAlone,
    open: (page, _html, calls) => {
      let end: (note: string | null) => void = () => undefined;
      const ended = new Promise<string | null>((resolve) => (end = resolve));
      const one = { page, calls, end, closed: false };
      opened.push(one);
      return { ended, close: () => ((one.closed = true), end(null)) };
    },
  });
  desk.subscribe(() => (changes += 1));
  return { desk, opened, changes: () => changes };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

export default async () => {
  await describe('the pages of a window', async () => {
    await it('opens one for a press, and no second one while it is there', async () => {
      const s = stage();
      expect(s.desk.state(card())).toStrictEqual({ kind: 'closed', note: null });
      s.desk.open(card(), GONE);
      s.desk.open(card(), GONE);
      expect(s.opened.length).toBe(1);
      expect(s.desk.state(card())).toStrictEqual({ kind: 'open' });
      // The same page on another card, and the same call id in another session, are others.
      s.desk.open(card('c2'), GONE);
      s.desk.open(card('c1', 'ses_fixture_b'), GONE);
      expect([s.opened.length, s.desk.size, s.changes()]).toStrictEqual([3, 3, 3]);
    });

    await it('says how it ended, until it is opened again', async () => {
      const s = stage();
      s.desk.open(card(), GONE);
      s.opened[0]!.end('The page ended unexpectedly.');
      await settled();
      expect(s.desk.state(card())).toStrictEqual({ kind: 'closed', note: 'The page ended unexpectedly.' });
      s.desk.open(card(), GONE);
      s.opened[1]!.end(null);
      await settled();
      expect(s.desk.state(card())).toStrictEqual({ kind: 'closed', note: null });
    });

    await it('on a small screen a page takes the place of the one before it', async () => {
      const s = stage({ isAlone: true });
      s.desk.open(card('c1'), GONE);
      s.desk.open(card('c1'), GONE);
      s.desk.open(card('c2', 'ses_fixture_b'), GONE);
      await settled();
      expect(s.opened.map(({ closed }) => closed)).toStrictEqual([true, false]);
      expect(s.desk.state(card('c1'))).toStrictEqual({ kind: 'closed', note: null });
      expect([s.desk.state(card('c2', 'ses_fixture_b')).kind, s.desk.size]).toStrictEqual(['open', 1]);
    });

    await it('starts nothing where it cannot, and says why', async () => {
      const here = stage({ why: 'Pages cannot be opened on this system yet.' });
      here.desk.open(card(), GONE);
      expect(here.opened.length).toBe(0);
      expect(here.desk.state(card()).kind).toBe('none');
      const without = stage({ html: null });
      without.desk.open(card(), GONE);
      expect(without.opened.length).toBe(0);
      expect(without.desk.state(card())).toStrictEqual({ kind: 'closed', note: GONE });
    });

    await it('closes those of a session, or all, with a word on their cards', async () => {
      const s = stage();
      for (const one of [card('c1'), card('c2'), card('c1', 'ses_fixture_b')]) s.desk.open(one, GONE);
      expect(s.desk.close(({ session }) => session === 'ses_fixture_b')).toBe(1);
      expect(s.opened.map(({ closed }) => closed)).toStrictEqual([false, false, true]);
      expect(s.desk.close(undefined, 'Memory is low.')).toBe(2);
      await settled();
      expect(s.desk.state(card())).toStrictEqual({ kind: 'closed', note: 'Memory is low.' });
      expect(s.desk.state(card('c1', 'ses_fixture_b'))).toStrictEqual({ kind: 'closed', note: null });
      expect([s.desk.size, s.desk.close()]).toStrictEqual([0, 0]);
    });

    await it('hears a page only while its chat is in sight, and never after its end', async () => {
      const s = stage();
      const heard: string[] = [];
      let shown = 'ses_fixture_a';
      const stop = s.desk.listen({ shows: (id) => id === shown, say: (text) => void heard.push(text) });
      s.desk.open(card(), GONE);
      const { calls } = s.opened[0]!;
      calls.say('one');
      expect(calls.mayAsk()).toBe(true);
      shown = 'ses_fixture_b';
      calls.say('two');
      expect(calls.mayAsk()).toBe(false);
      shown = 'ses_fixture_a';
      s.desk.close();
      // Opened again: the page before it is over and does not speak for the new one.
      s.desk.open(card(), GONE);
      calls.say('three');
      expect(calls.mayAsk()).toBe(false);
      s.opened[1]!.calls.say('four');
      stop();
      s.opened[1]!.calls.say('five');
      expect(heard).toStrictEqual(['one', 'four']);
    });
  });

  await describe('the words of a page in the person’s message', async () => {
    await it('stand behind what is there, and lose nothing of it', async () => {
      expect(withPageWords('', '', 'Book it')).toBe('Book it');
      expect(withPageWords('Please wait.', '', 'Book it')).toBe('Please wait.\n\nBook it');
    });
    await it('take the place of those before them, while nobody touched them', async () => {
      const once = withPageWords('Please wait.', '', 'Two nights');
      expect(withPageWords(once, 'Two nights', 'Three nights')).toBe('Please wait.\n\nThree nights');
      expect(withPageWords('Two nights', 'Two nights', 'Two nights')).toBe('Two nights');
      const changed = `${once}, please`;
      expect(withPageWords(changed, 'Two nights', 'Three nights')).toBe(`${changed}\n\nThree nights`);
    });
  });

  await describe('the name a page is saved under', async () => {
    await it('is its title, as a file name everywhere', async () => {
      expect(pageFileName('Reise nach Süden')).toBe('Reise nach Süden.html');
      expect(pageFileName('../../etc/passwd')).toBe('etc passwd.html');
      expect(pageFileName('.hidden')).toBe('hidden.html');
      expect(pageFileName('a\u0000b\nc: "d" <e>|f?')).toBe('a b c d e f.html');
      expect([pageFileName(' '), pageFileName('...')]).toStrictEqual(['page.html', 'page.html']);
      expect(pageFileName('👩‍🚀'.repeat(200)).length).toBeLessThan(200);
    });
  });

  await describe('low memory closes pages before it ends an agent', async () => {
    const GIB = 1024 ** 3;
    const marks = memoryMarks(16 * GIB);
    const at = (available: number, full = 0) => ({ total: 16 * GIB, available, some: full, full });

    await it('a short dip closes nothing, a second look does', async () => {
      const pages = new PagesFirst(marks);
      const looks = [marks.tight * 0.9, marks.veryTight * 0.9, marks.tight, marks.veryTight * 0.9];
      expect(looks.map((bytes) => pages.look(at(bytes)))).toStrictEqual([false, false, false, false]);
      expect(pages.look(at(marks.veryTight * 0.9))).toBe(true);
    });

    await it('is always sooner than the watchdog, in whichever process that runs', async () => {
      for (const reading of [
        at(marks.veryTight * 0.9),
        at(marks.veryTight * 0.9, 30),
        at(marks.emergency * 0.4),
      ]) {
        const pages = new PagesFirst(marks);
        const stages = new MemoryStages(marks);
        let closed = Infinity;
        let ended = Infinity;
        for (let now = 0; now <= 20_000; now += 500) {
          // The window looks as late as it can.
          if (now % PAGES_LOOK_MS === PAGES_LOOK_MS - 500 && pages.look(reading))
            closed = Math.min(closed, now);
          if (stages.look(reading, now) >= STAGE.veryTight) ended = Math.min(ended, now);
        }
        expect(closed).toBeLessThan(ended);
      }
    });
  });
};
