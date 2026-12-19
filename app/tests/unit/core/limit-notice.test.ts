/**
 * `core/limit-notice.ts` — a rate limit or a model refusal as a banner, not a dialog. Both runtimes,
 * no display.
 */
import { describe, expect, it } from '@gjsify/unit';

import { failureToShow, isLimitNoticeKind, limitNotice, limitNoticeDue } from '@lotsman/core';

const AT = '2026-12-19T10:00:00.000Z';
const NONE: ReadonlySet<string> = new Set();

export default async () => {
  await describe('limit notice', async () => {
    await it('is the banner for a rate limit and a model refusal, and nothing that forces a decision', async () => {
      expect(isLimitNoticeKind('rate-limit')).toBe(true);
      expect(isLimitNoticeKind('model')).toBe(true);
      for (const kind of ['auth', 'key', 'unsupported', 'quota', 'denied'] as const) {
        expect(isLimitNoticeKind(kind)).toBe(false);
      }
    });

    await it('earns no dialog: failureToShow answers null for both kinds', async () => {
      expect(failureToShow({ status: 'failed', kind: 'rate-limit', message: 'x' }, null)).toBe(null);
      expect(failureToShow({ status: 'failed', kind: 'model', message: 'x' }, null)).toBe(null);
      expect(failureToShow({ status: 'failed', kind: 'auth', message: 'x' }, null)).not.toBe(null);
    });

    await it("carries the provider's end time and the sentence about it", async () => {
      const notice = limitNotice('rate-limit', 'The limit ends in about 10 min.', AT, 600);
      expect(notice.until).toBe('2026-12-19T10:10:00.000Z');
      expect(notice.body).toContain('10 min');
      expect(notice.heading.length > 0).toBe(true);
      expect(limitNotice('model', 'agent text', AT, null).body).not.toContain('agent text');
    });

    await it('is due until dismissed or until the limit is over', async () => {
      const notice = limitNotice('rate-limit', '', AT, 600);
      const now = Date.parse(AT) + 1000;
      expect(limitNoticeDue(notice, NONE, now)).toBe(true);
      expect(limitNoticeDue(notice, new Set([AT]), now)).toBe(false);
      expect(limitNoticeDue(notice, NONE, Date.parse(AT) + 600_000)).toBe(false);
      expect(limitNoticeDue(limitNotice('model', '', AT, null), NONE, now + 1e9)).toBe(true);
      expect(limitNoticeDue(null, NONE, now)).toBe(false);
    });

    await it('comes back after a dismissal when the refusal repeats', async () => {
      const later = limitNotice('rate-limit', '', '2026-12-19T10:01:00.000Z', null);
      expect(limitNoticeDue(later, new Set([AT]), Date.parse(AT))).toBe(true);
    });
  });
};
