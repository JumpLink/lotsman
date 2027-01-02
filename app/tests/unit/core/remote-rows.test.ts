import { describe, expect, it } from '@gjsify/unit';

import { parseWireSessions, toWireSession, wireListed } from '@lotsman/core';
import { newSession, withMovedTo, type SessionRecord, listedOf } from '@lotsman/session';

import { isRemoteKey, mergeRows, RemoteRows, remoteKey } from '../../../src/core/remote-rows.ts';
import { groupByDate, nestTree } from '../../../src/core/session-groups.ts';

const local = (id: string, at: string, parent?: string): SessionRecord => ({
  ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at }),
  ...(parent ? { parent } : {}),
});

const wire = (id: string, updatedAt: string, extra: Record<string, string> = {}) => ({
  id,
  agent: 'beta',
  folder: 'proj',
  label: `label ${id}`,
  updatedAt,
  ...extra,
});

export default async () => {
  await describe('remote rows', async () => {
    const rows = RemoteRows.from(
      [
        {
          id: 'dev-b',
          name: 'Phone',
          online: false,
          sessions: [
            wire('r1', '2026-09-30T12:00:00.000Z', { activity: 'waiting' }),
            wire('r2', '2026-09-30T08:00:00.000Z', { parent: 'r1' }),
            wire('r3', '2026-09-30T09:00:00.000Z', { parent: 'l1', parentDevice: 'here' }),
          ],
        },
      ],
      'here',
    );

    await it('keys a remote session apart from every local id', async () => {
      expect(rows.records.map((record) => record.id)).toStrictEqual([
        remoteKey('dev-b', 'r1'),
        remoteKey('dev-b', 'r2'),
        remoteKey('dev-b', 'r3'),
      ]);
      expect(isRemoteKey(remoteKey('dev-b', 'r1'))).toBe(true);
      expect(isRemoteKey('r1')).toBe(false);
    });

    await it('tells a row its device, name, online state and own id', async () => {
      expect(rows.of(remoteKey('dev-b', 'r1'))).toStrictEqual({
        device: 'dev-b',
        name: 'Phone',
        online: false,
        sessionId: 'r1',
        activity: 'waiting',
      });
      expect(rows.of('l1')).toBe(undefined);
      const shelved = {
        ...wire('r1', '2026-09-30T12:00:00.000Z'),
        archived: true as const,
        mayArchive: true as const,
        favourite: true as const,
        mayFavourite: true as const,
      };
      const away = RemoteRows.from([{ id: 'dev-b', name: 'Phone', online: true, sessions: [shelved] }], null);
      expect(away.of(remoteKey('dev-b', 'r1'))).toStrictEqual({
        device: 'dev-b',
        name: 'Phone',
        online: true,
        sessionId: 'r1',
        archived: true,
        mayArchive: true,
        favourite: true,
        mayFavourite: true,
      });
      const running = { ...wire('r1', '2026-09-30T12:00:00.000Z'), mayRestart: true as const };
      const one = RemoteRows.from([{ id: 'dev-b', name: 'Phone', online: true, sessions: [running] }], null);
      expect(one.of(remoteKey('dev-b', 'r1'))?.mayRestart).toBe(true);
      expect([...rows.activity()]).toStrictEqual([[remoteKey('dev-b', 'r1'), 'waiting']]);
    });

    await it('sorts local and remote rows together by activity', async () => {
      const merged = mergeRows([local('l1', '2026-09-30T10:00:00.000Z')], rows, false);
      const order = groupByDate(merged, new Date('2026-09-30T13:00:00.000Z')).flatMap((group) =>
        group.records.map((record) => record.id),
      );
      expect(order).toStrictEqual([
        remoteKey('dev-b', 'r1'),
        'l1',
        remoteKey('dev-b', 'r3'),
        remoteKey('dev-b', 'r2'),
      ]);
    });

    await it('nests a child under its parent on the same device and on this one', async () => {
      const tree = nestTree(mergeRows([local('l1', '2026-09-30T10:00:00.000Z')], rows, false));
      const parentOf = new Map(tree.map((row) => [row.record.id, row.parent?.id]));
      expect(parentOf.get(remoteKey('dev-b', 'r2'))).toBe(remoteKey('dev-b', 'r1'));
      expect(parentOf.get(remoteKey('dev-b', 'r3'))).toBe('l1');
    });

    await it('nests under a parent on a third device by its key', async () => {
      const third = RemoteRows.from(
        [
          {
            id: 'dev-c',
            name: 'Server',
            online: true,
            sessions: [wire('c1', '2026-09-30T10:00:00.000Z', { parent: 'r1', parentDevice: 'dev-b' })],
          },
        ],
        'here',
      );
      expect(third.records[0]?.parent).toBe(remoteKey('dev-b', 'r1'));
    });

    await it('nests a local child under its parent on another device', async () => {
      const child = { ...local('l2', '2026-09-30T11:00:00.000Z', 'r1'), parentDevice: 'dev-b' };
      const tree = nestTree(mergeRows([child], rows, false));
      expect(tree.find((row) => row.record.id === 'l2')?.parent?.id).toBe(remoteKey('dev-b', 'r1'));
      expect(mergeRows([child], rows, true)[0]?.parent).toBe('r1');
    });

    await it('only this device leaves the remote rows out', async () => {
      expect(mergeRows([local('l1', '2026-09-30T10:00:00.000Z')], rows, true).map((r) => r.id)).toStrictEqual(
        ['l1'],
      );
    });
  });

  await describe('a session that moved to another device (ADR 0040)', async () => {
    const at = '2026-12-20T10:00:00.000Z';
    const movedWire = (id: string, device: string) =>
      ({
        id,
        agent: 'pi',
        folder: 'proj',
        label: `label ${id}`,
        updatedAt: at,
        movedTo: { device, name: 'Phone', at },
      }) as const;

    await it('shows only the live copy when two devices list the same session', async () => {
      const rows = RemoteRows.from(
        [
          { id: 'dev-pc', name: 'PC', online: true, sessions: [movedWire('s1', 'dev-phone')] },
          { id: 'dev-phone', name: 'Phone', online: true, sessions: [wire('s1', at), wire('s2', at)] },
        ],
        'dev-viewer',
      );
      const keys = mergeRows([], rows, false).map((row) => row.id);
      expect(keys).toStrictEqual([remoteKey('dev-phone', 's1'), remoteKey('dev-phone', 's2')]);
    });

    await it('hides this device’s moved record behind the live copy elsewhere, and shows it without one', async () => {
      const mine = { ...local('s1', at), movedTo: { device: 'dev-phone', name: 'Phone', at } };
      const live = RemoteRows.from(
        [{ id: 'dev-phone', name: 'Phone', online: true, sessions: [wire('s1', at)] }],
        'dev-pc',
      );
      expect(mergeRows([mine], live, false).map((row) => row.id)).toStrictEqual([
        remoteKey('dev-phone', 's1'),
      ]);
      // The phone is not listed (offline, or no `view`): the read-only record stays, so nothing vanishes.
      expect(mergeRows([mine], RemoteRows.empty, false).map((row) => row.id)).toStrictEqual(['s1']);
      // Only this device: the remote rows are not shown, so the record stays too.
      expect(mergeRows([mine], live, true).map((row) => row.id)).toStrictEqual(['s1']);
    });

    await it('goes over the wire whole, with the reader named "here", and an incomplete mark is dropped', async () => {
      const moved = withMovedTo(local('s1', at), { device: 'dev-viewer', name: 'Phone', at });
      const sent = toWireSession(listedOf(moved), undefined, 'dev-viewer');
      expect(sent.movedTo).toStrictEqual({ device: 'here', name: 'Phone', at });
      expect(toWireSession(listedOf(moved), undefined, 'dev-other').movedTo?.device).toBe('dev-viewer');
      const parsed = parseWireSessions({
        sessions: [
          { ...wire('a', at), movedTo: { device: 'd', name: 'Phone', at } },
          { ...wire('b', at), movedTo: { device: 'd' } },
          { ...wire('c', at), movedTo: 'phone' },
        ],
      });
      expect(parsed?.map((session) => session.movedTo?.name ?? null)).toStrictEqual(['Phone', null, null]);
    });

    await it('carries the mark onto a remote row, with the reader as "here"', async () => {
      const rows = RemoteRows.from(
        [{ id: 'dev-pc', name: 'PC', online: true, sessions: [movedWire('s1', 'here')] }],
        'dev-viewer',
      );
      expect(rows.records[0]?.movedTo).toStrictEqual({ device: 'dev-viewer', name: 'Phone', at });
    });
  });

  await describe('subagents of another device (ADR 0051)', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const mine = { ...local('sub', at), parent: 's1', agentChild: true as const };

    await it('cross with their mark, and are rows of the same kind here', async () => {
      const sent = toWireSession(listedOf(mine), 'running', 'dev-viewer');
      expect(sent.agentChild).toBe(true);
      expect(toWireSession(listedOf(local('s1', at))).agentChild).toBeUndefined();
      const parsed = parseWireSessions({ sessions: [wire('s1', at), sent] })!;
      const rows = RemoteRows.from([{ id: 'dev-pc', name: 'PC', online: true, sessions: parsed }], null);
      const row = rows.records.find((record) => record.id === remoteKey('dev-pc', 'sub'));
      expect(row?.agentChild).toBe(true);
      expect(row?.parent).toBe(remoteKey('dev-pc', 's1'));
      // Never without a parent: that would be a session nobody can reach.
      const { parent: _gone, ...alone } = sent;
      expect(parseWireSessions({ sessions: [alone] })?.[0]?.agentChild).toBeUndefined();
    });

    await it('never push a session out of the list, which the other side takes whole or not at all', async () => {
      const subs = Array.from({ length: 600 }, (_, n) => ({
        ...mine,
        id: `sub_${n}`,
        updatedAt: `2026-12-01T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
      }));
      const listed = wireListed([...subs, local('s1', at), local('s2', at)].map(listedOf));
      expect(listed.slice(0, 2).map((record) => record.id)).toStrictEqual(['s1', 's2']);
      expect(listed.length).toBe(500);
      expect(parseWireSessions({ sessions: listed.map((record) => toWireSession(record)) })?.length).toBe(
        500,
      );
    });
  });
};
