/**
 * A QR code decoder: find a code in a picture (a camera frame, a screenshot) and read its text.
 *
 * Pure: no `gi://`, no file access, no dependency, so the same code reads a camera frame in the window,
 * a screenshot from the file chooser, and a fixture in a test under GJS and Node (ADR 0033). The window
 * prefers GStreamer's `zbar` element for a live camera when it is installed; this is the decoder that
 * is always there.
 *
 * Steps after ISO/IEC 18004: grey values, a local threshold per 8×8 block, the three finder patterns
 * (1:1:3:1:1 across and down), the alignment pattern if the version has one, a perspective transform
 * from module to pixel, then format and version information (nearest valid word), unmasking, the
 * codewords de-interleaved, Reed–Solomon correction over GF(256) with 0x11D, and the segments
 * (numeric, alphanumeric, byte; ECI read and skipped, text read as UTF-8). Versions 1–40, levels
 * L, M, Q, H; a mirrored code is read too. Kanji segments are not read.
 */

import { inMask, qrDataOrder, qrFunctionModules, rawCodewords } from './qr.ts';

/** Pixels of a picture. `channels` 1 is grey, 3 RGB, 4 RGBA (alpha ignored). `stride` defaults to tight. */
export interface QrImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly channels?: 1 | 3 | 4;
  readonly stride?: number;
}

type Level = 'L' | 'M' | 'Q' | 'H';

// Index = version (1…40). Error-correction codewords per block, and the number of blocks.
const ECC_PER_BLOCK: Record<Level, readonly number[]> = {
  L: [
    -1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28,
    30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  M: [
    -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28,
    28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  ],
  Q: [
    -1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30,
    28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  H: [
    -1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30,
    30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
};
const BLOCKS: Record<Level, readonly number[]> = {
  L: [
    -1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16,
    17, 18, 19, 19, 20, 21, 22, 24, 25,
  ],
  M: [
    -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28,
    29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ],
  Q: [
    -1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35,
    38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68,
  ],
  H: [
    -1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42,
    45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81,
  ],
};
const LEVEL_BITS: Record<Level, number> = { L: 1, M: 0, Q: 3, H: 2 };
const LEVELS: readonly Level[] = ['L', 'M', 'Q', 'H'];

class DecodeError extends Error {}

// ---------------------------------------------------------------- GF(256) and Reed–Solomon

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);
const div = (a: number, b: number) => (a === 0 ? 0 : EXP[(LOG[a]! + 255 - LOG[b]!) % 255]!);
/** Evaluate a polynomial stored lowest degree first. */
const evalLow = (poly: readonly number[], x: number) => {
  let y = 0;
  for (let i = poly.length - 1; i >= 0; i--) y = mul(y, x) ^ poly[i]!;
  return y;
};

function syndromes(block: readonly number[], ecc: number): number[] {
  // The block is highest degree first; the generator's roots are α^0 … α^(ecc−1).
  const out: number[] = [];
  for (let j = 0; j < ecc; j++) {
    let y = 0;
    const x = EXP[j]!;
    for (const c of block) y = mul(y, x) ^ c;
    out.push(y);
  }
  return out;
}

/** Correct `block` (data then ecc codewords) in place. Throws when there are more errors than it can fix. */
function correctBlock(block: number[], ecc: number): void {
  const s = syndromes(block, ecc);
  if (s.every((v) => v === 0)) return;
  // Berlekamp–Massey: the error locator Λ, lowest degree first.
  let c = [1];
  let b = [1];
  let l = 0;
  let m = 1;
  let bScale = 1;
  for (let n = 0; n < ecc; n++) {
    let d = s[n]!;
    for (let i = 1; i <= l; i++) d ^= mul(c[i] ?? 0, s[n - i]!);
    if (d === 0) {
      m++;
      continue;
    }
    const coef = div(d, bScale);
    const next = c.slice();
    while (next.length < b.length + m) next.push(0);
    b.forEach((v, i) => (next[i + m]! ^= mul(coef, v)));
    if (2 * l <= n) {
      b = c;
      l = n + 1 - l;
      bScale = d;
      m = 1;
    } else m++;
    c = next;
  }
  const n = block.length;
  const positions: number[] = [];
  for (let pos = 0; pos < n; pos++) {
    const xInv = EXP[(255 - ((n - 1 - pos) % 255)) % 255]!;
    if (evalLow(c, xInv) === 0) positions.push(pos);
  }
  if (positions.length !== l || l * 2 > ecc) throw new DecodeError('too many errors');
  // Ω = S·Λ mod x^ecc; Forney with first root α^0: e = X·Ω(X⁻¹)/Λ'(X⁻¹).
  const omega = new Array<number>(ecc).fill(0);
  for (let i = 0; i < ecc; i++)
    for (let j = 0; j < c.length && i + j < ecc; j++) omega[i + j]! ^= mul(s[i]!, c[j]!);
  const derivative = c.map((v, i) => (i % 2 === 1 ? v : 0)).slice(1);
  for (const pos of positions) {
    const x = EXP[(n - 1 - pos) % 255]!;
    const xInv = div(1, x);
    const denominator = evalLow(derivative, xInv);
    if (denominator === 0) throw new DecodeError('bad error locator');
    block[pos]! ^= mul(x, div(evalLow(omega, xInv), denominator));
  }
  if (syndromes(block, ecc).some((v) => v !== 0)) throw new DecodeError('correction failed');
}

// ---------------------------------------------------------------- matrix → text

const popcount = (v: number) => {
  let n = 0;
  for (; v; v &= v - 1) n++;
  return n;
};

function formatWord(level: Level, mask: number): number {
  const data = (LEVEL_BITS[level] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionWord(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

type Modules = readonly (readonly boolean[])[];

function readFormat(m: Modules): { level: Level; mask: number } {
  const size = m.length;
  const at = (x: number, y: number) => (m[y]![x] ? 1 : 0);
  let a = 0;
  let b = 0;
  for (let i = 0; i <= 5; i++) a |= at(8, i) << i;
  a |= at(8, 7) << 6;
  a |= at(8, 8) << 7;
  a |= at(7, 8) << 8;
  for (let i = 9; i < 15; i++) a |= at(14 - i, 8) << i;
  for (let i = 0; i < 8; i++) b |= at(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) b |= at(8, size - 15 + i) << i;
  let best: { level: Level; mask: number } | null = null;
  let bestDistance = 4;
  for (const level of LEVELS)
    for (let mask = 0; mask < 8; mask++) {
      const word = formatWord(level, mask);
      const distance = Math.min(popcount(a ^ word), popcount(b ^ word));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { level, mask };
      }
    }
  if (!best) throw new DecodeError('no format information');
  return best;
}

function readVersion(m: Modules): number {
  const size = m.length;
  const fromSize = (size - 17) / 4;
  if (fromSize < 7) return fromSize;
  let a = 0;
  let b = 0;
  for (let i = 0; i < 18; i++) {
    const p = size - 11 + (i % 3);
    const q = Math.floor(i / 3);
    if (m[q]![p]) a |= 1 << i;
    if (m[p]![q]) b |= 1 << i;
  }
  let best = -1;
  let bestDistance = 4;
  for (let v = 7; v <= 40; v++) {
    const word = versionWord(v);
    const distance = Math.min(popcount(a ^ word), popcount(b ^ word));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = v;
    }
  }
  if (best === -1) return fromSize;
  return best;
}

const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function decodeSegments(data: readonly number[], version: number): string {
  let pos = 0;
  const total = data.length * 8;
  const read = (n: number) => {
    if (pos + n > total) throw new DecodeError('data ends early');
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v = (v << 1) | ((data[pos >>> 3]! >>> (7 - (pos & 7))) & 1);
    return v;
  };
  const group = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  const bytes: number[] = [];
  while (pos + 4 <= total) {
    const mode = read(4);
    if (mode === 0) break;
    if (mode === 0b0001) {
      let count = read([10, 12, 14][group]!);
      for (; count >= 3; count -= 3)
        bytes.push(...[...String(read(10)).padStart(3, '0')].map((ch) => ch.charCodeAt(0)));
      if (count === 2) bytes.push(...[...String(read(7)).padStart(2, '0')].map((ch) => ch.charCodeAt(0)));
      if (count === 1) bytes.push(String(read(4)).charCodeAt(0));
    } else if (mode === 0b0010) {
      let count = read([9, 11, 13][group]!);
      for (; count >= 2; count -= 2) {
        const v = read(11);
        bytes.push(ALNUM.charCodeAt(Math.floor(v / 45)), ALNUM.charCodeAt(v % 45));
      }
      if (count === 1) bytes.push(ALNUM.charCodeAt(read(6)));
    } else if (mode === 0b0100) {
      const count = read([8, 16, 16][group]!);
      for (let i = 0; i < count; i++) bytes.push(read(8));
    } else if (mode === 0b0111) {
      const first = read(8);
      if ((first & 0x80) === 0x80) read((first & 0xc0) === 0x80 ? 8 : 16);
    } else if (mode === 0b0011) read(16);
    else if (mode === 0b0101) continue;
    else if (mode === 0b1001) read(8);
    else throw new DecodeError(`unsupported segment mode ${mode}`);
  }
  const raw = new Uint8Array(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return String.fromCharCode(...raw); // ISO 8859-1, the standard's default
  }
}

/** Read the text of a sampled code. `modules[y][x]`, `true` is dark. Throws when it cannot. */
export function decodeQrMatrix(modules: Modules): string {
  const size = modules.length;
  if (size < 21 || size > 177 || (size - 17) % 4 !== 0) throw new DecodeError('not a QR size');
  const version = readVersion(modules);
  if (version * 4 + 17 !== size) throw new DecodeError(`version ${version} does not match size ${size}`);
  const { level, mask } = readFormat(modules);
  const order = qrDataOrder(qrFunctionModules(version));
  const raw = rawCodewords(version);
  const codewords = new Array<number>(raw).fill(0);
  for (let i = 0; i < raw * 8; i++) {
    const [x, y] = order[i]!;
    if (modules[y]![x] !== inMask(mask, x, y)) codewords[i >>> 3]! |= 0x80 >>> (i & 7);
  }
  const blocks = BLOCKS[level][version]!;
  const ecc = ECC_PER_BLOCK[level][version]!;
  const short = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks);
  const parts: number[][] = Array.from({ length: blocks }, () => []);
  let k = 0;
  for (let i = 0; i <= shortLength; i++)
    for (let j = 0; j < blocks; j++) {
      if (i === shortLength - ecc && j < short) continue;
      if (k >= raw) break;
      parts[j]!.push(codewords[k++]!);
    }
  const data: number[] = [];
  parts.forEach((part, j) => {
    const dataLength = shortLength - ecc + (j < short ? 0 : 1);
    correctBlock(part, ecc);
    data.push(...part.slice(0, dataLength));
  });
  return decodeSegments(data, version);
}

// ---------------------------------------------------------------- picture → modules

interface Bits {
  readonly width: number;
  readonly height: number;
  readonly dark: Uint8Array;
}

function luminance(image: QrImage): Uint8Array {
  const { width, height, data } = image;
  const channels = image.channels ?? 4;
  const stride = image.stride ?? width * channels;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      const p = row + x * channels;
      out[y * width + x] =
        channels === 1 ? data[p]! : (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
    }
  }
  return out;
}

/** Dark where a pixel is darker than its neighbourhood: the mean of 5×5 blocks of 8×8 pixels. */
function binarize(grey: Uint8Array, width: number, height: number, invert: boolean): Bits {
  const size = 8;
  const bw = Math.ceil(width / size);
  const bh = Math.ceil(height / size);
  const means = new Float64Array(bw * bh);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      let sum = 0;
      let count = 0;
      let min = 255;
      let max = 0;
      for (let y = by * size; y < Math.min(height, by * size + size); y++)
        for (let x = bx * size; x < Math.min(width, bx * size + size); x++) {
          const v = grey[y * width + x]!;
          sum += v;
          count++;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      let mean = sum / count;
      if (max - min <= 24) {
        // A flat block: call it light unless its neighbours say the area is dark.
        mean = min / 2;
        if (by > 0 && bx > 0) {
          const around =
            (means[(by - 1) * bw + bx]! + 2 * means[by * bw + bx - 1]! + means[(by - 1) * bw + bx - 1]!) / 4;
          if (min < around) mean = around;
        }
      }
      means[by * bw + bx] = mean;
    }
  const dark = new Uint8Array(width * height);
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      let sum = 0;
      let count = 0;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const y = Math.min(bh - 1, Math.max(0, by + dy));
          const x = Math.min(bw - 1, Math.max(0, bx + dx));
          sum += means[y * bw + x]!;
          count++;
        }
      const threshold = sum / count;
      for (let y = by * size; y < Math.min(height, by * size + size); y++)
        for (let x = bx * size; x < Math.min(width, bx * size + size); x++) {
          const isDark = grey[y * width + x]! <= threshold;
          dark[y * width + x] = isDark !== invert ? 1 : 0;
        }
    }
  return { width, height, dark };
}

interface Point {
  x: number;
  y: number;
}
interface Finder extends Point {
  module: number;
  count: number;
}

function ratioOk(s: readonly number[], center = 3): boolean {
  const total = s.reduce((a, b) => a + b, 0);
  if (total < 7) return false;
  const module = total / 7;
  const variance = module / 1.5;
  return (
    Math.abs(module - s[0]!) < variance &&
    Math.abs(module - s[1]!) < variance &&
    Math.abs(center * module - s[2]!) < center * variance &&
    Math.abs(module - s[3]!) < variance &&
    Math.abs(module - s[4]!) < variance
  );
}

/** Runs of 1:1:3:1:1 through (cx, cy) along (dx, dy); the centre's offset along the line and the total. */
function crossCheck(
  bits: Bits,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  max: number,
): { offset: number; total: number } | null {
  const { width, height, dark } = bits;
  const inside = (t: number) => {
    const x = Math.round(cx + dx * t);
    const y = Math.round(cy + dy * t);
    return x >= 0 && y >= 0 && x < width && y < height;
  };
  const isDark = (t: number) => dark[Math.round(cy + dy * t) * width + Math.round(cx + dx * t)] === 1;
  const s = [0, 0, 0, 0, 0];
  let t = 0;
  if (!isDark(0)) return null;
  while (inside(t) && isDark(t)) {
    s[2]!++;
    t--;
  }
  while (inside(t) && !isDark(t) && s[1]! <= max) {
    s[1]!++;
    t--;
  }
  if (!inside(t) || s[1]! > max) return null;
  while (inside(t) && isDark(t) && s[0]! <= max) {
    s[0]!++;
    t--;
  }
  if (s[0]! > max) return null;
  t = 1;
  while (inside(t) && isDark(t)) {
    s[2]!++;
    t++;
  }
  while (inside(t) && !isDark(t) && s[3]! <= max) {
    s[3]!++;
    t++;
  }
  if (!inside(t) || s[3]! > max) return null;
  while (inside(t) && isDark(t) && s[4]! <= max) {
    s[4]!++;
    t++;
  }
  if (s[4]! > max || !ratioOk(s)) return null;
  return { offset: t - s[4]! - s[3]! - s[2]! / 2, total: s.reduce((a, b) => a + b, 0) };
}

function findFinders(bits: Bits): Finder[] {
  const { width, height, dark } = bits;
  const found: Finder[] = [];
  const consider = (s: readonly number[], y: number, end: number) => {
    const total = s.reduce((a, b) => a + b, 0);
    const cx = end - s[4]! - s[3]! - s[2]! / 2;
    const vertical = crossCheck(bits, Math.floor(cx), y, 0, 1, s[2]!);
    if (!vertical || 5 * Math.abs(vertical.total - total) >= 2 * total) return;
    const cy = y + vertical.offset;
    const horizontal = crossCheck(bits, Math.floor(cx), Math.floor(cy), 1, 0, s[2]!);
    if (!horizontal) return;
    const x = Math.floor(cx) + horizontal.offset;
    const module = (horizontal.total + vertical.total) / 14;
    const near = found.find(
      (f) =>
        Math.abs(f.x - x) <= module * 2 &&
        Math.abs(f.y - cy) <= module * 2 &&
        Math.abs(f.module - module) <= Math.max(1, module * 0.5),
    );
    if (near) {
      const n = near.count;
      near.x = (near.x * n + x) / (n + 1);
      near.y = (near.y * n + cy) / (n + 1);
      near.module = (near.module * n + module) / (n + 1);
      near.count = n + 1;
    } else found.push({ x, y: cy, module, count: 1 });
  };
  for (let y = 0; y < height; y++) {
    const s = [0, 0, 0, 0, 0];
    let state = 0;
    for (let x = 0; x < width; x++) {
      const isDark = dark[y * width + x] === 1;
      if (isDark) {
        if (state % 2 === 1) state++;
        s[state]!++;
      } else if (state % 2 === 0) {
        if (state === 4) {
          if (ratioOk(s)) consider(s, y, x);
          s[0] = s[2]!;
          s[1] = s[3]!;
          s[2] = s[4]!;
          s[3] = 1;
          s[4] = 0;
          state = 3;
        } else s[++state]!++;
      } else s[state]!++;
    }
    if (state === 4 && ratioOk(s)) consider(s, y, width);
  }
  return found;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Triples of finders that could be one code, best first: top-left, top-right, bottom-left. */
function triples(finders: Finder[]): [Finder, Finder, Finder][] {
  const pool = (finders.some((f) => f.count >= 2) ? finders.filter((f) => f.count >= 2) : finders)
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
  const scored: { score: number; triple: [Finder, Finder, Finder] }[] = [];
  for (let i = 0; i < pool.length; i++)
    for (let j = i + 1; j < pool.length; j++)
      for (let k = j + 1; k < pool.length; k++) {
        const three = [pool[i]!, pool[j]!, pool[k]!];
        const modules = three.map((f) => f.module);
        if (Math.max(...modules) > Math.min(...modules) * 1.6) continue;
        // The corner is opposite the longest side.
        const sides = [
          distance(three[1]!, three[2]!),
          distance(three[0]!, three[2]!),
          distance(three[0]!, three[1]!),
        ];
        const corner = sides.indexOf(Math.max(...sides));
        const tl = three[corner]!;
        let [a, b] = three.filter((_, n) => n !== corner) as [Finder, Finder];
        const legA = distance(tl, a);
        const legB = distance(tl, b);
        const module = (tl.module + a.module + b.module) / 3;
        if (Math.min(legA, legB) < module * 14) continue;
        const score =
          Math.abs(legA - legB) / Math.max(legA, legB) +
          Math.abs(sides[corner]! - Math.hypot(legA, legB)) / sides[corner]!;
        if (score > 0.5) continue;
        if ((a.x - tl.x) * (b.y - tl.y) - (a.y - tl.y) * (b.x - tl.x) < 0) [a, b] = [b, a];
        scored.push({ score, triple: [tl, a, b] });
      }
  return scored.sort((p, q) => p.score - q.score).map((p) => p.triple);
}

/** The centre of the alignment pattern nearest `estimate`, or `null`. */
function findAlignment(bits: Bits, estimate: Point, module: number): Point | null {
  const { width, height, dark } = bits;
  const radius = Math.ceil(module * 6);
  const ok = (run: number) => Math.abs(run - module) < module * 0.7;
  let best: Point | null = null;
  let bestDistance = Infinity;
  const x0 = Math.max(0, Math.floor(estimate.x - radius));
  const x1 = Math.min(width - 1, Math.ceil(estimate.x + radius));
  for (
    let y = Math.max(0, Math.floor(estimate.y - radius));
    y <= Math.min(height - 1, estimate.y + radius);
    y++
  ) {
    // runs: light, dark, light around a dark centre
    const runs: { dark: boolean; start: number; length: number }[] = [];
    for (let x = x0; x <= x1; x++) {
      const d = dark[y * width + x] === 1;
      const last = runs[runs.length - 1];
      if (last && last.dark === d) last.length++;
      else runs.push({ dark: d, start: x, length: 1 });
    }
    for (let i = 1; i + 1 < runs.length; i++) {
      const r = runs[i]!;
      if (!r.dark || !ok(r.length) || !ok(runs[i - 1]!.length) || !ok(runs[i + 1]!.length)) continue;
      const cx = r.start + r.length / 2;
      // Down the column: light above and below the centre, each about one module.
      const col = Math.floor(cx);
      let up = 0;
      while (y - up - 1 >= 0 && dark[(y - up - 1) * width + col] === 1) up++;
      let down = 0;
      while (y + down + 1 < height && dark[(y + down + 1) * width + col] === 1) down++;
      if (!ok(up + down + 1)) continue;
      const cy = y - up + (up + down + 1) / 2;
      const lightAbove = dark[Math.floor(cy - module) * width + col] === 0;
      const lightBelow = dark[Math.floor(cy + module) * width + col] === 0;
      if (!lightAbove || !lightBelow) continue;
      const d = Math.hypot(cx - estimate.x, cy - estimate.y);
      if (d < bestDistance) {
        bestDistance = d;
        best = { x: cx, y: cy };
      }
    }
  }
  return best;
}

/** The homography taking four module points to four pixel points. */
function homography(from: readonly Point[], to: readonly Point[]): (u: number, v: number) => Point {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = from[i]!;
    const { x, y } = to[i]!;
    a.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    a.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++)
      if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const p = a[col]![col]!;
    if (Math.abs(p) < 1e-12) throw new DecodeError('degenerate corners');
    for (let k = col; k < 9; k++) a[col]![k]! /= p;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const f = a[row]![col]!;
      for (let k = col; k < 9; k++) a[row]![k]! -= f * a[col]![k]!;
    }
  }
  const h = a.map((row) => row[8]!);
  return (u, v) => {
    const w = h[6]! * u + h[7]! * v + 1;
    return { x: (h[0]! * u + h[1]! * v + h[2]!) / w, y: (h[3]! * u + h[4]! * v + h[5]!) / w };
  };
}

function sample(bits: Bits, size: number, map: (u: number, v: number) => Point): boolean[][] {
  const { width, height, dark } = bits;
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const p = map(x + 0.5, y + 0.5);
      const px = Math.floor(p.x);
      const py = Math.floor(p.y);
      return px >= 0 && py >= 0 && px < width && py < height && dark[py * width + px] === 1;
    }),
  );
}

const transpose = (m: Modules) => m.map((row, y) => row.map((_, x) => m[x]![y]!));

function readTriple(bits: Bits, [tl, tr, bl]: [Finder, Finder, Finder]): string | null {
  const module = (tl.module + tr.module + bl.module) / 3;
  const estimate = Math.round((distance(tl, tr) + distance(tl, bl)) / 2 / module) + 7;
  const near = 17 + 4 * Math.round((estimate - 17) / 4);
  const sizes = [near, near + 4, near - 4, near + 8].filter((s) => s >= 21 && s <= 177);
  sizes.sort((a, b) => Math.abs(a - estimate) - Math.abs(b - estimate));
  for (const size of sizes) {
    const corner = { x: tr.x - tl.x + bl.x, y: tr.y - tl.y + bl.y };
    let fourth: Point = corner;
    let fourthModule = { x: size - 3.5, y: size - 3.5 };
    if (size > 21) {
      const k = 1 - 3 / (size - 7);
      const guess = { x: tl.x + k * (corner.x - tl.x), y: tl.y + k * (corner.y - tl.y) };
      fourth = findAlignment(bits, guess, module) ?? guess;
      fourthModule = { x: size - 6.5, y: size - 6.5 };
    }
    let map: (u: number, v: number) => Point;
    try {
      map = homography(
        [{ x: 3.5, y: 3.5 }, { x: size - 3.5, y: 3.5 }, { x: 3.5, y: size - 3.5 }, fourthModule],
        [tl, tr, bl, fourth],
      );
    } catch {
      continue;
    }
    const modules = sample(bits, size, map);
    for (const m of [modules, transpose(modules)]) {
      try {
        return decodeQrMatrix(m);
      } catch {
        // try the next reading
      }
    }
  }
  return null;
}

/**
 * The text of the first QR code found in `image`, or `null` when there is none it can read. Tries dark
 * on light, then light on dark.
 */
export function decodeQr(image: QrImage): string | null {
  if (image.width < 21 || image.height < 21) return null;
  const grey = luminance(image);
  for (const invert of [false, true]) {
    const bits = binarize(grey, image.width, image.height, invert);
    for (const triple of triples(findFinders(bits)).slice(0, 8)) {
      const text = readTriple(bits, triple);
      if (text !== null) return text;
    }
  }
  return null;
}
