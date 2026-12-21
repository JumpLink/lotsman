/**
 * Standard base64 for bytes, both ways, with lookup tables: an image of a few MiB crosses the local link
 * as text (`devices.send-file`), and a scan per character would cost seconds on the phone. Not `btoa`:
 * core runs where that may be absent.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGITS = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) DIGITS[ALPHABET.charCodeAt(i)] = i;

/** The base64 text of `bytes`, padded. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  // In slices, so no single string concatenation grows quadratically on a large file.
  for (let start = 0; start < bytes.length; start += 3 * 16_384) {
    const end = Math.min(start + 3 * 16_384, bytes.length);
    let out = '';
    for (let i = start; i < end; i += 3) {
      const a = bytes[i] ?? 0;
      const b = bytes[i + 1] ?? 0;
      const c = bytes[i + 2] ?? 0;
      const n = (a << 16) | (b << 8) | c;
      out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
      out += i + 1 < end ? ALPHABET[(n >> 6) & 63]! : '=';
      out += i + 2 < end ? ALPHABET[n & 63]! : '=';
    }
    parts.push(out);
  }
  return parts.join('');
}

/**
 * The bytes of base64 `text`; padding is optional. Throws on any other character, on more than two
 * `=` and on a length no encoding gives (one digit left over): a cut-off payload is an error, not less.
 */
export function base64ToBytes(text: string): Uint8Array {
  let length = text.length;
  while (length > 0 && text.charCodeAt(length - 1) === 61 /* = */) length--;
  if (text.length - length > 2 || length % 4 === 1) throw new Error('invalid base64');
  const out = new Uint8Array(Math.floor((length * 3) / 4));
  let at = 0;
  let value = 0;
  let bits = 0;
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i);
    const digit = code < 128 ? (DIGITS[code] ?? -1) : -1;
    if (digit < 0) throw new Error('invalid base64');
    value = ((value << 6) | digit) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
}
