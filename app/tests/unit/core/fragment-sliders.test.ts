/**
 * Sliders and their formulas (ADR 0065): the small language, what an agent may send, and the message.
 * Synthetic only.
 */

import { describe, expect, it } from '@gjsify/unit';
import type { TranscriptEntry } from '@lotsman/session';
import {
  answerText,
  calculate,
  checkedAnswer,
  checkFragment,
  fragmentText,
  libraryTranslator,
  nearestStep,
  readFormula,
  setLibraryTranslator,
  shownAmount,
  shownSlider,
  sliderResults,
  touchIntent,
  type Fragment,
  type SlidersBlock,
} from '@lotsman/core';

const NIGHTS = { name: 'nights', label: 'Nights', min: 1, max: 14, value: 3 };
const ROOM = { name: 'room', label: 'Room per night', min: 60, max: 150, step: 5, value: 80, unit: '€' };
const TOTAL = { name: 'total', label: 'Total', formula: 'nights * room + 98', unit: '€' };
const EACH = { label: 'For each of three', formula: 'total / 3', unit: '€' };
const block = (over: object = {}) => ({
  kind: 'sliders',
  items: [NIGHTS, ROOM],
  results: [TOTAL, EACH],
  send: true,
  ...over,
});
const frame = (...blocks: unknown[]) => ({ title: 'The trip', summary: 'Move it.', blocks });
const problems = (over: object): string => {
  const check = checkFragment(frame(block(over)));
  return check.ok ? '' : check.problems.join('\n');
};
const read = (...blocks: unknown[]): Fragment => {
  const check = checkFragment(frame(...blocks));
  if (!check.ok) throw new Error(check.problems.join('\n'));
  return check.fragment;
};

const VALUES = new Map([
  ['a', 7],
  ['b_2', 0.5],
]);
/** The result, or `!` and what is wrong. */
const result = (formula: string): number | string => {
  const got = readFormula(formula, new Set(VALUES.keys()));
  return 'problem' in got ? `!${got.problem}` : calculate(got.expression, VALUES);
};

export default async () => {
  await describe('a formula', async () => {
    await it('calculates as everybody learned it', () => {
      for (const [formula, value] of [
        ['1 + 2 * 3', 7],
        ['(1 + 2) * 3', 9],
        ['10 - 3 - 2', 5],
        ['8 / 4 / 2', 1],
        ['-a + 10', 3],
        ['2 * -a', -14],
        ['--a', 7],
        ['a*b_2', 3.5],
        ['min(a, 3, 5) + max(1, a)', 10],
        ['round(a * b_2)', 4],
        ['max(round(2.4), min(a, 1))', 2],
        [' 1.25 ', 1.25],
        ['1 / 0', Infinity],
      ] as const)
        expect([formula, result(formula)]).toStrictEqual([formula, value]);
      expect(result('0 / 0')).toBeNaN();
    });

    await it('knows nothing but its names and three functions', () => {
      for (const [formula, said] of [
        ['', 'ends too early'],
        ['1 +', 'ends too early'],
        ['(1', 'ends too early'],
        ['1 2', 'unexpected "2"'],
        ['1)', 'unexpected ")"'],
        ['* 2', 'unexpected "*"'],
        ['c + 1', 'does not know "c": there are a, b_2, min, max, round'],
        ['min', 'ends too early'],
        ['min()', 'unexpected ")"'],
        ['min + 1', 'unexpected "+" where "(" should be'],
        ['round(1, 2)', '"round" more than one'],
        ['a(1)', 'unexpected "("'],
        ['a.constructor', 'cannot be read from ".constructor"'],
        ['constructor', 'does not know "constructor"'],
        ['__proto__', 'cannot be read'],
        ['toString()', 'does not know "toString"'],
        ['a ** 2', 'unexpected "*"'],
        ['a = 1', 'cannot be read from "= 1"'],
        ['a; b_2', 'cannot be read'],
        ['`a`', 'cannot be read'],
        ['1e5', 'cannot be read'],
        ['2a', 'cannot be read'],
        ['1.2.3', 'cannot be read'],
        ['a[0]', 'cannot be read'],
        ['0x10', 'cannot be read'],
      ] as const)
        expect(`${formula} → ${result(formula)}`).toContain(said);
    });

    await it('has an end, however it is written', () => {
      expect(result(`${'1+'.repeat(24)}1`)).toBe(25);
      expect(result(`${'1+'.repeat(25)}1`)).toBe('!has more than 50 parts');
      expect(result(`${'('.repeat(24)}1${')'.repeat(24)}`)).toBe(1);
      expect(result('-'.repeat(200))).toBe('!has more than 50 parts');
      expect(result(' '.repeat(201))).toBe('!has more than 200 characters');
      expect(result(`1${' '.repeat(199)}`)).toBe(1);
    });

    await it('never throws, whatever stands in it', () => {
      const parts = [
        'a',
        'b_2',
        '1',
        '.5',
        '+',
        '-',
        '*',
        '/',
        '(',
        ')',
        ',',
        'min',
        'round',
        ' ',
        '"',
        '$',
        'é',
        '\n',
      ];
      let seed = 7;
      const next = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
      let good = 0;
      for (let i = 0; i < 4000; i++) {
        const formula = Array.from({ length: 1 + next(8) }, () => parts[next(parts.length)]).join('');
        if (typeof result(formula) === 'number') good += 1;
      }
      expect(good > 100).toBe(true);
    });
  });

  await describe('sliders an agent sends', async () => {
    await it('says every mistake with its place', () => {
      expect(problems({})).toBe('');
      for (const [over, said] of [
        [{ items: [{ ...NIGHTS, name: 'min' }] }, 'items[0].name: must be a name like'],
        [{ items: [NIGHTS, { ...ROOM, name: 'nights' }] }, 'items[1].name: is there twice'],
        [{ items: [NIGHTS, { ...ROOM, label: 'Nights' }] }, 'items[1].label: is there twice'],
        [{ items: [{ ...NIGHTS, max: 1 }] }, 'items[0].max: must be more than min'],
        [{ items: [{ ...NIGHTS, step: 0 }] }, 'items[0].step: must be more than 0'],
        [{ items: [{ ...NIGHTS, max: 1002 }] }, 'items[0].step: makes more than 1000 steps'],
        [{ items: [{ ...NIGHTS, value: 15 }] }, 'items[0].value: must be min plus a number of steps'],
        [{ items: [{ ...ROOM, value: 81 }] }, 'items[0].value: must be min plus a number of steps'],
        [{ items: [{ ...NIGHTS, min: undefined }] }, 'items[0].min: must be a number'],
        [{ results: [] }, 'results: must be a list with something in it'],
        [{ results: [EACH] }, 'results[0].formula: does not know "total": there are nights, room, min'],
        [{ results: [{ ...TOTAL, formula: 'total + 1' }] }, 'results[0].formula: does not know "total"'],
        [{ results: [{ ...TOTAL, formula: 7 }] }, 'results[0].formula: must be text'],
        [{ results: [{ ...TOTAL, name: 'room' }] }, 'results[0].name: is there twice'],
        [{ send: 'yes' }, 'send: must be true or false'],
      ] as const)
        expect(problems(over)).toContain(said);
      const many = (count: number) =>
        Array.from({ length: count }, (_, i) => ({ ...NIGHTS, name: `n${i}`, label: `N${i}` }));
      const last = { results: [{ label: 'a', formula: 'n0' }] };
      expect([problems({ items: many(6), ...last }), problems({ items: many(7), ...last })]).toStrictEqual([
        '',
        'blocks[0].items: has 7 entries, at most 6 are possible\nblocks[0].results[0].formula: does not know "n0": there are min, max, round',
      ]);
    });

    await it('can be answered only with "send", so others may stand beside buttons', () => {
      const buttons = { kind: 'buttons', items: ['Book it'] };
      expect(checkFragment(frame(block(), buttons)).ok).toBe(false);
      expect(checkFragment(frame(block({ send: false }), block({ send: false }), buttons)).ok).toBe(true);
    });

    await it('reads as text with what comes out at first', () => {
      const text = fragmentText(
        read(block({ results: [TOTAL, EACH, { label: 'By nothing', formula: 'room / 0', unit: '€' }] })),
      );
      expect(text.split('\n\n').at(-1)!.split('\n')).toStrictEqual([
        '- ▸ Nights: 3 (1 – 14)',
        '- ▸ Room per night: 80 € (60 – 150)',
        '- Total: **338 €**',
        '- For each of three: **112.67 €**',
        '- By nothing: **–**',
      ]);
    });
  });

  await describe('sliders a person moves', async () => {
    await it('stand on a step, without the noise of floating numbers', () => {
      const tenth = { name: 'a', label: 'a', min: 0.1, max: 1, step: 0.1, value: 0.1 };
      expect([0, 0.34, 0.35001, 0.7, 5].map((each) => nearestStep(tenth, each))).toStrictEqual([
        0.1, 0.3, 0.4, 0.7, 1,
      ]);
      const odd = { ...tenth, min: 0, max: 10, step: 4 };
      expect([9, 10].map((each) => nearestStep(odd, each))).toStrictEqual([8, 8]);
    });

    await it('give results that use earlier ones, in the language of the interface', () => {
      const sliders = read(block()).blocks[0] as SlidersBlock;
      expect(sliderResults(sliders)(['4', '150'])).toStrictEqual([698, 698 / 3]);
      const before = libraryTranslator();
      const context = (about: string, msgid: string) => (about === 'decimal sign' ? ',' : msgid);
      setLibraryTranslator(Object.assign((msgid: string) => msgid, { plural: before.plural, context }));
      try {
        expect(shownAmount(698 / 3, '€')).toBe('232,67 €');
        expect([
          shownAmount(1234567.891),
          shownAmount(0.01234),
          shownAmount(-0.001),
          shownAmount(NaN, '€'),
        ]).toStrictEqual(['1\u202f234\u202f567,89', '0,012', '-0,001', '–']);
        expect(shownSlider({ ...ROOM, step: 0.5 }, '80.5')).toBe('80,5 €');
      } finally {
        setLibraryTranslator(before);
      }
    });

    await it('leave a finger that goes up or down to the chat', () => {
      expect([
        touchIntent(3, 5),
        touchIntent(-9, 2),
        touchIntent(9, 12),
        touchIntent(0, -8),
        touchIntent(8, 8),
      ]).toStrictEqual(['wait', 'slide', 'scroll', 'scroll', 'scroll']);
    });

    await it('are sent with their results, which nobody can make up', () => {
      const trip = read(block());
      const text = answerText(trip, ['4', '150']);
      expect(text).toBe(
        '"The trip":\n- Nights: 4\n- Room per night: 150 €\n- Total: 698 €\n- For each of three: 232.67 €',
      );
      const shown: TranscriptEntry = {
        kind: 'agent',
        text: fragmentText(trip),
        at: '2026-12-30T10:00:00.000Z',
        fragment: { id: 'c1', data: trip },
      };
      const taken = (values: readonly string[], said = answerText(trip, values), from = shown) =>
        checkedAnswer([from], { fragment: 'c1', values }, said) !== null;
      expect(taken(['4', '150'])).toBe(true);
      expect(taken(['4', '150'], text.replace('698', '98'))).toBe(false);
      for (const values of [
        ['4'],
        ['4', '151'],
        ['0', '150'],
        ['4', 'NaN'],
        ['4', ''],
        ['4.0', '150'],
        ['4', '150', '1'],
      ])
        expect(taken(values)).toBe(false);
      const quiet = read(block({ send: false }));
      expect(taken(['4', '150'], text, { ...shown, fragment: { id: 'c1', data: quiet } })).toBe(false);
    });
  });
};
