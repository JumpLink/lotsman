/** The cache's pure half: what a file may hold, what a pick shows as, what is sent. */
import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { choicesToApply, sanitizeCachedOptions, withChoices } from '@lotsman/core';

const options = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'a',
    options: [
      { value: 'a', name: 'A' },
      { value: 'b', name: 'B' },
    ],
  },
  { id: 'fast', name: 'Fast', type: 'boolean', currentValue: false },
] as unknown as SessionConfigOption[];

export default async () => {
  await describe('config cache', async () => {
    await it('reads garbage as nothing and keeps only well-formed options', async () => {
      expect(sanitizeCachedOptions(null)).toBe(null);
      expect(sanitizeCachedOptions({ id: 'x' })).toBe(null);
      expect(sanitizeCachedOptions([{ id: 1 }, 'x', null])).toBe(null);
      expect(sanitizeCachedOptions([...options, { id: 'bad' }])?.length).toBe(2);
    });

    await it('shows a pick as current and ignores one that is not offered', async () => {
      const shown = withChoices(
        options,
        new Map<string, string | boolean>([
          ['model', 'b'],
          ['fast', true],
        ]),
      );
      expect(shown.map((option) => option.currentValue)).toStrictEqual(['b', true]);
      const stale = withChoices(
        options,
        new Map<string, string | boolean>([
          ['model', 'gone'],
          ['nope', 'x'],
        ]),
      );
      expect(stale.map((option) => option.currentValue)).toStrictEqual(['a', false]);
    });

    await it('sends only picks the agent offers and that differ from its current value', async () => {
      const picks = new Map<string, string | boolean>([
        ['model', 'b'],
        ['fast', false],
        ['gone', 'x'],
      ]);
      expect(choicesToApply(options, picks)).toStrictEqual([{ id: 'model', value: 'b' }]);
      expect(choicesToApply(options, new Map([['model', 'zzz']]))).toStrictEqual([]);
    });
  });
};
