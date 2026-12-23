import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NEW_CHAT, UnsentDrafts, unsentFile } from '../../../src/core/unsent-store.ts';

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'unsent-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const chat = (openSessionId: string | null, unsent: string) => ({ openSessionId, unsent });

export default async () => {
  await describe('unsent-store: what was typed and not sent survives a restart', async () => {
    await it('the next copy has the words before anything is opened, from a private file', async () => {
      withDir((dir) => {
        new UnsentDrafts(dir).save([chat('s1', 'half a sentence\n\nand a queued one')]);
        expect(statSync(unsentFile(dir)).mode & 0o777).toBe(0o600);
        const next = new UnsentDrafts(dir);
        expect(next.take('s1')).toBe('half a sentence\n\nand a queued one');
        expect(next.take('s1')).toBe('');
      });
    });

    await it('words that were sent do not come back', async () => {
      withDir((dir) => {
        new UnsentDrafts(dir).save([chat('s1', 'x')]);
        const next = new UnsentDrafts(dir);
        const open = chat('s1', next.take('s1'));
        next.save([open]);
        expect(new UnsentDrafts(dir).size).toBe(1);
        next.save([chat('s1', '')]);
        expect(existsSync(unsentFile(dir))).toBe(false);
      });
    });

    await it('words of a conversation nobody opened stay through every save', async () => {
      withDir((dir) => {
        new UnsentDrafts(dir).save([chat('s1', 'one'), chat('s2', 'two')]);
        const next = new UnsentDrafts(dir);
        next.take('s1');
        next.save([chat('s1', 'one, longer'), chat(null, 'a chat that has no session yet')]);
        const third = new UnsentDrafts(dir);
        expect(third.size).toBe(3);
        expect(third.take('s1')).toBe('one, longer');
        expect(third.take('s2')).toBe('two');
      });
    });

    await it('words of a chat without a session are there for the next new chat', async () => {
      withDir((dir) => {
        new UnsentDrafts(dir).save([chat(null, 'one'), chat('s1', 'x'), chat(null, 'two')]);
        const next = new UnsentDrafts(dir);
        expect(next.take(NEW_CHAT)).toBe('one\n\ntwo');
        next.save([chat(null, 'one\n\ntwo')]);
        expect(new UnsentDrafts(dir).take(NEW_CHAT)).toBe('one\n\ntwo');
      });
    });

    await it('a retired chat leaves its words, an empty one nothing', async () => {
      withDir((dir) => {
        const drafts = new UnsentDrafts(dir);
        drafts.keep('s1', 'words');
        drafts.keep('s2', '  ');
        drafts.save([]);
        expect(new UnsentDrafts(dir).size).toBe(1);
      });
    });

    await it('an unchanged window writes nothing', async () => {
      withDir((dir) => {
        const drafts = new UnsentDrafts(dir);
        drafts.save([chat('s1', 'x')]);
        rmSync(unsentFile(dir));
        drafts.save([chat('s1', 'x')]);
        expect(existsSync(unsentFile(dir))).toBe(false);
      });
    });

    await it('reads a missing or damaged file as nothing', async () => {
      withDir((dir) => {
        expect(new UnsentDrafts(dir).size).toBe(0);
        writeFileSync(unsentFile(dir), 'not json');
        expect(new UnsentDrafts(dir).size).toBe(0);
        writeFileSync(unsentFile(dir), '{"s1": 4, "s2": "kept"}');
        const drafts = new UnsentDrafts(dir);
        expect(drafts.size).toBe(1);
        expect(drafts.take('s2')).toBe('kept');
      });
    });
  });
};
