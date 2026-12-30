/**
 * What an agent may put into the chat (ADR 0065): each kind, each limit and one over it, what the agent is
 * told about a mistake, and how a fragment reads as text. Invented content only.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  BLOCK_KIND_NAMES,
  checkFragment,
  FRAGMENT_BYTES_MAX,
  escapeMarkup,
  fragmentFormat,
  fragmentProblems,
  fragmentText,
  markdownBlocks,
  readFragment,
  type Fragment,
} from '@lotsman/core';

const frame = (...blocks: unknown[]) => ({ title: 'Harbour trip', summary: 'It takes three days.', blocks });
const problemsOf = (value: unknown): readonly string[] => {
  const check = checkFragment(value);
  return check.ok ? [] : check.problems;
};
const read = (value: unknown): Fragment => {
  const check = checkFragment(value);
  if (!check.ok) throw new Error(check.problems.join('\n'));
  return check.fragment;
};
const times = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item);

const FIGURES = { kind: 'figures', items: [{ label: 'Total', value: '410 €', note: 'two people' }] };
const TABLE = {
  kind: 'table',
  columns: ['Room', 'Price'],
  rows: [
    ['North', 80],
    ['South | sea', 95],
  ],
};
const PROGRESS = {
  kind: 'progress',
  items: [
    { label: 'Booked', value: 3, max: 5 },
    { label: 'Paid', value: 40 },
  ],
};
const CHART = {
  kind: 'chart',
  type: 'bar',
  labels: ['Room', 'Food'],
  series: [{ name: 'Cost', values: [240, 72] }],
};
const FORM = { kind: 'form', fields: [{ type: 'text', label: 'Name' }] };
const SLIDERS = {
  kind: 'sliders',
  items: [{ name: 'a', label: 'a', min: 0, max: 9 }],
  results: [{ label: 'b', formula: 'a' }],
};
const BUTTONS = { kind: 'buttons', items: ['Look for a cheaper room', 'Plan it like this'] };
const TEXT = { kind: 'text', text: 'Take the **early** train.' };

export default async () => {
  await describe('a fragment (ADR 0065)', async () => {
    await it('takes every kind there is and fills in what may be left out', async () => {
      const fragment = read(frame(TEXT, FIGURES, TABLE, PROGRESS, CHART, BUTTONS));
      expect(fragment.v).toBe(1);
      const form = read(frame(FORM, SLIDERS)).blocks;
      expect([...fragment.blocks, ...form].map((block) => block.kind)).toStrictEqual([...BLOCK_KIND_NAMES]);
      const [, , table, progress] = fragment.blocks;
      expect(table?.kind === 'table' && table.align).toStrictEqual(['start', 'end']);
      expect(progress?.kind === 'progress' && progress.items[1]).toStrictEqual({
        label: 'Paid',
        value: 40,
        max: 100,
      });
    });

    await it('takes what its own description shows', async () => {
      const examples = fragmentFormat().match(/^- (\{.*\})(?: \(|$)/gm) ?? [];
      expect(examples.length).toBe(BLOCK_KIND_NAMES.length);
      for (const line of examples) {
        const block = JSON.parse(line.replace(/^- /, '').replace(/ \($/, '')) as unknown;
        expect(problemsOf(frame(block))).toStrictEqual([]);
      }
    });

    await it('says every mistake at once, each with its place', async () => {
      const problems = problemsOf({
        title: ' ',
        summary: 7,
        colour: 'red',
        blocks: [
          { kind: 'figures', items: [{ label: 'Total' }] },
          { kind: 'poster' },
          { ...TABLE, rows: [['North']] },
          { kind: 'progress', items: [{ label: 'Booked', value: 6, max: 5 }] },
        ],
      });
      expect(problems).toStrictEqual([
        'unknown field "colour"',
        'title: must not be empty',
        'summary: must be text',
        'blocks[0].items[0].value: must be text',
        `blocks[1].kind: must be one of ${BLOCK_KIND_NAMES.join(', ')}`,
        'blocks[2].rows[0]: has 1 cells for 2 columns',
        'blocks[3].items[0].value: must be from 0 to 5',
      ]);
    });

    await it('tells the agent the format of what is wrong, and of nothing else', async () => {
      const check = checkFragment(frame(TEXT, { kind: 'progress', items: [] }));
      const told = check.ok ? '' : fragmentProblems(check);
      expect(told).toContain('blocks[1].items: must be a list with something in it');
      expect(told).toContain('{"kind":"progress"');
      expect(told.includes('{"kind":"table"')).toBe(false);
      const unknown = checkFragment(frame({ kind: 'poster' }));
      expect(unknown.ok ? '' : fragmentProblems(unknown)).toContain('{"kind":"table"');
    });

    await it('keeps to its limits, to the last one', async () => {
      const figure = { label: 'a', value: 'b' };
      const cases: readonly (readonly [string, unknown, unknown])[] = [
        ['title', { ...frame(TEXT), title: 'x'.repeat(100) }, { ...frame(TEXT), title: 'x'.repeat(101) }],
        [
          'summary',
          { ...frame(TEXT), summary: 'x'.repeat(500) },
          { ...frame(TEXT), summary: 'x'.repeat(501) },
        ],
        ['blocks', frame(...times(12, TEXT)), frame(...times(13, TEXT))],
        ['text', frame({ ...TEXT, text: 'x'.repeat(2000) }), frame({ ...TEXT, text: 'x'.repeat(2001) })],
        [
          'figures',
          frame({ kind: 'figures', items: times(8, figure) }),
          frame({ kind: 'figures', items: times(9, figure) }),
        ],
        [
          'columns',
          frame({ kind: 'table', columns: times(6, 'a'), rows: [times(6, 1)] }),
          frame({ kind: 'table', columns: times(7, 'a'), rows: [times(6, 1)] }),
        ],
        [
          'rows',
          frame({ kind: 'table', columns: ['a'], rows: times(50, ['b']) }),
          frame({ kind: 'table', columns: ['a'], rows: times(51, ['b']) }),
        ],
        [
          'bars',
          frame({ kind: 'progress', items: times(8, { label: 'a', value: 1 }) }),
          frame({ kind: 'progress', items: times(9, { label: 'a', value: 1 }) }),
        ],
        [
          'buttons',
          frame({ kind: 'buttons', items: ['a', 'b', 'c', 'd'.repeat(60)] }),
          frame({ kind: 'buttons', items: ['a', 'b', 'c', 'd'.repeat(61)] }),
        ],
        ['answers', frame(BUTTONS, TEXT), frame(BUTTONS, { kind: 'buttons', items: ['x', 'y', 'z'] })],
        [
          'words of a button',
          frame({ kind: 'buttons', items: ['Yes', 'No'] }),
          frame({ kind: 'buttons', items: ['Yes', ' Yes '] }),
        ],
      ];
      for (const [name, most, over] of cases) {
        expect(`${name}: ${problemsOf(most).join()}`).toBe(`${name}: `);
        expect(`${name}: ${problemsOf(over).length}`).toBe(`${name}: 1`);
      }
      const large = frame(...times(12, { ...TEXT, text: 'ü'.repeat(1000) }));
      expect(problemsOf(large)[0]).toContain(`at most ${FRAGMENT_BYTES_MAX}`);
    });

    await it('does not list the same mistake without end', async () => {
      const rows = times(50, ['a', 'b']);
      expect(problemsOf(frame({ kind: 'table', columns: ['a'], rows })).length).toBe(13);
    });

    await it('refuses anything else without throwing, and never takes a part', async () => {
      const cycle: Record<string, unknown> = {};
      cycle['blocks'] = [cycle];
      const odd = [undefined, null, 0, 'text', [], {}, () => 1, cycle, frame(null), frame([]), frame('text')];
      for (const value of odd) expect(checkFragment(value).ok).toBe(false);
      for (const kind of ['constructor', '__proto__', 'toString'])
        expect(checkFragment(frame({ kind })).ok).toBe(false);

      // The parts of good fragments put together at random: whatever is taken is taken again just the same.
      let seed = 7;
      const next = (below: number): number => {
        seed = (seed * 48271) % 2147483647;
        return seed % below;
      };
      const parts: unknown[] = [TEXT, FIGURES, TABLE, PROGRESS, 'a', '', 3, -1, NaN, null, true, [], {}];
      const names = ['kind', 'items', 'rows', 'columns', 'label', 'value', 'max', 'text', 'align', 'blocks'];
      const make = (depth: number): unknown => {
        const what = next(depth > 3 ? 1 : 4);
        if (what === 0 || what === 3) return parts[next(parts.length)];
        if (what === 1) return times(next(4), 0).map(() => make(depth + 1));
        const base = parts[next(4)] as Record<string, unknown>;
        return { ...base, [names[next(names.length)]!]: make(depth + 1) };
      };
      let taken = 0;
      for (let round = 0; round < 3000; round++) {
        const check = checkFragment(frame(make(0), ...(next(2) === 0 ? [make(0)] : [])));
        if (!check.ok) {
          expect(check.problems.length > 0).toBe(true);
          continue;
        }
        taken++;
        expect(readFragment(check.fragment)).toStrictEqual(check.fragment);
        expect(fragmentText(check.fragment).includes('undefined')).toBe(false);
      }
      expect(taken > 50 && taken < 3000).toBe(true);
    });

    await it('reads a stored one again, and leaves a newer one alone', async () => {
      const fragment = read(frame(TABLE));
      expect(readFragment(JSON.parse(JSON.stringify(fragment)))).toStrictEqual(fragment);
      expect(readFragment({ ...fragment, v: 2 })).toBe(null);
      expect(readFragment({ ...fragment, blocks: [{ kind: 'page' }] })).toBe(null);
      expect(readFragment(frame(TABLE))).toBe(null);
      expect(readFragment('text')).toBe(null);
    });

    await it('makes one line of a label, and drops what no label can show', async () => {
      const fragment = read({
        title: ' Two\n lines\t\u0000 ',
        summary: 'half \ud800 a sign',
        blocks: [{ kind: 'text', text: '\n\na\r\nb\u0007\n' }],
      });
      expect(fragment.title).toBe('Two lines');
      expect(fragment.summary).toBe('half a sign');
      expect(fragment.blocks[0]).toStrictEqual({ kind: 'text', text: 'a\nb' });
      // Marks nobody sees: one turns the words around, the others would carry something along.
      const [buttons] = read(
        frame({ kind: 'buttons', items: ['A\u202egreed\u{e0041}', 'No\u200b', '👩\u200d🚀'] }),
      ).blocks;
      expect(buttons?.kind === 'buttons' && buttons.items).toStrictEqual(['Agreed', 'No', '👩\u200d🚀']);
      expect(problemsOf(frame({ kind: 'text', text: '\u0000 ' }))).toStrictEqual([
        'blocks[0].text: must not be empty',
      ]);
    });
  });

  await describe('a fragment as text', async () => {
    await it('says everything the widgets show', async () => {
      expect(fragmentText(read(frame(TEXT, FIGURES, TABLE, PROGRESS, BUTTONS)))).toBe(
        [
          '**Harbour trip**',
          '',
          'It takes three days.',
          '',
          'Take the **early** train.',
          '',
          '- Total: **410 €** (two people)',
          '',
          '| Room | Price |',
          '| :-- | --: |',
          '| North | 80 |',
          '| South \\| sea | 95 |',
          '',
          '- Booked: 3 / 5',
          '- Paid: 40 %',
          '',
          '- ▸ Look for a cheaper room',
          '- ▸ Plan it like this',
        ].join('\n'),
      );
    });

    await it('comes out of our own Markdown with the same cells, pipes and empty ones included', async () => {
      const rows = [
        ['a|b', ''],
        ['c\\|d', 'e'],
        ['ends in \\', 'f'],
      ];
      const text = fragmentText(read(frame({ kind: 'table', columns: ['x', 'y'], rows })));
      const table = markdownBlocks(text).find((block) => block.kind === 'table');
      expect(table?.kind === 'table' && table.rows).toStrictEqual(rows);
    });

    await it('reads as the same words wherever they stand, whatever they look like in Markdown', async () => {
      const plain = [
        '2*3*4',
        '*a*',
        '**a**',
        '***',
        '_a_',
        '__a__',
        'my_app',
        '`a`',
        '``',
        'a\\*b*',
        'ends in \\',
        '~~a~~',
        '~~~',
        '~5 or ~6',
        '[a](https://example.org)',
        '[x] a',
        '# a',
        '#1',
        '> a',
        '- a',
        '-5',
        '+ a',
        '---',
        '- - -',
        '1. a',
        '2) a',
        '3.5',
        'a | b',
        '\\|',
        'ä_b_ä',
      ];
      // Pango markup without its tags would hide an italic 3, so a tag is a mistake here.
      for (const words of plain) {
        const text = fragmentText(
          read({
            title: words,
            summary: words,
            blocks: [
              { kind: 'figures', items: [{ label: words, value: words, note: words }] },
              { kind: 'table', columns: [words], rows: [[words]] },
              { kind: 'progress', items: [{ label: words, value: 1 }] },
            ],
          }),
        );
        const shown = escapeMarkup(words);
        const [head, figures, table, progress, ...rest] = markdownBlocks(text);
        expect(rest.length).toBe(0);
        expect(head?.kind === 'text' && head.markup).toBe(`<b>${shown}</b>\n\n${shown}`);
        expect(figures?.kind === 'list' && figures.items.map(({ markup }) => markup)).toStrictEqual([
          `${shown}: <b>${shown}</b> (${shown})`,
        ]);
        expect(table?.kind === 'table' && [table.header, ...table.rows]).toStrictEqual([[shown], [shown]]);
        expect(progress?.kind === 'list' && progress.items.map(({ markup }) => markup)).toStrictEqual([
          `${shown}: 1 %`,
        ]);
      }
    });

    await it('leaves alone what is no marker, for a terminal that shows the text as it is', async () => {
      const words = 'my_app: ~5 of 3.5 - #1 (a) & 4 > 3';
      expect(fragmentText(read({ ...frame(TEXT), summary: words })).split('\n')[2]).toBe(words);
    });

    await it('escapes what an agent wrote on the way to the screen', async () => {
      const bad = '<b onclick="x">&';
      const fragment = read({
        title: bad,
        summary: bad,
        blocks: [
          { kind: 'figures', items: [{ label: bad, value: bad, note: bad }] },
          { kind: 'table', columns: [bad], rows: [[bad]] },
          { kind: 'progress', items: [{ label: bad, value: 1 }] },
        ],
      });
      const shown = JSON.stringify(
        markdownBlocks(fragmentText(fragment)).map(({ source: _, ...rest }) => rest),
      );
      expect(shown.includes('<b onclick')).toBe(false);
      expect(shown.split('&lt;b onclick').length - 1).toBe(8);
    });

    await it('closes code the agent left open, so that the next block is still one', async () => {
      const text = fragmentText(read(frame({ kind: 'text', text: 'Run:\n~~~~sh\nmake\n```' }, TABLE)));
      expect(markdownBlocks(text).map((block) => block.kind)).toStrictEqual(['text', 'code', 'table']);
    });
  });
};
