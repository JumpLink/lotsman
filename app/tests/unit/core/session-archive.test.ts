/** The archive as a surface shows it (ADR 0055): whose rows are away, whom to ask, search and tidying. */
import { describe, expect, it } from '@gjsify/unit';

import { newSession, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { mergeRows, RemoteRows, remoteKey, type RemoteRowSession } from '../../../src/core/remote-rows.ts';
import {
  awayRows,
  favouriteRows,
  messageMatch,
  rowMatches,
  searchWords,
  shelfTargets,
  startedBy,
  untouchedSince,
} from '../../../src/core/session-archive.ts';

const AT = '2026-09-30T12:00:00.000Z';

const local = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at: AT }),
  ...extra,
});

const wire = (id: string, extra: Partial<RemoteRowSession> = {}): RemoteRowSession => ({
  id,
  agent: 'beta',
  folder: 'proj',
  label: id,
  updatedAt: AT,
  mayArchive: true,
  ...extra,
});

const phone = (sessions: RemoteRowSession[], online = true): RemoteRows =>
  RemoteRows.from([{ id: 'dev-b', name: 'Phone', online, sessions }], null);

const line = (kind: TranscriptEntry['kind'], text: string): TranscriptEntry => ({
  kind,
  text,
  at: AT,
  sessionId: 's',
});

export default async () => {
  await describe('rows that are favourites (ADR 0067)', async () => {
    await it('takes every device by its word, and none that is put away or stands below another', async () => {
      const star = { favouriteAt: AT };
      const rows = phone([
        wire('r1', { favourite: true }),
        wire('r2', { favourite: true, archived: true }),
        wire('r3', { favourite: true, parent: 'a', parentDevice: 'here' }),
        wire('r4'),
      ]);
      const records = [
        local('a', star),
        local('b'),
        local('c', { ...star, parent: 'a' }),
        local('d', { ...star, archivedAt: AT }),
        local('e', star),
      ];
      const away = awayRows(records, rows, new Map([['e', true]]));
      expect([...favouriteRows(records, rows, away)]).toStrictEqual(['a', remoteKey('dev-b', 'r1')]);
    });
  });

  await describe('rows that are put away', async () => {
    await it('takes what an archived session started here along, and what another device says of its own', async () => {
      const rows = phone([
        wire('r1', { archived: true }),
        wire('r2'),
        wire('r3', { parent: 'a', parentDevice: 'here' }),
      ]);
      const away = awayRows([local('a', { archivedAt: AT }), local('b', { parent: 'a' }), local('c')], rows);
      expect([...away].sort()).toStrictEqual(['a', 'b', remoteKey('dev-b', 'r1')]);
    });

    await it('believes what was just asked for until a device answers', async () => {
      const asked = new Map([
        ['a', false],
        ['c', true],
      ]);
      expect([
        ...awayRows([local('a', { archivedAt: AT }), local('c')], RemoteRows.empty, asked),
      ]).toStrictEqual(['c']);
    });
  });

  await describe('whom to ask', async () => {
    const parent = local('a');
    const child = local('b', { parent: 'a' });
    const there = wire('r1', { parent: 'a', parentDevice: 'here' });
    const under = wire('r2', { parent: 'r1' });

    await it('asks the other device for what runs there, and no host for what it takes along by itself', async () => {
      const rows = phone([there, under]);
      expect(shelfTargets(['a'], [parent, child], rows, 'devices').calls).toStrictEqual([
        { device: null, name: '', ids: ['a'], keys: ['a'] },
        { device: 'dev-b', name: 'Phone', ids: ['r1'], keys: [remoteKey('dev-b', 'r1')] },
      ]);
      expect(shelfTargets(['a'], [parent, child], rows, 'none').calls.length).toBe(1);
      expect(
        shelfTargets(['a'], [parent, child], rows, 'all').calls.map(({ ids }) => ids.join()),
      ).toStrictEqual(['a,b', 'r1,r2']);
    });

    await it('finds a child here of a session there', async () => {
      const here = local('c', { parent: 'r1', parentDevice: 'dev-b' });
      const targets = shelfTargets([remoteKey('dev-b', 'r1')], [here], phone([wire('r1')]), 'devices');
      expect(targets.calls.map(({ device, ids }) => `${device}:${ids.join()}`)).toStrictEqual([
        'null:c',
        'dev-b:r1',
      ]);
    });

    await it('names a device that cannot be asked', async () => {
      const off = shelfTargets(['a'], [parent], phone([there], false), 'devices');
      expect(off.calls.length).toBe(1);
      expect(off.unreachable).toStrictEqual(['Phone']);
      const { mayArchive: _none, ...barred } = there;
      expect(shelfTargets(['a'], [parent], phone([barred]), 'devices').unreachable).toStrictEqual(['Phone']);
    });

    await it('takes the copy along that a moved session left behind', async () => {
      const left = local('m', { movedTo: { device: 'dev-b', name: 'Phone', at: AT } });
      const rows = phone([wire('m')]);
      expect(mergeRows([left], rows, false).length).toBe(1);
      expect(shelfTargets([remoteKey('dev-b', 'm')], [left], rows, 'none').calls).toStrictEqual([
        { device: null, name: '', ids: ['m'], keys: ['m'] },
        { device: 'dev-b', name: 'Phone', ids: ['m'], keys: [remoteKey('dev-b', 'm')] },
      ]);
    });

    await it('does not let the same id on another device name a session here', async () => {
      const rows = phone([wire('m')]);
      const key = remoteKey('dev-b', 'm');
      const idsFor = (record: SessionRecord): string =>
        shelfTargets([key], [record], rows, 'none')
          .calls.map(({ device, ids }) => `${device}:${ids.join()}`)
          .join(' ');
      expect(idsFor(local('m'))).toBe('dev-b:m');
      // It moved, but somewhere else.
      expect(idsFor(local('m', { movedTo: { device: 'dev-c', name: 'Laptop', at: AT } }))).toBe('dev-b:m');
      // Nor the other way round.
      expect(shelfTargets(['m'], [local('m')], rows, 'none').calls.map(({ device }) => device)).toStrictEqual(
        [null],
      );
    });

    await it('follows a session that moved more than once', async () => {
      const first = local('m', { movedTo: { device: 'dev-b', name: 'Phone', at: AT } });
      const rows = RemoteRows.from(
        [
          { id: 'dev-c', name: 'Laptop', online: true, sessions: [wire('m')] },
          {
            id: 'dev-b',
            name: 'Phone',
            online: true,
            sessions: [wire('m', { movedTo: { device: 'dev-c', name: 'Laptop', at: AT } })],
          },
        ],
        null,
      );
      const { calls } = shelfTargets([remoteKey('dev-c', 'm')], [first], rows, 'none');
      expect(calls.map(({ device }) => device)).toStrictEqual([null, 'dev-c', 'dev-b']);
    });

    await it("never names an agent's own subagent, which goes with its parent", async () => {
      const sub = local('s', { parent: 'a', agentChild: true });
      expect(shelfTargets(['a'], [parent, sub], RemoteRows.empty, 'all').calls[0]?.ids).toStrictEqual(['a']);
      expect(startedBy('a', [parent, sub, child])).toStrictEqual(['b']);
    });
  });

  await describe('search', async () => {
    await it('wants every word, whatever the case and the accents', async () => {
      const record = local('x', { title: 'Über die Brücke' });
      expect(rowMatches(record, undefined, searchWords('BRUCKE uber'))).toBe(true);
      expect(rowMatches(record, undefined, searchWords('brücke fluss'))).toBe(false);
      expect(rowMatches(record, 'Phone', searchWords('phone alpha'))).toBe(true);
      expect(searchWords('  ').length).toBe(0);
    });

    await it('finds the newest message with the words, and not what a tool printed', async () => {
      const long = `${'a '.repeat(40)}the needle is here`;
      const turns = [line('user', 'needle one'), line('agent', long), line('tool', 'needle in a file')];
      const found = messageMatch(local('x', { turns }), searchWords('Needle'));
      expect(found?.startsWith('…')).toBe(true);
      expect(found?.includes('the needle is here')).toBe(true);
      expect(messageMatch(local('x', { turns }), searchWords('needle file'))).toBe(null);
      expect(messageMatch(local('x', { turns }), [])).toBe(null);
    });
  });

  await describe('what nobody touched', async () => {
    const day = (number: number): string => `2026-09-${String(number).padStart(2, '0')}T12:00:00.000Z`;
    const rows = [
      local('old', { updatedAt: day(1) }),
      local('oldchild', { updatedAt: day(2), parent: 'old' }),
      local('awake', { updatedAt: day(1) }),
      local('newchild', { updatedAt: day(29), parent: 'awake' }),
      local('new', { updatedAt: day(28) }),
      local('works', { updatedAt: day(1) }),
      local('odd', { updatedAt: 'x' }),
    ];

    await it('counts the newest in the tree, and leaves out what stays', async () => {
      const found = untouchedSince(rows, new Date(day(15)), ({ id }) => id === 'works');
      expect(found.map(({ record, below, updatedAt }) => `${record.id} ${below} ${updatedAt}`)).toStrictEqual(
        [`old 1 ${day(2)}`],
      );
    });
  });
};
