/** The cache's pure half: what a file may hold, what a pick shows as, what is sent. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { choicesToApply, sanitizeCachedOptions, withChoices } from '@lotsman/core';

import { fileConfigCache } from '../../../src/core/config-cache.ts';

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

  await describe('config cache file', async () => {
    await it('keeps the version a probe wrote, across a chat write', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-cache-'));
      try {
        const cache = fileConfigCache(join(dir, 'agent-options.json'));
        expect(cache.probed('pi')).toBe(null);
        cache.writeProbed('pi', options, '1.0.0');
        expect(cache.probed('pi')).toStrictEqual({ version: '1.0.0' });
        cache.write('pi', options.slice(0, 1));
        expect(cache.probed('pi')).toStrictEqual({ version: '1.0.0' });
        expect(cache.read('pi')?.length).toBe(1);
        cache.writeProbed('pi', [], '2.0.0');
        expect(cache.read('pi')).toBe(null);
        expect(cache.probed('pi')).toStrictEqual({ version: '2.0.0' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('reads a list written before versions, as of an unknown version', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-cache-'));
      try {
        const file = join(dir, 'agent-options.json');
        writeFileSync(file, JSON.stringify({ pi: options }));
        const cache = fileConfigCache(file);
        expect(cache.read('pi')?.length).toBe(2);
        expect(cache.probed('pi')).toStrictEqual({ version: null });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
};
