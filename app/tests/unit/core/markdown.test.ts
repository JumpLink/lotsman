import { describe, expect, it } from '@gjsify/unit';
import { readFileSync } from 'node:fs';

import {
  fitColumns,
  inlineMarkup,
  markdownBlocks,
  MarkdownDocument,
  plainText,
  speakableText,
  splitTableRow,
  type MarkdownBlock,
} from '@lotsman/core';

type Of<K extends MarkdownBlock['kind']> = Extract<MarkdownBlock, { kind: K }>;

/** The only block of `text`, which must be of `kind`. */
function only<K extends MarkdownBlock['kind']>(kind: K, text: string): Of<K> {
  const blocks = markdownBlocks(text);
  expect(blocks.map((block) => block.kind).join(',')).toBe(kind);
  return blocks[0] as Of<K>;
}
const kinds = (text: string, streaming = false): string =>
  markdownBlocks(text, { streaming })
    .map((block) => block.kind)
    .join(',');
const cells = (row: readonly string[]): string => row.join(' ¦ ');

const CODE = (text: string): string =>
  `<span background="#808080" background_alpha="14%"><tt>${text}</tt></span>`;

/** One of everything, for the streaming properties below. */
const EVERYTHING = [
  '# Report',
  'Intro with **bold**, `a | b` and',
  'a second line.',
  '',
  'Second paragraph.',
  '| Name | Count | Note |',
  '|:-----|------:|:----:|',
  '| one  | 1     | `x | y` |',
  '| two \\| half | 22 |',
  '',
  '1. first',
  '   - nested',
  '   - [x] done',
  '2. second',
  '',
  '   more of second',
  '```ts',
  'const a = 1;',
  '| not | a table |',
  '|---|---|',
  '```',
  '> quoted',
  '> | a | b |',
  '> |---|---|',
  '> | 1 | 2 |',
  '',
  '---',
  'The end.',
].join('\n');

/** The time this thread has worked, so waiting for a busy computer does not count; the clock without `/proc`. */
function busyMs(): number {
  try {
    return Number(readFileSync('/proc/self/schedstat', 'utf8').split(' ')[0]) / 1e6;
  } catch {
    return performance.now();
  }
}

export default async function markdown(): Promise<void> {
  await describe('plainText', async () => {
    await it('reads as the answer does, without the signs', async () => {
      const text = [
        '## A *fine* heading',
        'Text with **bold**, `a < b && c`, and [a link](https://example.org).',
        '1. first\n2. second\n   - inner',
        '```ts\nconst a = "<b>";\n```',
        '- [ ] open\n- [x] done',
        '| a | b |\n|---|---|\n| 1 | 2 |',
        '---',
        '> quoted',
      ].join('\n\n');
      expect(plainText(markdownBlocks(text))).toBe(
        [
          'A fine heading',
          'Text with bold, a < b && c, and a link.',
          '1. first\n2. second\n  • inner',
          'const a = "<b>";',
          '☐ open\n☑ done',
          'a\tb\n1\t2',
          'quoted',
        ].join('\n\n'),
      );
    });
    await it('leaves an entity somebody wrote', async () => {
      expect(plainText(markdownBlocks('`&lt;`'))).toBe('&lt;');
    });
  });

  await describe('inlineMarkup: agent text as safe Pango markup', async () => {
    await it('renders emphasis, strikethrough, code and links', async () => {
      expect(inlineMarkup('a *b* c')).toBe('a <i>b</i> c');
      expect(inlineMarkup('a _b_ snake_case_name')).toBe('a <i>b</i> snake_case_name');
      expect(inlineMarkup('**a *b* c** ***d***')).toBe('<b>a <i>b</i> c</b> <b><i>d</i></b>');
      expect(inlineMarkup('~~old~~ new')).toBe('<s>old</s> new');
      expect(inlineMarkup('use `x < y`')).toBe(`use ${CODE('x &lt; y')}`);
      expect(inlineMarkup('``a ` b``')).toBe(CODE('a ` b'));
      expect(inlineMarkup('[l](https://example.org/a?b=1&c=2)')).toBe(
        '<a href="https://example.org/a?b=1&amp;c=2">l</a>',
      );
      expect(inlineMarkup('[w](https://example.org/A_(b))')).toBe(
        '<a href="https://example.org/A_(b)">w</a>',
      );
    });

    await it('keeps code and emphasis inside a link label', async () => {
      expect(inlineMarkup('[`a.ts` **x**](https://example.org)')).toBe(
        `<a href="https://example.org">${CODE('a.ts')} <b>x</b></a>`,
      );
    });

    await it('escapes agent markup and links only http(s)', async () => {
      expect(inlineMarkup('Array<T> & <b>x</b>')).toBe('Array&lt;T&gt; &amp; &lt;b&gt;x&lt;/b&gt;');
      expect(inlineMarkup('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
      expect(inlineMarkup('[x](file:///etc/passwd)')).toBe('[x](file:///etc/passwd)');
      expect(inlineMarkup('[x](https://e.org/"onclick=")')).toContain('&quot;onclick=&quot;');
    });

    await it('takes a backslash as an escape, except in code', async () => {
      expect(inlineMarkup('\\*a\\* \\<')).toBe('*a* &lt;');
      expect(inlineMarkup('`\\*`')).toBe(CODE('\\*'));
    });

    await it('leaves an unclosed or crossed marker literal', async () => {
      expect(inlineMarkup('a **b')).toBe('a **b');
      expect(inlineMarkup('`open')).toBe('`open');
      expect(inlineMarkup('2 ** 3 ** 4')).toBe('2 ** 3 ** 4');
      expect(inlineMarkup('**a *b** c*')).toBe('**a *b** c*');
    });

    await it('cannot be confused by its own placeholder', async () => {
      expect(inlineMarkup('\u00000\u0000 `x`')).toBe(`0 ${CODE('x')}`);
    });
  });

  await describe('splitTableRow', async () => {
    await it('honours escaped pipes and pipes in inline code', async () => {
      expect(cells(splitTableRow('| a \\| b | `c | d` | e |'))).toBe('a | b ¦ `c | d` ¦ e');
      expect(cells(splitTableRow('a | b'))).toBe('a ¦ b');
      expect(cells(splitTableRow('| a |  |'))).toBe('a ¦ ');
      expect(cells(splitTableRow('| a ` | b |'))).toBe('a ` ¦ b');
    });
  });

  await describe('markdownBlocks', async () => {
    await it('reads a table with alignment and inline markup', async () => {
      const table = only('table', '| A | B | C | D |\n|:--|:-:|--:|---|\n| **a** | `b|c` | 3 | x<br>y |');
      expect(table.align.join()).toBe('start,center,end,start');
      expect(cells(table.header)).toBe('A ¦ B ¦ C ¦ D');
      expect(cells(table.rows[0] ?? [])).toBe(`<b>a</b> ¦ ${CODE('b|c')} ¦ 3 ¦ x\ny`);
    });

    await it('fills short rows and loses nothing of long ones', async () => {
      const table = only('table', '| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |');
      expect(table.rows.map(cells).join(' / ')).toBe('1 ¦  / 1 ¦ 2 | 3');
    });

    await it('takes a table without outer pipes, and one right under a paragraph', async () => {
      expect(cells(only('table', 'A | B\n--|--\n1 | 2').rows[0] ?? [])).toBe('1 ¦ 2');
      expect(kinds('See:\n| A |\n|---|\n| 1 |\nafter')).toBe('text,table,text');
    });

    await it('leaves pipes that are no table alone', async () => {
      expect(only('text', 'a | b\nc | d').markup).toBe('a | b\nc | d');
      expect(kinds('```\n| a | b |\n|---|---|\n```')).toBe('code');
    });

    await it('reads fenced code literally, with its language', async () => {
      const code = only('code', '```ts title="x"\nlet a = b < c && d;\n  **no**\n```');
      expect(code.language).toBe('ts');
      expect(code.text).toBe('let a = b < c && d;\n  **no**');
      expect(only('code', '~~~~\n```\nx\n```\n~~~~').text).toBe('```\nx\n```');
      expect(only('code', '   ```\n   a\n     b\n   ```').text).toBe('a\n  b');
      expect(only('code', '```\nstill open').text).toBe('still open');
      expect(kinds('```inline``` text')).toBe('text');
    });

    await it('reads nested, numbered and task lists', async () => {
      const list = only(
        'list',
        '3. three\n   - sub\n     wrapped\n   - [ ] open\n   - [x] done\n10) ten\n\n    more',
      );
      expect(list.items.map((item) => `${item.depth}${item.marker}:${item.markup}`).join('/')).toBe(
        '03.:three/1•:sub\nwrapped/1todo:open/1done:done/010):ten\n\nmore',
      );
    });

    await it('ends a list at an unindented paragraph after a blank line', async () => {
      expect(kinds('- a\n\n- b\n\ntext')).toBe('list,text');
      expect(kinds('1. a\n   - x\n\n2. b\n\n- [ ] c')).toBe('list,list');
    });

    await it('reads headings, rules and quotes', async () => {
      const heading = only('heading', '### A **b** ##');
      expect(heading.level).toBe(3);
      expect(heading.markup).toBe('A <b>b</b>');
      expect(kinds('a\n\n---\n* * *\nb')).toBe('text,rule,rule,text');
      const quote = only('quote', '> **MCP** failed\n> - a\n>> deep');
      expect(quote.blocks.map((block) => block.kind).join()).toBe('text,list,quote');
    });

    await it('keeps paragraphs in one block up to a limit, so a chunk never lays out a whole answer', async () => {
      expect(only('text', 'a\n\nb').markup).toBe('a\n\nb');
      const long = markdownBlocks(Array.from({ length: 40 }, () => 'word '.repeat(40)).join('\n\n'));
      expect(long.length > 3).toBe(true);
      for (const block of long) expect(block.source.length < 2000).toBe(true);
    });

    await it('never throws and never nests without end', async () => {
      for (const text of ['', '\n', '|', '|\n|-|', '>'.repeat(5000), '|---|\n|---|', '- '.repeat(500), '```'])
        expect(Array.isArray(markdownBlocks(text))).toBe(true);
      expect(kinds('a\r\n\r\n| A |\r\n|---|\r\n')).toBe('text,table');
    });
  });

  await describe('markdownBlocks: a hostile answer', async () => {
    await it('leaves a table with too many columns as text', async () => {
      const table = (columns: number): string => `${'a|'.repeat(columns)}\n${'-|'.repeat(columns)}\n1|2`;
      expect(only('table', table(20)).align.length).toBe(20);
      expect(only('text', table(21)).markup).toBe(table(21));
      // Also when the header has them and the delimiter does not.
      expect(kinds(`|${'a|'.repeat(1000)}\n|-|-|\n${'|\n'.repeat(1000)}`)).toBe('text');
    });

    await it('ends a table at its cell limit and keeps the other rows as text', async () => {
      const text = `|a|b|c|d|e|\n|-|-|-|-|-|\n${'|1|\n'.repeat(250)}`;
      const [table, rest, ...more] = markdownBlocks(text) as [Of<'table'>, Of<'text'>];
      expect(more.length).toBe(0);
      expect((table.rows.length + 1) * table.align.length).toBe(1000);
      expect(rest.markup.split('\n').length + table.rows.length).toBe(250);
    });

    await it('reads a long line of anything in linear time', async () => {
      const fill = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length));
      /** Runs of one backtick, two, three, and so on: none closes another. */
      const backticks = (length: number): string => {
        const runs: string[] = [];
        for (let left = length; left > 0; left -= runs.length + 1) runs.push('`'.repeat(runs.length + 1));
        return runs.join(' ');
      };
      const inputs: Record<string, (length: number) => string> = {
        backticks,
        'paired backticks': (length) => fill('`a` ``b`` ', length),
        brackets: (length) => fill('[', length),
        'open links': (length) => fill('[a](https://e.org/(', length),
        'open titles': (length) => fill('[a](https://e.org/ "', length),
        'open images': (length) => fill('![a](', length),
        'open tags': (length) => fill('<a ', length),
        'open addresses': (length) => `${fill('<https://e.org/', length)} >`,
        links: (length) => fill('[a](https://e.org/) ', length),
        'heading spaces': (length) => `# x${fill(' ', length)}y`,
        'heading hashes': (length) => `# ${fill('x #', length)}y`,
        spaces: (length) => `${fill(' ', length)}x`,
        separators: (length) => `# ${fill(' ', length)}\u2028`,
        code: (length) => `\` ${fill('a', length)}\``,
        row: (length) => `|${fill('`a ', length)}|\n|-|`,
      };
      const PARTS = 8;
      const LENGTH = 48_000;
      const time = (text: string, times: number): number => {
        const started = busyMs();
        for (let run = 0; run < times; run++) {
          markdownBlocks(text);
          speakableText(text);
          speakableText(text, { dropInlineCode: true, dropPaths: true });
        }
        return busyMs() - started;
      };
      for (const [name, input] of Object.entries(inputs)) {
        // The same amount of text, in short pieces and in one: equally long when linear, `PARTS` times as long
        // when quadratic. No limit in milliseconds, so a slow computer changes nothing.
        const short = input(LENGTH / PARTS);
        const long = input(LENGTH);
        time(short, PARTS);
        let pieces = Infinity;
        let whole = Infinity;
        // The best of a few: a garbage collection hits one side alone. The millisecond is for tiny times.
        for (let run = 0; run < 6 && !(run > 0 && whole < pieces * 3 + 1); run++) {
          pieces = Math.min(pieces, time(short, PARTS));
          whole = Math.min(whole, time(long, 1));
        }
        const linear = whole < pieces * 3 + 1;
        expect(linear ? name : `${name}: ${whole} ms in one, ${pieces} ms in pieces`).toBe(name);
      }
    });
  });

  await describe('markdownBlocks while an answer streams', async () => {
    await it('shows no raw pipe of a table without outer pipes, and never takes one back', async () => {
      for (const prefix of ['', '> ', '- item\n']) {
        const quote = prefix === '> ' ? prefix : '';
        const lines = ['Name | Note', '--- | ---', 'one | some words', 'two | more'];
        const text = `${quote ? '' : prefix}${lines.map((line) => quote + line).join('\n')}\n\nEnd.`;
        let rows = -1;
        for (let end = 1; end <= text.length; end++) {
          const blocks = markdownBlocks(text.slice(0, end), { streaming: true });
          const inner = blocks.flatMap((block) => (block.kind === 'quote' ? block.blocks : [block]));
          const table = inner.find((block) => block.kind === 'table') as Of<'table'> | undefined;
          for (const block of inner) {
            if (block.kind === 'text') expect(block.markup.includes('|')).toBe(false);
            if (block.kind === 'text' && table) expect('End.'.startsWith(block.markup)).toBe(true);
          }
          expect((table?.rows.length ?? -1) >= rows).toBe(true);
          rows = table?.rows.length ?? -1;
          for (const row of table?.rows ?? []) expect(row.includes('')).toBe(false);
        }
        expect(rows).toBe(2);
      }
    });

    await it('stops a sentence at its pipe only until the line shows that it is one', async () => {
      const shown = (text: string): string =>
        (markdownBlocks(text, { streaming: true })[0] as Of<'text'>).markup;
      expect(shown('Run a | b')).toBe('Run a');
      expect(shown('Run a | b\nand')).toBe('Run a | b\nand');
      expect(shown(`Run a | ${'b'.repeat(200)}`)).toBe(`Run a | ${'b'.repeat(200)}`);
      expect(shown('Run `a | b` now')).toBe(`Run ${CODE('a | b')} now`);
    });

    await it('never shows a half-received table as text or as a half row', async () => {
      const text = 'Look:\n\n| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n';
      let rows = 0;
      for (let end = 1; end <= text.length; end++) {
        for (const block of markdownBlocks(text.slice(0, end), { streaming: true })) {
          if (block.kind === 'text') expect(block.markup.includes('|')).toBe(false);
          if (block.kind !== 'table') continue;
          expect(block.rows.length >= rows).toBe(true);
          rows = block.rows.length;
          for (const row of block.rows) expect(row.includes('')).toBe(false);
        }
      }
      expect(rows).toBe(2);
    });

    await it('holds a lone marker back until it is known what it starts', async () => {
      for (const tail of ['-', '1.', '##', '``', '- [', '|', '--'])
        expect(kinds(`a\n${tail}`, true)).toBe('text');
      expect(only('text', 'a\n-').markup).toBe('a\n-');
    });

    await it('shows everything once the turn is over', async () => {
      expect(only('text', '| a | b').markup).toBe('| a | b');
      expect(only('table', '| A |\n|---|\n| 1').rows.length).toBe(1);
    });
  });

  await describe('MarkdownDocument: only the end of a growing answer is parsed again', async () => {
    const same = (left: readonly MarkdownBlock[], right: readonly MarkdownBlock[]): boolean =>
      JSON.stringify(left) === JSON.stringify(right);

    await it('equals a full parse after every chunk, whatever the chunk size', async () => {
      for (const streaming of [true, false]) {
        for (const size of [1, 2, 3, 7, 31]) {
          const document = new MarkdownDocument();
          for (let end = size; end < EVERYTHING.length + size; end += size) {
            const text = EVERYTHING.slice(0, end);
            document.update(text, streaming);
            expect(same(document.blocks, markdownBlocks(text, { streaming }))).toBe(true);
          }
        }
      }
    });

    await it('reports the first changed block, and keeps the objects before it', async () => {
      const document = new MarkdownDocument();
      expect(document.update('# T\n\n- a\n\npara', true)).toBe(0);
      const before = document.blocks.slice();
      expect(document.update('# T\n\n- a\n\npara and more', true)).toBe(2);
      expect(document.blocks[0] === before[0] && document.blocks[1] === before[1]).toBe(true);
      expect(document.update('# T\n\n- a\n\npara and more', true)).toBe(3);
      expect(document.update('other', false)).toBe(0);
    });
  });

  await describe('fitColumns: the grid of a table, or null when it needs rows', async () => {
    const column = (min: number, natural: number) => ({ min, natural });
    await it('gives every column its text when that fits', async () => {
      expect(fitColumns([column(50, 80), column(40, 40)], 300)?.join()).toBe('80,40');
    });
    await it('shares what is left between the long columns only', async () => {
      expect(fitColumns([column(50, 60), column(90, 1000), column(90, 5000)], 360)?.join()).toBe(
        '60,150,150',
      );
      const uneven = fitColumns([column(33, 1000), column(33, 1000), column(33, 1000)], 200) ?? [];
      expect(uneven.reduce((sum, width) => sum + width, 0)).toBe(200);
    });
    await it('gives up when a column would be too narrow to read', async () => {
      expect(fitColumns([column(90, 200), column(90, 200), column(90, 200)], 250)).toBe(null);
    });
  });
}
