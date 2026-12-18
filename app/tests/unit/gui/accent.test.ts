import { describe, expect, it } from '@gjsify/unit';

import { ACCENT, accentCss } from '../../../src/frontends/gui/accent.ts';

export default async () => {
  await describe("the app's own accent colour (#323)", async () => {
    await it('is one of the Adwaita accents, so both schemes have a fitting tone', async () => {
      expect(ACCENT).toBe('teal');
    });

    await it('sets the three named colours the theme reads, and nothing else', async () => {
      const css = accentCss('rgb(1,2,3)', 'rgb(4,5,6)');
      expect(css).toContain('@define-color accent_bg_color rgb(1,2,3);');
      expect(css).toContain('@define-color accent_color rgb(4,5,6);');
      expect(css).toContain('@define-color accent_fg_color white;');
      expect(css.trim().split('\n').length).toBe(3);
    });
  });
};
