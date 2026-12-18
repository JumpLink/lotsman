/**
 * A session's avatar in the sidebar (#323): a colour and a symbolic icon derived from its id, so a
 * row is found again by look, like a contact in a messenger. Derived, never stored: the same id
 * gives the same avatar on every device, and a record gains no field.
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
