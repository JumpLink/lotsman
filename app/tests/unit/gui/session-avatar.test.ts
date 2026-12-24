import { describe, expect, it } from '@gjsify/unit';

import { parseWireSessions, toWireSession } from '@lotsman/core';
import { newSession, listedOf } from '@lotsman/session';

import { mergeRows, RemoteRows } from '../../../src/core/remote-rows.ts';
import {
  AVATAR_COLORS,
  AVATAR_GLYPHS,
  avatarOf,
  avatarOfRow,
} from '../../../src/frontends/gui/session-avatar.ts';

/** The avatars a device shows: its own records, and `served` as another device's list sends them. */
function shown(
  own: ReturnType<typeof newSession>[],
  served: { device: string; records: ReturnType<typeof newSession>[] } | null,
  here: string,
): Map<string, ReturnType<typeof avatarOf>> {
  const remote = served
    ? RemoteRows.from(
        [
          {
            id: served.device,
            name: 'Other',
            online: true,
            sessions: served.records.map((record) => toWireSession(listedOf(record), undefined, here)),
          },
        ],
        here,
      )
    : RemoteRows.empty;
  const out = new Map<string, ReturnType<typeof avatarOf>>();
  for (const row of mergeRows(own, remote, false)) {
    const origin = remote.of(row.id);
    out.set(origin?.sessionId ?? row.id, avatarOfRow(row.id, origin, row.avatarIcon));
  }
  return out;
}

export default async () => {
  await describe('the session avatar (#323)', async () => {
    await it('is the same for the same session, every time', async () => {
      expect(avatarOf('01a2850e-aaaa')).toStrictEqual(avatarOf('01a2850e-aaaa'));
    });

    await it('picks a colour class and an icon from the fixed sets', async () => {
      const a = avatarOf('x');
      expect(AVATAR_COLORS.includes(a.color)).toBe(true);
      expect(AVATAR_GLYPHS.includes(a.icon)).toBe(true);
    });

    await it('is the same on the device a session runs on and on one that sees it remotely', async () => {
      // Synthetic ids. Enough of them that a key-derived avatar cannot agree by chance.
      const at = '2026-01-01T00:00:00.000Z';
      const records = Array.from({ length: 40 }, (_, i) => ({
        ...newSession({ id: `synthetic-${i}`, agent: 'alpha', cwd: '/synthetic/proj', title: `t${i}`, at }),
        // A sub-session, and one whose parent runs on the viewing device.
        ...(i % 3 === 1 ? { parent: `synthetic-${i - 1}` } : {}),
        ...(i % 3 === 2 ? { parent: 'on-viewer', parentDevice: 'dev-viewer' } : {}),
      }));
      const atHome = shown(records, null, 'dev-home');
      const away = shown(
        [newSession({ id: 'on-viewer', agent: 'alpha', cwd: '/synthetic', title: 'v', at })],
        { device: 'dev-home', records },
        'dev-viewer',
      );
      for (const record of records) expect(away.get(record.id)).toStrictEqual(atHome.get(record.id));
      // And the other way round: the viewer's own session, listed by the first device.
      const back = shown([], { device: 'dev-viewer', records: [records[0]] }, 'dev-home');
      expect(back.get('synthetic-0')).toStrictEqual(atHome.get('synthetic-0'));
    });

    await it('does not hash the list key of a remote row', async () => {
      expect(avatarOfRow('remote:dev-a:abc', { sessionId: 'abc' })).toStrictEqual(avatarOf('abc'));
      expect(avatarOfRow('abc')).toStrictEqual(avatarOf('abc'));
    });

    await it('spreads many sessions over the sets', async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) seen.add(avatarOf(`session-${i}`).color);
      expect(seen.size).toBe(AVATAR_COLORS.length);
    });

    await it('takes the symbol the naming agent picked, keeps the colour, ignores one off the list (ADR 0039)', async () => {
      const hashed = avatarOf('abc');
      const picked = avatarOfRow('abc', undefined, 'starred-symbolic');
      expect(picked.icon).toBe('starred-symbolic');
      expect(picked.color).toBe(hashed.color);
      expect(avatarOfRow('abc', undefined, 'not-an-icon')).toStrictEqual(hashed);
    });

    await it('shows the picked symbol on a device that sees the session remotely', async () => {
      const at = '2026-01-01T00:00:00.000Z';
      const named = {
        ...newSession({ id: 'synthetic-named', agent: 'alpha', cwd: '/synthetic', title: 't', at }),
        avatarIcon: 'starred-symbolic',
      };
      const away = shown([], { device: 'dev-home', records: [named] }, 'dev-viewer');
      expect(away.get('synthetic-named')).toStrictEqual(
        shown([named], null, 'dev-home').get('synthetic-named'),
      );
      expect(away.get('synthetic-named')?.icon).toBe('starred-symbolic');
    });

    await it("drops an icon off the list from another device's list, and keeps the session", async () => {
      const row = { id: 's', agent: 'alpha', folder: 'p', label: 't', updatedAt: '2026-01-01T00:00:00.000Z' };
      const parsed = parseWireSessions({
        sessions: [
          { ...row, id: 'ok', icon: 'starred-symbolic' },
          { ...row, id: 'bad', icon: '../../etc/passwd' },
          { ...row, id: 'num', icon: 7 },
          { ...row, id: 'obj', icon: { name: 'starred-symbolic' } },
        ],
      });
      expect(parsed?.map((session) => [session.id, session.icon ?? null])).toStrictEqual([
        ['ok', 'starred-symbolic'],
        ['bad', null],
        ['num', null],
        ['obj', null],
      ]);
    });
  });
};
