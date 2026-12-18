/**
 * A session's avatar in the sidebar (#323): a colour and a symbolic icon derived from its id, so a
 * row is found again by look, like a contact in a messenger. Derived, never stored: the same id
 * gives the same avatar on every device, and a record gains no field.
 *
 * **The id is the session's own, never the list key.** Another device's session stands in the list
 * under `remote:<device>:<id>` (`core/remote-rows.ts`); hashing that key gave one session a different
 * avatar on each device. `avatarOfRow` is the one way a row gets its avatar.
 */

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

/** Adwaita symbolic icons, checked present in the icon theme. */
export const AVATAR_GLYPHS = [
  'utilities-terminal-symbolic',
  'applications-science-symbolic',
  'emoji-nature-symbolic',
  'emoji-objects-symbolic',
  'emoji-travel-symbolic',
  'emoji-food-symbolic',
  'emoji-activities-symbolic',
  'starred-symbolic',
  'weather-clear-symbolic',
  'applications-engineering-symbolic',
  'face-smile-symbolic',
] as const;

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
export function avatarOfRow(key: string, origin?: { readonly sessionId: string }): SessionAvatar {
  return avatarOf(origin?.sessionId ?? key);
}
