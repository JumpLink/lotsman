import { describe, expect, it } from '@gjsify/unit';

import {
  REMOTE_ASIDE_MS,
  REMOTE_HIDDEN_MS,
  REMOTE_SEEN_MS,
  inSight,
  remoteDue,
  remotePaceMs,
} from '../../../src/core/remote-pace.ts';

export default async () => {
  await describe('how often other devices are asked for their sessions', async () => {
    await it('often for what is on screen, rarely for what is not', async () => {
      expect(remotePaceMs({ window: true, list: true, page: false })).toBe(REMOTE_SEEN_MS);
      expect(remotePaceMs({ window: true, list: false, page: true })).toBe(REMOTE_SEEN_MS);
      expect(remotePaceMs({ window: true, list: false, page: false })).toBe(REMOTE_ASIDE_MS);
      expect(remotePaceMs({ window: false, list: true, page: true })).toBe(REMOTE_HIDDEN_MS);
    });

    await it('a window behind the lock screen is out of sight, whatever the desktop says of it', async () => {
      const shown = { mapped: true, suspended: false, locked: false };
      expect(inSight(shown)).toBe(true);
      expect(inSight({ ...shown, locked: true })).toBe(false);
      expect(inSight({ ...shown, suspended: true })).toBe(false);
      expect(inSight({ ...shown, mapped: false })).toBe(false);
    });

    await it('a timer that comes round a little early still counts, and back in sight is asked at once', async () => {
      const seen = { window: true, list: true, page: false };
      expect(remoteDue(REMOTE_SEEN_MS - 20, seen)).toBe(true);
      expect(remoteDue(100, seen)).toBe(false);
      expect(remoteDue(Infinity, { ...seen, window: false })).toBe(true);
      expect(remoteDue(REMOTE_ASIDE_MS, { ...seen, window: false })).toBe(false);
      expect(remoteDue(REMOTE_ASIDE_MS, seen)).toBe(true);
      // The clock was set back.
      expect(remoteDue(-5_000, seen)).toBe(true);
    });
  });
};
