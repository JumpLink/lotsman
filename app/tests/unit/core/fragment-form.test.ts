/** The form of a fragment (ADR 0065): what an agent may ask, what a person may answer, and the message. Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';
import type { FragmentAnswer, TranscriptEntry } from '@lotsman/session';
import {
  answerText,
  checkedAnswer,
  checkFragment,
  firstDay,
  fragmentText,
  libraryTranslator,
  markdownBlocks,
  parseOrigin,
  setLibraryTranslator,
  shownFieldValue,
  startValue,
  steppedValue,
  typedValue,
  type FormBlock,
  type FormField,
  type Fragment,
} from '@lotsman/core';

const AT = '2026-12-30T10:00:00.000Z';
const NAME = { type: 'text', label: 'Name' };
const ROOM = { type: 'choice', label: 'Room', options: ['Attic', 'Harbour view'] };
const FOOD = { type: 'switch', label: 'With breakfast' };
const NIGHTS = { type: 'number', label: 'Nights', min: 1, max: 14, value: 3 };
const FROM = { type: 'date', label: 'From', min: '2026-07-01', max: '2026-08-31', optional: true };

const frame = (fields: unknown, ...more: unknown[]) => ({
  title: 'Three nights',
  summary: 'What I need to book.',
  blocks: [{ kind: 'form', fields }, ...more],
});
const problems = (...fields: unknown[]): readonly string[] => {
  const check = checkFragment(frame(fields));
  return check.ok ? [] : check.problems;
};
const read = (...fields: unknown[]): Fragment => {
  const check = checkFragment(frame(fields));
  if (!check.ok) throw new Error(check.problems.join('\n'));
  return check.fragment;
};
const fieldOf = (field: object): FormField => (read(field).blocks[0] as FormBlock).fields[0]!;
/** The value, or `!` and what is wrong. */
const typed = (field: object, text: string): string => {
  const got = typedValue(fieldOf(field), text);
  return 'value' in got ? got.value : `!${got.problem}`;
};

export default async () => {
  await describe('a form an agent sends', async () => {
    await it('says every mistake with its place', () => {
      expect(problems(NAME, ROOM, FOOD, NIGHTS, FROM)).toStrictEqual([]);
      for (const [field, said] of [
        [
          { type: 'password', label: 'a' },
          'fields[0].type: must be one of text, choice, switch, number, date',
        ],
        [null, 'fields[0].type: must be one of'],
        [{ type: 'text' }, 'fields[0].label: must be text'],
        [{ ...NAME, options: ['a'] }, 'unknown field "options"'],
        [{ ...NAME, optional: 'yes' }, 'fields[0].optional: must be true or false'],
        [{ ...FOOD, optional: true }, 'unknown field "optional"'],
        [{ ...ROOM, options: ['a', 'a'] }, 'fields[0].options[1]: is there twice'],
        [{ ...ROOM, value: 'Cellar' }, 'fields[0].value: is not something this field takes'],
        [{ ...NIGHTS, value: 15 }, 'fields[0].value: is not something this field takes'],
        [{ ...NIGHTS, min: 15 }, 'fields[0].max: must not be less than min'],
        [{ ...NIGHTS, step: 0 }, 'fields[0].step: must be more than 0'],
        [{ ...NIGHTS, step: 0.00001 }, 'has more than 4 decimals'],
        [{ ...NIGHTS, max: 1e10 }, 'must be from'],
        [{ ...FROM, min: '2026-02-30' }, 'fields[0].min: must be a day like "2026-08-01"'],
        [{ ...FROM, value: '2026-09-01' }, 'fields[0].value: is not something this field takes'],
      ] as const)
        expect(problems(field).join('\n')).toContain(said);
      expect(problems(NAME, NAME)).toStrictEqual(['blocks[0].fields[1].label: is there twice']);
    });

    await it('keeps to its limits, to the last one', () => {
      const names = (count: number) => Array.from({ length: count }, (_, i) => ({ ...NAME, label: `L${i}` }));
      const options = (count: number) => ({
        ...ROOM,
        options: Array.from({ length: count }, (_, i) => `O${i}`),
      });
      for (const [good, bad] of [
        [names(12), names(13)],
        [[options(12)], [options(13)]],
        [[{ ...NAME, label: 'x'.repeat(80) }], [{ ...NAME, label: 'x'.repeat(81) }]],
        [[{ ...NAME, note: 'x'.repeat(120) }], [{ ...NAME, note: 'x'.repeat(121) }]],
        [[{ ...NAME, value: 'x'.repeat(500) }], [{ ...NAME, value: 'x'.repeat(501) }]],
      ] as const)
        expect([problems(...good).length, problems(...bad).length]).toStrictEqual([0, 1]);
    });

    await it('is the only thing to answer in its fragment', () => {
      const both = checkFragment(frame([NAME], { kind: 'buttons', items: ['Yes'] }));
      expect(both.ok ? '' : both.problems.join()).toContain('only one block to answer with');
    });

    await it('reads as a list that can be answered in words, and as nothing but the words', () => {
      const text = fragmentText(
        read(
          { ...NAME, label: '2*3*4', note: 'as `in` it' },
          { ...ROOM, value: 'Attic' },
          FOOD,
          NIGHTS,
          FROM,
        ),
      );
      expect(text.split('\n\n').at(-1)!.split('\n')).toStrictEqual([
        '- ▸ 2\\*3\\*4 (as \\`in\\` it)',
        '- ▸ Room: **Attic** · Harbour view',
        '- ▸ With breakfast: ✗',
        '- ▸ Nights: 3 (1 – 14)',
        '- ▸ From: (2026-07-01 – 2026-08-31)',
      ]);
      const list = markdownBlocks(text).at(-1);
      expect(list?.kind === 'list' && list.items.length).toBe(5);
    });
  });

  await describe('what a person fills in', async () => {
    await it('begins with what the agent put there', () => {
      const starts = [NAME, { ...ROOM, value: 'Attic' }, FOOD, { ...FOOD, value: true }, NIGHTS, FROM];
      expect(starts.map((each) => startValue(fieldOf(each)))).toStrictEqual(['', 'Attic', '✗', '✓', '3', '']);
    });

    await it('is taken as it stands in the message, or says what is wrong', () => {
      for (const [field, text, value] of [
        [NAME, '  a\n b\u202e ', 'a b'],
        [NAME, ' ', '!Fill this in'],
        [{ ...NAME, optional: true }, ' ', ''],
        [ROOM, '', '!Choose one'],
        [ROOM, 'Cellar', '!This does not fit here'],
        [NIGHTS, '07', '7'],
        [NIGHTS, '99', '!From 1 to 14'],
        [NIGHTS, '2.5', '!Only whole numbers'],
        [NIGHTS, 'two', '!Write a number like 12'],
        [NIGHTS, '1e1', '!Write a number like 12'],
        [NIGHTS, '2,5', '!Write a number like 12'],
        [{ type: 'number', label: 'a' }, '-0', '0'],
        [{ type: 'number', label: 'a' }, '99999999999', '!This does not fit here'],
        [{ type: 'number', label: 'a', min: 1, step: 0.5 }, '0.5', '!At least 1'],
        [{ type: 'number', label: 'a', max: 9, step: 0.5 }, '2.55', '!At most 1 decimal'],
        [{ type: 'number', label: 'a', step: 0.5 }, '2.', '!Write a number like 12.5'],
        [{ ...FROM, optional: false }, '', '!Choose a day'],
        [FROM, '2026-08-01', '2026-08-01'],
        [FROM, '2026-09-01', '!From 1 Jul 2026 to 31 Aug 2026'],
        [{ type: 'date', label: 'a', min: '2026-07-01' }, '2026-06-30', '!Not before 1 Jul 2026'],
      ] as const)
        expect([text, typed(field, text)]).toStrictEqual([text, value]);
    });

    await it('is typed and shown with the decimal sign of the language, and sent with a point', () => {
      const before = libraryTranslator();
      const context = (about: string, msgid: string) => (about === 'decimal sign' ? ',' : msgid);
      setLibraryTranslator(Object.assign((msgid: string) => msgid, { plural: before.plural, context }));
      try {
        const price = { type: 'number', label: 'Price', step: 0.01 };
        expect([typed(price, '18,5'), typed(price, '1.500')]).toStrictEqual([
          '18.5',
          '!Write a number like 12,5',
        ]);
        expect(shownFieldValue(fieldOf(price), '18.5')).toBe('18,5');
      } finally {
        setLibraryTranslator(before);
      }
    });

    await it('opens a calendar with today, or the nearest day there is', () => {
      const field = fieldOf(FROM) as FormField & { type: 'date' };
      const days = ['2026-01-01', '2026-07-15', '2027-01-01'];
      expect(days.map((day) => firstDay(field, day))).toStrictEqual([
        '2026-07-01',
        '2026-07-15',
        '2026-08-31',
      ]);
      expect(firstDay({}, days[0]!)).toBe(days[0]!);
    });

    await it('goes up and down in steps without the noise of floating numbers, within the limits', () => {
      const field = fieldOf({ type: 'number', label: 'a', min: 0, max: 0.4, step: 0.1 }) as FormField & {
        type: 'number';
      };
      const up = [''];
      for (let i = 0; i < 6; i++) up.push(steppedValue(field, up.at(-1)!, 1));
      expect(up.slice(1)).toStrictEqual(['0', '0.1', '0.2', '0.3', '0.4', '0.4']);
      expect(steppedValue(field, '0', -1)).toBe('0');
      expect(steppedValue(fieldOf(NIGHTS) as typeof field, '', 1)).toBe('1');
    });
  });

  await describe('a form that is answered', async () => {
    const form = read(NAME, ROOM, FOOD, NIGHTS, FROM);
    const VALUES = ['A. Example', 'Attic', '✓', '3', ''];
    const shown: TranscriptEntry = {
      kind: 'agent',
      text: fragmentText(form),
      at: AT,
      fragment: { id: 'c1', data: form },
    };
    const answer = (values: readonly string[]): FragmentAnswer => ({ fragment: 'c1', values });
    const taken = (values: readonly string[], text = answerText(form, values)) =>
      checkedAnswer([shown], answer(values), text) !== null;

    await it('says each field in the message, also an empty one', () => {
      const text = answerText(form, VALUES);
      expect(text).toBe(
        '"Three nights":\n- Name: A. Example\n- Room: Attic\n- With breakfast: ✓\n- Nights: 3\n- From: –',
      );
      expect(parseOrigin(text)).toBe(null);
    });

    await it('is noted only when every value is one its field takes', () => {
      expect(taken(VALUES)).toBe(true);
      expect(taken(VALUES, answerText(form, VALUES).replace('Attic', 'Harbour view'))).toBe(false);
      const wrong = (index: number, value: string) => VALUES.map((each, i) => (i === index ? value : each));
      for (const values of [
        VALUES.slice(0, 4),
        [...VALUES, ''],
        wrong(0, ''),
        wrong(0, 'a\n- Room: Cellar'),
        wrong(1, 'Cellar'),
        wrong(2, 'yes'),
        wrong(3, '15'),
        wrong(3, '3.0'),
        wrong(4, '2026-09-01'),
        wrong(4, 'soon'),
      ])
        expect(taken(values)).toBe(false);
    });
  });
};
