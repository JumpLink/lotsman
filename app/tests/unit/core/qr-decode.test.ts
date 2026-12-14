/**
 * The QR decoder (ADR 0033): the code in the committed Devices screenshot, then round trips through the
 * encoder — sizes, levels, rotation, mirroring, damage, a code inside a larger picture — and what a
 * scanned text may do. Synthetic only.
 */

import { describe, expect, it } from '@gjsify/unit';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  classifyScannedCode,
  decodeQr,
  decodeQrMatrix,
  encodeQr,
  qrPixels,
  type QrImage,
} from '@lotsman/core';

import { readPng } from '../../support/png.ts';

/** The screenshot, found from the working directory up (the bundle's own URL is not the source's). */
function screenshot(): string {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const file = join(dir, 'docs/design/screenshots/devices-pair.png');
    if (existsSync(file)) return file;
    if (dirname(dir) === dir) throw new Error('docs/design/screenshots/devices-pair.png not found');
  }
}
const PAIRING =
  'gjsify-peer:1?app=eu.jumplink.Lotsman&id=abcdefghijklmnopqrstuvwxyz&fp=' +
  '0123456789abcdef'.repeat(4) +
  '&s=AAECAwQFBgcICQoLDA0ODw&n=Test%20phone&a=192.0.2.7%3A4242,%5B2001%3Adb8%3A%3A7%5D%3A4242';

function picture(text: string, level: 'L' | 'M', scale: number): QrImage {
  const { width, pixels } = qrPixels(encodeQr(text, level), scale, 4);
  return { width, height: width, data: pixels, channels: 1 };
}

/** Rotate a grey picture by `degrees` around its centre onto a larger white canvas, nearest pixel. */
function rotate(image: QrImage, degrees: number, mirror = false): QrImage {
  const size = Math.ceil(Math.hypot(image.width, image.height)) + 8;
  const out = new Uint8Array(size * size).fill(255);
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = x - size / 2;
      const dy = y - size / 2;
      let sx = cos * dx + sin * dy + image.width / 2;
      const sy = -sin * dx + cos * dy + image.height / 2;
      if (mirror) sx = image.width - 1 - sx;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix >= 0 && iy >= 0 && ix < image.width && iy < image.height)
        out[y * size + x] = image.data[iy * image.width + ix]!;
    }
  return { width: size, height: size, data: out, channels: 1 };
}

/** Scale by a non-integer factor, nearest pixel, as a camera frame would. */
function resample(image: QrImage, factor: number): QrImage {
  const width = Math.floor(image.width * factor);
  const out = new Uint8Array(width * width);
  for (let y = 0; y < width; y++)
    for (let x = 0; x < width; x++)
      out[y * width + x] = image.data[Math.floor(y / factor) * image.width + Math.floor(x / factor)]!;
  return { width, height: width, data: out, channels: 1 };
}

export default async () => {
  await describe('QR decoder', async () => {
    await it('reads the pairing code in the Devices screenshot', async () => {
      const png = readPng(new Uint8Array(readFileSync(screenshot())));
      const text = decodeQr(png);
      expect(text?.startsWith('gjsify-peer:1?')).toBe(true);
      expect(classifyScannedCode(text ?? '').kind).toBe('pairing');
    });

    await it('round-trips texts through the encoder at L and M', async () => {
      const texts = ['a', 'HELLO', 'lotsman', PAIRING, 'Grüße, Lotse 🚢', 'x'.repeat(400)];
      for (const text of texts)
        for (const level of ['L', 'M'] as const)
          for (const scale of [1, 3]) expect(decodeQr(picture(text, level, scale))).toBe(text);
    });

    await it('reads a code at an odd scale, rotated, or mirrored', async () => {
      const base = picture(PAIRING, 'L', 4);
      expect(decodeQr(resample(base, 1.37))).toBe(PAIRING);
      for (const degrees of [90, 180, 270, 12, -25]) expect(decodeQr(rotate(base, degrees))).toBe(PAIRING);
      expect(decodeQr(rotate(base, 0, true))).toBe(PAIRING);
    });

    await it('reads a code inside a larger, busier picture (RGBA)', async () => {
      const code = picture(PAIRING, 'L', 3);
      const width = code.width + 200;
      const height = code.width + 300;
      const data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const p = (y * width + x) * 4;
          const inside = x >= 120 && y >= 170 && x < 120 + code.width && y < 170 + code.width;
          const v = inside
            ? code.data[(y - 170) * code.width + (x - 120)]!
            : (x * 7 + y * 3) % 64 < 32
              ? 60
              : 200;
          data.set([v, v, v, 255], p);
        }
      expect(decodeQr({ width, height, data, channels: 4 })).toBe(PAIRING);
    });

    await it('corrects damaged modules and gives up on too many', async () => {
      const matrix = encodeQr(PAIRING, 'M');
      const damaged = matrix.modules.map((row) => [...row]);
      for (let i = 0; i < 12; i++) {
        const x = 9 + ((i * 7) % (matrix.size - 18));
        const y = 9 + ((i * 11) % (matrix.size - 18));
        damaged[y]![x] = !damaged[y]![x];
      }
      expect(decodeQrMatrix(damaged)).toBe(PAIRING);
      const ruined = matrix.modules.map((row, y) =>
        row.map((m, x) => (x > 9 && y > 9 ? (x * y) % 3 === 0 : m)),
      );
      expect(() => decodeQrMatrix(ruined)).toThrow();
    });

    await it('finds nothing in a blank or noisy picture', async () => {
      const blank = {
        width: 120,
        height: 120,
        data: new Uint8Array(120 * 120).fill(255),
        channels: 1 as const,
      };
      expect(decodeQr(blank)).toBe(null);
      let seed = 7;
      const noise = new Uint8Array(200 * 200).map(
        () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) & 255,
      );
      expect(decodeQr({ width: 200, height: 200, data: noise, channels: 1 })).toBe(null);
    });
  });

  await describe('scanned code', async () => {
    await it('offers a pairing code, with the name it carries', async () => {
      const scanned = classifyScannedCode(`  ${PAIRING}\n`);
      expect(scanned.kind).toBe('pairing');
      if (scanned.kind === 'pairing') {
        expect(scanned.uri).toBe(PAIRING);
        expect(scanned.name).toBe('Test phone');
      }
    });

    await it('rejects anything else, and shows a short line of it', async () => {
      const url = classifyScannedCode('https://example.org/\u0007' + 'y'.repeat(200));
      expect(url.kind).toBe('rejected');
      if (url.kind === 'rejected') {
        expect(url.preview.length).toBe(80);
        expect(url.preview.includes('\u0007')).toBe(false);
        expect(url.reason).toBe('not a pairing code');
      }
      const broken = classifyScannedCode('gjsify-peer:1?app=x&id=short');
      expect(broken.kind).toBe('rejected');
      if (broken.kind === 'rejected') expect(broken.reason.startsWith('a damaged pairing code')).toBe(true);
    });
  });
};
