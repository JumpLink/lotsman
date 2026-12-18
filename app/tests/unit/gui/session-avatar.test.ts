import { describe, expect, it } from '@gjsify/unit';

import { AVATAR_COLORS, AVATAR_GLYPHS, avatarOf } from '../../../src/frontends/gui/session-avatar.ts';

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

    await it('spreads many sessions over the sets', async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) seen.add(avatarOf(`session-${i}`).color);
      expect(seen.size).toBe(AVATAR_COLORS.length);
    });
  });
};
