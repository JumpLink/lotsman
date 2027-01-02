/** The inner wall of an HTML page, and the limits around both (ADR 0066). */

import { describe, expect, it } from '@gjsify/unit';

import {
  Allowance,
  barText,
  decideNavigation,
  frameDocument,
  LineReader,
  madeByText,
  PAGE_MAX_BYTES,
  PAGE_POLICY,
  pageEndText,
  pageProblemText,
  sizeProblem,
  type PageProblem,
} from '@lotsman/page';

export default async () => {
  await describe('the document around a page', async () => {
    await it('holds the page in a frame it cannot close', () => {
      const made = frameDocument('<p title="a&quot;b">"></iframe><script>x</script>');
      expect(made).toContain('sandbox="allow-scripts"');
      const inside = /srcdoc="([^"]*)"><\/iframe>$/.exec(made)?.[1];
      expect(inside).toBe('<p title=&quot;a&amp;quot;b&quot;>&quot;></iframe><script>x</script>');
    });

    await it('loads nothing from outside', () => {
      expect(PAGE_POLICY).toContain("default-src 'none'");
      expect(PAGE_POLICY).toContain("connect-src 'none'");
      expect(PAGE_POLICY).not.toMatch(/https?:|\*|'self'|blob:|unsafe-eval/);
    });
  });

  await describe('where a page may go', async () => {
    const after = (address: string, pressed = false) => decideNavigation({ address, pressed, started: true });

    await it('is our document once and its own frame', () => {
      expect(decideNavigation({ address: 'about:blank', pressed: false, started: false })).toBe('go');
      expect(after('about:srcdoc')).toBe('go');
    });

    await it('is nowhere else, pressed or not', () => {
      for (const address of ['https://example.org/', 'file:///etc/passwd', 'data:text/html,x', 'blob:null/1'])
        expect(after(address)).toBe('refuse');
      expect(after('https://example.org/', true)).toBe('quiet');
      expect(after('about:blank')).toBe('quiet');
      expect(after('about:srcdoc.example')).toBe('refuse');
    });
  });

  await describe('the limits of a page', async () => {
    await it('is 2 MB as a file, however many characters that is', () => {
      expect(sizeProblem('x'.repeat(PAGE_MAX_BYTES))).toBe(null);
      expect(sizeProblem('x'.repeat(PAGE_MAX_BYTES + 1))).toBe('too-large');
      expect(sizeProblem('€'.repeat(PAGE_MAX_BYTES / 3 + 1))).toBe('too-large');
      expect(sizeProblem(' \n')).toBe('empty');
    });

    await it('is one plain line in our header bar', () => {
      expect(barText('  A\nreport\u0000 \u202Egnp.exe\u2066 ')).toBe('A report gnp.exe');
      expect(barText('😀'.repeat(200))).toBe(`${'😀'.repeat(119)}…`);
      expect(barText('\n')).toBe('');
    });
  });

  await describe('lines nobody vouches for', async () => {
    await it('come whole, wherever the chunks end', () => {
      const reader = new LineReader(10);
      expect(reader.feed('on')).toStrictEqual([]);
      expect(reader.feed('e\ntwo\nth')).toStrictEqual(['one', 'two']);
      expect(reader.feed('ree\n\n')).toStrictEqual(['three', '']);
    });

    await it('are dropped when they are too long, and only they', () => {
      const reader = new LineReader(5);
      expect(reader.feed('123456\nok\n12345\n')).toStrictEqual(['ok', '12345']);
      expect(reader.feed('1234')).toStrictEqual([]);
      expect(reader.feed('5678')).toStrictEqual([]);
      expect(reader.feed('9\nok\n')).toStrictEqual(['ok']);
    });

    await it('run out, and come back with time', () => {
      const allowed = new Allowance(2, 10);
      expect([1, 2, 3].map(() => allowed.take(1, 1000))).toStrictEqual([true, true, false]);
      expect(allowed.take(1, 1050)).toBe(false);
      expect(allowed.take(1, 1100)).toBe(true);
      expect(allowed.take(3, 99_000)).toBe(false);
      // A clock that was set back gives nothing.
      expect([allowed.take(2, 50), allowed.take(1, 40)]).toStrictEqual([true, false]);
    });
  });

  await describe('what a person reads about a page', async () => {
    await it('has words for every reason, and none when it was closed on purpose', () => {
      const problems: PageProblem[] = [
        'empty',
        'too-large',
        'system',
        'display',
        'bubblewrap',
        'box',
        'flatpak',
        'scope',
        'webkit',
        'viewer',
      ];
      const words = problems.map(pageProblemText);
      expect(new Set(words).size).toBe(problems.length);
      expect(pageEndText({ why: 'no-page', problem: 'webkit' })).toBe(pageProblemText('webkit'));
      expect(pageEndText({ why: 'memory' })).toContain('memory');
      expect(pageEndText({ why: 'closed' })).toBe(null);
      expect(madeByText('A name')).toBe('Made by A name');
    });
  });
};
