/**
 * A chat whose agent process started before its adapter changed runs the old adapter, and with it the old
 * model list (issue #433). It says so, with a way to restart only its agent. Times are synthetic.
 */
import { describe, expect, it } from '@gjsify/unit';

import { compareAdapterStamps, staleAdapterNotice } from '@lotsman/core';

const CHANGES = new Map([['claude', '2026-01-02T10:00:00.000Z']]);
const before = { agentId: 'claude', since: '2026-01-02T09:00:00.000Z' };

export default async () => {
  await describe('stale adapter notice', async () => {
    await it("a process started before its agent's adapter changed is told to restart", async () => {
      expect(staleAdapterNotice(before, CHANGES)).toStrictEqual({
        heading: 'Another version of the adapter for Claude Code is installed',
        body:
          'This chat still runs the one it started with, so new models may be missing. Restarting the ' +
          'agent keeps the conversation.',
        button: 'Restart agent',
      });
    });

    await it('an agent that is its own adapter, or has two programs, is named without one', async () => {
      const changes = new Map([['opencode', '2026-01-02T10:00:00.000Z']]);
      const view = staleAdapterNotice({ agentId: 'opencode', since: '2026-01-02T09:00:00.000Z' }, changes);
      expect(view?.heading).toBe('Another version of OpenCode is installed');
    });

    await it('with background work it says that this ends too, instead of waiting for it', async () => {
      const view = staleAdapterNotice(before, CHANGES, true);
      expect(view?.body.endsWith('but ends its background scripts and watchers.')).toBe(true);
    });

    await it('started after the change, another agent changed, or no process: nothing', async () => {
      expect(staleAdapterNotice({ agentId: 'claude', since: '2026-01-02T11:00:00.000Z' }, CHANGES)).toBe(
        null,
      );
      expect(staleAdapterNotice({ agentId: 'pi', since: '2026-01-02T09:00:00.000Z' }, CHANGES)).toBe(null);
      expect(staleAdapterNotice(null, CHANGES)).toBe(null);
      expect(staleAdapterNotice(undefined, CHANGES)).toBe(null);
    });

    await it('an unreadable time is never stale', async () => {
      expect(staleAdapterNotice({ agentId: 'claude', since: 'yesterday' }, CHANGES)).toBe(null);
    });
  });

  await describe('adapter stamps on disk', async () => {
    const old = { version: '0.118.1', changedAt: '2026-01-01T00:00:00.000Z' };
    const updated = { version: '0.119.2', changedAt: '2026-01-02T08:30:00.000Z' };

    await it('a changed version is a change at the time its manifest was written', async () => {
      const result = compareAdapterStamps(new Map([['claude', old]]), new Map([['claude', updated]]));
      expect(result.changed).toStrictEqual([{ agentId: 'claude', at: updated.changedAt }]);
      expect(result.seen.get('claude')).toStrictEqual(updated);
    });

    await it('the same version, or a first sighting, is no change', async () => {
      expect(
        compareAdapterStamps(new Map([['claude', old]]), new Map([['claude', old]])).changed,
      ).toStrictEqual([]);
      expect(compareAdapterStamps(new Map(), new Map([['claude', updated]])).changed).toStrictEqual([]);
    });

    await it('an unreadable stamp keeps the one seen, so the change is reported once it reads again', async () => {
      const during = compareAdapterStamps(new Map([['claude', old]]), new Map());
      expect(during.changed).toStrictEqual([]);
      expect(during.seen.get('claude')).toStrictEqual(old);
      expect(compareAdapterStamps(during.seen, new Map([['claude', updated]])).changed.length).toBe(1);
    });
  });
};
