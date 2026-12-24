/**
 * The QR encoder: one code checked module by module against `qrencode` (version 3, level L), then the
 * shapes every code has — finder patterns, timing, the version that fits, the limit.
 */

import { describe, expect, it } from '@gjsify/unit';

import { encodeQr, qrLines, qrPixels } from '@lotsman/core';

// `qrencode -l L -m 0 -t ASCII -8 'lotsman://pair?id=a1b2c3&s=xyz789&a=10.0.0.5:4242'`, 1 = dark.
const EXPECTED = `
11111110001000011011001111111
10000010111000010000001000001
10111010100000100101001011101
10111010010000001001101011101
10111010111011010000101011101
10000010101001111101101000001
11111110101010101010101111111
00000000101000011111000000000
11010011000101001010001110110
10001100110000001100111001001
01101011100010000101001110010
01000100011011101001100000110
11010010001001101100011000011
01011001000000101111000001100
10101110110110000010101111011
01101001111001010111011100001
00101110100000111111100101011
00110000111100100110001101111
10000010111011001000010101111
00110000101110011110100011011
10011110111101010001111110110
00000000110001100010100010111
11111110110011101010101011010
10000010011101101001100011100
10111010001101100100111111001
10111010100001001010001110100
10111010011101101111000110101
10000010101111000111111011010
11111110110000111100110101010
`
  .trim()
  .split('\n');

export default async () => {
  await describe('QR code', async () => {
    await it('matches qrencode module for module', async () => {
      const code = encodeQr('lotsman://pair?id=a1b2c3&s=xyz789&a=10.0.0.5:4242', 'L');
      expect(code.version).toBe(3);
      expect(code.size).toBe(29);
      const rows = code.modules.map((row) => row.map((dark) => (dark ? '1' : '0')).join(''));
      expect(rows.join('\n')).toBe(EXPECTED.join('\n'));
    });

    await it('has the three finder patterns and the timing line', async () => {
      const { modules, size } = encodeQr('x'.repeat(120), 'M');
      for (const [ox, oy] of [
        [0, 0],
        [size - 7, 0],
        [0, size - 7],
      ] as const) {
        expect(modules[oy]![ox]).toBe(true);
        expect(modules[oy + 3]![ox + 3]).toBe(true);
        expect(modules[oy + 1]![ox + 1]).toBe(false);
        expect(modules[oy + 6]![ox + 6]).toBe(true);
      }
      for (let i = 8; i < size - 8; i++) expect(modules[6]![i]).toBe(i % 2 === 0);
    });

    await it('takes the smallest version that fits, and a larger level costs room', async () => {
      expect(encodeQr('a', 'L').version).toBe(1);
      expect(encodeQr('a'.repeat(17), 'L').version).toBe(1);
      expect(encodeQr('a'.repeat(18), 'L').version).toBe(2);
      expect(encodeQr('a'.repeat(100), 'M').version > encodeQr('a'.repeat(100), 'L').version).toBe(true);
    });

    await it('refuses a text longer than version 20 holds', async () => {
      let thrown = false;
      try {
        encodeQr('a'.repeat(2000));
      } catch {
        thrown = true;
      }
      expect(thrown).toBe(true);
    });

    await it('draws the same modules as lines for a terminal, black on white', async () => {
      const matrix = encodeQr('gjsify-peer:1?app=synthetic');
      const lines = qrLines(matrix, 2);
      expect(lines.length).toBe(Math.ceil((matrix.size + 4) / 2));
      const shown = lines.map((line) => {
        expect(line.startsWith('\x1b[30;107m') && line.endsWith('\x1b[0m')).toBe(true);
        return line.slice(9, -4);
      });
      const dark = (x: number, y: number) =>
        (y % 2 === 0 ? '▀█' : '▄█').includes(shown[(y - (y % 2)) / 2]![x] ?? '');
      let wrong = 0;
      for (let y = 0; y < matrix.size; y++)
        for (let x = 0; x < matrix.size; x++) if (dark(x + 2, y + 2) !== matrix.modules[y]![x]) wrong++;
      expect(wrong).toBe(0);
      expect(shown[0]!.trim()).toBe('');
    });

    await it('draws pixels with a quiet zone', async () => {
      const code = encodeQr('hi');
      const { width, pixels } = qrPixels(code, 2, 3);
      expect(width).toBe((code.size + 6) * 2);
      expect(pixels.length).toBe(width * width);
      expect(pixels[0]).toBe(255);
      expect(pixels[3 * 2 * width + 3 * 2]).toBe(0);
    });
  });
};
