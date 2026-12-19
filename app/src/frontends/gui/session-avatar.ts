/**
 * A session's avatar in the sidebar (#323): a colour and a symbolic icon derived from its id, so a
 * row is found again by look, like a contact in a messenger. Derived, never stored: the same id
 * gives the same avatar on every device, and a record gains no field.
 *
 * **The id is the session's own, never the list key.** Another device's session stands in the list
 * under `remote:<device>:<id>` (`core/remote-rows.ts`); hashing that key gave one session a different
 * avatar on each device. `avatarOfRow` is the one way a row gets its avatar.
 */

import { AVATAR_GLYPHS, isAvatarGlyph } from '@lotsman/core';

/** CSS classes in `css.ts`, each an Adwaita palette tone. */
export const AVATAR_COLORS = [
  'lotsman-avatar-blue',
  'lotsman-avatar-teal',
  'lotsman-avatar-green',
  'lotsman-avatar-yellow',
  'lotsman-avatar-orange',
  'lotsman-avatar-red',
  'lotsman-avatar-pink',
  'lotsman-avatar-purple',
] as const;

/** The symbols live in `@lotsman/core`, where the naming agent's answer is checked against them (ADR 0039). */
export { AVATAR_GLYPHS };

export interface SessionAvatar {
  color: (typeof AVATAR_COLORS)[number];
  icon: (typeof AVATAR_GLYPHS)[number];
}

/** FNV-1a: small, stable across GJS and Node, well spread for short ids. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function avatarOf(sessionId: string): SessionAvatar {
  const h = hash(sessionId);
  return {
    color: AVATAR_COLORS[h % AVATAR_COLORS.length],
    icon: AVATAR_GLYPHS[Math.floor(h / AVATAR_COLORS.length) % AVATAR_GLYPHS.length],
  };
}

/**
 * The avatar of a list row. `origin` is the row's `RemoteOrigin` for another device's session: its
 * `sessionId` is the id the session has on the device it runs on, which is what that device hashes.
 */
export function avatarOfRow(
  key: string,
  origin?: { readonly sessionId: string },
  icon?: string,
): SessionAvatar {
  const avatar = avatarOf(origin?.sessionId ?? key);
  // The naming agent's pick (ADR 0039) replaces the hashed symbol; the colour stays the id's.
  return isAvatarGlyph(icon) ? { ...avatar, icon } : avatar;
}
