/** The numbers behind a chart (ADR 0065 point 6): scales, labels, colours, and what an agent may send. */

import { describe, expect, it } from '@gjsify/unit';

import {
  barRange,
  CHART_COLORS,
  CHART_SURFACE,
  chartNumber,
  chartPortion,
  checkFragment,
  fragmentText,
  lineScale,
  markdownBlocks,
  libraryTranslator,
  placedLabels,
  progressValue,
  setLibraryTranslator,
  shownValue,
} from '@lotsman/core';

const frame = (block: unknown) => ({ title: 'Costs', summary: 'Mostly the room.', blocks: [block] });
const chart = (over: object = {}) => ({
  kind: 'chart',
  type: 'bar',
  unit: '€',
  labels: ['Room', 'Food'],
  series: [{ name: 'Cost', values: [240, 72] }],
  ...over,
});
const problems = (over: object): readonly string[] => {
  const check = checkFragment(frame(chart(over)));
  return check.ok ? [] : check.problems;
};
const many = (count: number) => Array.from({ length: count }, (_, i) => `L${i}`);
const series = (count: number, values: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `S${i}`,
    values: Array.from({ length: values }, () => i),
  }));

/** The contrast of two colours by WCAG 2. */
function contrast(a: string, b: string): number {
  const light = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map((at) => {
      const c = parseInt(hex.slice(at, at + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

export default async () => {
  await describe('a chart an agent sends', async () => {
    await it('is taken up to its limits, and not one over', async () => {
      for (const [type, most, labels] of [
        ['bar', 3, 24],
        ['line', 4, 60],
      ] as const) {
        const of = (s: number, l: number) => problems({ type, labels: many(l), series: series(s, l) }).length;
        expect(of(most, labels)).toBe(0);
        expect(of(most + 1, labels) > 0).toBe(true);
        expect(of(most, labels + 1) > 0).toBe(true);
      }
      expect(problems({ unit: undefined })).toStrictEqual([]);
      expect(problems({ labels: [2025, 2026] })).toStrictEqual([]);
    });

    await it('says what is wrong with it, and where', async () => {
      const said = (over: object) => problems(over).join('\n');
      expect(said({ type: 'pie' })).toContain('blocks[0].type: must be "bar" or "line"');
      expect(said({ labels: ['a'] })).toContain('blocks[0].series[0].values: has 2 numbers for 1 labels');
      expect(said({ type: 'line', labels: ['a'], series: series(1, 1) })).toContain('at least 2');
      expect(said({ series: [{ name: 'x', values: [1, null] }] })).toContain('values[1]: must be a number');
      expect(said({ series: [{ name: 'x', values: [1, 1e16] }] })).toContain('values[1]: is too large');
      expect(said({ series: [{ name: 'x', values: [1, 2], color: 'red' }] })).toContain(
        'unknown field "color"',
      );
    });

    await it('reads as a table with the same numbers', async () => {
      const over = {
        labels: ['Room', '2*3*4 | b'],
        series: [
          { name: 'By train', values: [240, 72.5] },
          { name: 'By car', values: [-1, 0] },
        ],
      };
      const check = checkFragment(frame(chart(over)));
      if (!check.ok) throw new Error(check.problems.join());
      const table = markdownBlocks(fragmentText(check.fragment)).find(({ kind }) => kind === 'table');
      expect(table?.kind === 'table' && [table.header, ...table.rows]).toStrictEqual([
        ['', 'By train (€)', 'By car (€)'],
        ['Room', '240', '-1'],
        ['2*3*4 | b', '72.5', '0'],
      ]);
    });
  });

  await describe('the scale of a chart', async () => {
    await it('starts bars at zero, on whichever side they are', async () => {
      expect(barRange([240, 98])).toStrictEqual({ min: 0, max: 240 });
      expect(barRange([-5, -2])).toStrictEqual({ min: -5, max: 0 });
      expect(barRange([-5, 20])).toStrictEqual({ min: -5, max: 20 });
      expect(barRange([0, 0])).toStrictEqual({ min: 0, max: 1 });
      expect(chartPortion(120, barRange([240]))).toBe(0.5);
    });

    await it('has round steps around lines, and zero when it is near', async () => {
      expect(lineScale([820, 2400], 4).ticks).toStrictEqual([0, 1000, 2000, 3000]);
      expect(lineScale([-7.9, 8], 4).ticks).toStrictEqual([-10, -5, 0, 5, 10]);
      expect(lineScale([98.2, 99.1], 4).ticks).toStrictEqual([98, 98.5, 99, 99.5]);
      expect(lineScale([0.1, 0.3], 4).ticks).toStrictEqual([0, 0.1, 0.2, 0.3]);
    });

    await it('holds every value, whatever comes', async () => {
      const numbers = [0, 1, -1, 1e15, -1e15, 1e-15, 5e-324, 1 / 3, 1e15 - 1, 7, 99.999999];
      for (const a of numbers)
        for (const b of numbers) {
          const { min, max, ticks } = lineScale([a, b], 4);
          expect(ticks.length >= 2 && ticks.length <= 5).toBe(true);
          expect(new Set(ticks).size).toBe(ticks.length);
          for (const value of [a, b]) {
            const part = chartPortion(value, { min, max });
            expect(part > -1e-6 && part < 1 + 1e-6).toBe(true);
          }
        }
    });

    await it('writes a number short enough to read', async () => {
      const written = [0, 240, 18.5, 1 / 3, 2400, 12345, -1234567, 1e15, 1e-9].map(chartNumber);
      expect(written.map((each) => each.replace(/\u202f/g, ' '))).toStrictEqual([
        '0',
        '240',
        '18.5',
        '0.333333',
        '2400',
        '12 345',
        '-1 234 570',
        '1 000 000 000 000 000',
        '1e-9',
      ]);
    });

    await it('is shown with the decimal sign of the language, and stored as it came', async () => {
      const before = libraryTranslator();
      const context = (about: string, msgid: string) => (about === 'decimal sign' ? ',' : msgid);
      setLibraryTranslator(Object.assign((msgid: string) => msgid, { plural: before.plural, context }));
      try {
        expect([18.5, 12345.5, 240].map(chartNumber)).toStrictEqual(['18,5', '12\u202f345,5', '240']);
        // Words are the agent's own: a version is no number.
        expect([18.5, '18.5', 'v1.2.3', 2026].map(shownValue)).toStrictEqual([
          '18,5',
          '18.5',
          'v1.2.3',
          '2026',
        ]);
        const half = { label: 'Tests', value: 2.5, max: 7.5 };
        expect(progressValue(half, shownValue)).toBe('2,5 / 7,5');

        const check = checkFragment({
          title: 'Numbers',
          summary: 'All kinds.',
          blocks: [
            { kind: 'figures', items: [{ label: 'Total', value: 18.5 }] },
            { kind: 'table', columns: ['Price'], rows: [[18.5]] },
            { kind: 'progress', items: [half] },
            chart({ labels: [0.5, 1], series: [{ name: 'Cost', values: [18.5, 2] }] }),
          ],
        });
        if (!check.ok) throw new Error(check.problems.join('; '));
        const text = fragmentText(check.fragment);
        expect(text.includes(',5')).toBe(false);
        for (const each of ['**18.5**', '| 18.5 |', '2.5 / 7.5', '| 0.5 | 18.5 |'])
          expect(text).toContain(each);
      } finally {
        setLibraryTranslator(before);
      }
    });
  });

  await describe('the labels under a line', async () => {
    const at = (index: number) => index * 50;
    const indexes = (width: number, gap = 10) =>
      placedLabels([width, width, width, width, width], at, 200, gap).map((l) => l.index);

    await it('are all there while they fit, else every second or third', async () => {
      expect(indexes(20)).toStrictEqual([0, 1, 2, 3, 4]);
      expect(indexes(45)).toStrictEqual([0, 2, 4]);
      expect(indexes(120)).toStrictEqual([0]);
    });

    await it('stay inside at both ends and never touch', async () => {
      const placed = placedLabels([40, 40, 40], (index) => index * 100, 200, 10);
      expect(placed.map(({ x }) => x)).toStrictEqual([0, 80, 160]);
    });
  });

  await describe('the colours of a chart', async () => {
    await it('have 3:1 against the card in both styles, as many as there can be series', async () => {
      for (const mode of ['light', 'dark'] as const) {
        expect(new Set(CHART_COLORS[mode]).size).toBe(4);
        for (const color of CHART_COLORS[mode]) expect(contrast(color, CHART_SURFACE[mode]) >= 3).toBe(true);
      }
    });
  });
};
