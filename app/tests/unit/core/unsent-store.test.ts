import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { collectUnsent, readUnsent, unsentFile, writeUnsent } from '../../../src/core/unsent-store.ts';

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'unsent-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('unsent-store: what was typed and not sent survives a restart', async () => {
    await it('reads back what it wrote, in a private file', async () => {
      withDir((dir) => {
        writeUnsent(dir, new Map([['s1', 'half a sentence\n\nand a queued one']]));
        expect(readUnsent(dir).get('s1')).toBe('half a sentence\n\nand a queued one');
        expect(statSync(unsentFile(dir)).mode & 0o777).toBe(0o600);
      });
    });

    await it('removes the file when nothing is unsent', async () => {
      withDir((dir) => {
        writeUnsent(dir, new Map([['s1', 'x']]));
        writeUnsent(dir, new Map());
        expect(existsSync(unsentFile(dir))).toBe(false);
      });
    });

    await it('reads a missing or damaged file as nothing', async () => {
      withDir((dir) => {
        expect(readUnsent(dir).size).toBe(0);
        writeFileSync(unsentFile(dir), 'not json');
        expect(readUnsent(dir).size).toBe(0);
        writeFileSync(unsentFile(dir), '{"s1": 4, "s2": "kept"}');
        expect([...readUnsent(dir).keys()].join()).toBe('s2');
      });
    });

    await it('a chat overrides what was kept, and an empty one drops nothing', async () => {
      const kept = new Map([
        ['retired', 'old words'],
        ['open', 'stale'],
        ['built', 'not put back yet'],
      ]);
      const all = collectUnsent(kept, [
        { sessionId: 'open', text: 'new words' },
        { sessionId: 'built', text: '  ' },
        { sessionId: null, text: 'a chat that has no session yet' },
      ]);
      expect(JSON.stringify([...all])).toBe(
        '[["retired","old words"],["open","new words"],["built","not put back yet"]]',
      );
    });
  });
};
