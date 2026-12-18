/**
 * `core/compaction.ts` — a history being compacted is shown, not mistaken for a hang. The shapes are
 * opencode's own (`_meta["opencode/compaction"]` on `session_info_update`); the values are synthetic.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  COMPACTION_RUNNING,
  compactionLine,
  foldCompaction,
  isCompactCommand,
  OPENCODE_COMPACTION_KEY,
} from '@lotsman/core';

function info(compaction: unknown): Record<string, unknown> {
  return { sessionUpdate: 'session_info_update', _meta: { [OPENCODE_COMPACTION_KEY]: compaction } };
}

export default async () => {
  await describe('compaction — folding updates', async () => {
    await it('started is running, completed is over', async () => {
      const running = foldCompaction(null, info({ status: 'started', reason: 'auto' }));
      expect(running).toStrictEqual(COMPACTION_RUNNING);
      expect(foldCompaction(running, info({ status: 'completed', reason: 'auto' }))).toBe(null);
    });

    await it('failed keeps the reason the agent gave', async () => {
      const failed = foldCompaction(
        COMPACTION_RUNNING,
        info({
          status: 'failed',
          error: { type: 'compaction.interrupted', message: 'Compaction was interrupted' },
        }),
      );
      expect(failed).toStrictEqual({ state: 'failed', reason: 'Compaction was interrupted' });
      expect(foldCompaction(COMPACTION_RUNNING, info({ status: 'failed' }))).toStrictEqual({
        state: 'failed',
        reason: null,
      });
    });

    await it('leaves every other update, and unknown statuses, alone', async () => {
      expect(foldCompaction(COMPACTION_RUNNING, { sessionUpdate: 'agent_message_chunk' })).toBe(
        COMPACTION_RUNNING,
      );
      expect(foldCompaction(null, { sessionUpdate: 'session_info_update', _meta: { other: 1 } })).toBe(null);
      expect(foldCompaction(null, info({ status: 'sideways' }))).toBe(null);
      expect(foldCompaction(null, info('nonsense'))).toBe(null);
    });
  });

  await describe('compaction — a /compact command', async () => {
    await it('is the command itself, never a sentence that mentions it', async () => {
      expect(isCompactCommand('/compact')).toBe(true);
      expect(isCompactCommand('  /compact keep the API notes')).toBe(true);
      expect(isCompactCommand('/compaction')).toBe(false);
      expect(isCompactCommand('please /compact')).toBe(false);
    });
  });

  await describe('compaction — the line the chat shows', async () => {
    await it('says it works while running, and why it failed', async () => {
      expect(compactionLine(null)).toBe(null);
      // A snapshot from an older host has no field at all.
      expect(compactionLine(undefined)).toBe(null);
      expect(compactionLine(COMPACTION_RUNNING)).toContain('Compacting');
      const failed = compactionLine({ state: 'failed', reason: 'Compaction was interrupted' });
      expect(failed).toContain('failed');
      expect(failed).toContain('Compaction was interrupted');
      expect(compactionLine({ state: 'failed', reason: null })).toContain('failed');
    });
  });
};
