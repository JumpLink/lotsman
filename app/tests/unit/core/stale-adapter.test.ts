/**
 * A chat whose agent process started before its adapter changed runs the old adapter, and with it the old
 * model list (issue #433). It says so, with a way to restart only its agent. Times are synthetic.
 */
import { describe, expect, it } from '@gjsify/unit';

import { staleAdapterNotice } from '@lotsman/core';

const CHANGED = '2026-01-02T10:00:00.000Z';

export default async () => {
  await describe('stale adapter notice', async () => {
    await it('an agent started before the change is told to restart, named by its label', async () => {
      const view = staleAdapterNotice('claude', '2026-01-02T09:00:00.000Z', CHANGED);
      expect(view).toStrictEqual({
        heading: 'A newer adapter for Claude Code is installed',
        body: 'This chat still runs the old one, so new models may be missing. Restarting the agent keeps the conversation.',
        button: 'Restart agent',
      });
    });

    await it('an agent started after the change, no change, or no running agent: nothing', async () => {
      expect(staleAdapterNotice('claude', '2026-01-02T11:00:00.000Z', CHANGED)).toBe(null);
      expect(staleAdapterNotice('claude', '2026-01-02T09:00:00.000Z', undefined)).toBe(null);
      expect(staleAdapterNotice('claude', null, CHANGED)).toBe(null);
      expect(staleAdapterNotice('claude', undefined, CHANGED)).toBe(null);
    });

    await it('an unreadable time is never stale', async () => {
      expect(staleAdapterNotice('claude', 'yesterday', CHANGED)).toBe(null);
    });
  });
};
