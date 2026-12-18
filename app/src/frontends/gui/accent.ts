/**
 * Lotsman's own accent colour (#323): the window does not follow the system accent, so on a phone
 * full of GNOME-blue apps this one is told apart at a glance. An Adwaita accent, not a hex value:
 * `Adw.accent_color_to_rgba` and `…_to_standalone_rgba` give the tones the theme itself would use
 * for it in a light and a dark window, contrast included.
 *
 * Pure: `main.ts` reads the tones from libadwaita and installs the sheet.
 */

/** The `Adw.AccentColor` name. Teal: the water a pilot boat works on, and no other app here uses it. */
export const ACCENT = 'teal';

/** The sheet for one scheme: the three named colours libadwaita's own rules read. */
export function accentCss(background: string, standalone: string): string {
  return [
    `@define-color accent_bg_color ${background};`,
    `@define-color accent_color ${standalone};`,
    '@define-color accent_fg_color white;',
  ].join('\n');
}
