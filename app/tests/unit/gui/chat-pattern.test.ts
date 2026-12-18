import { describe, expect, it } from '@gjsify/unit';

import { PATTERN_TILE, ROBOT_SLOTS, patternTileSvg } from '../../../../packages/widget/src/chat-pattern.ts';

export default async () => {
  await describe('the robot-head chat pattern (#323)', async () => {
    await it('writes well-formed SVG in the one colour it is given', async () => {
      const svg = patternTileSvg('rgb(1,2,3)', 0.1);
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);
      expect(svg.split('<g').length).toBe(svg.split('</g>').length);
      expect(svg.split('<').length).toBe(svg.split('>').length);
      expect(svg.match(/rgb\(/g)?.length).toBe(1);
    });

    await it('keeps every head clear of the tile edge, so it repeats without a seam', async () => {
      for (const [x, y] of ROBOT_SLOTS) {
        expect(x >= 20 && x <= PATTERN_TILE - 20).toBe(true);
        expect(y >= 20 && y <= PATTERN_TILE - 20).toBe(true);
      }
    });
  });
};
