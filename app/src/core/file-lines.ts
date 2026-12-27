/**
 * The lines of a file of any size, without holding the file and without holding up the process.
 *
 * The process that moves a session's file also hosts every other session and draws the window. So the work is
 * done in slices of a few milliseconds, with a real pause between them: a timer, because a promise alone comes
 * back before the main loop has drawn anything.
 */

import { createReadStream } from 'node:fs';

/** How long one slice may take. A frame at 60 Hz is 16 ms. */
const SLICE_MS = 8;
/** Not larger: with chunks of 1 MB a file of 800 MB took 730 MB of memory on GJS instead of 420, and no less time. */
const CHUNK = 128 * 1024;
const LF = 0x0a;

/** Counts the time since the main loop had its turn. */
export class Slices {
  #since = performance.now();
  readonly #signal: AbortSignal | undefined;

  constructor(signal?: AbortSignal) {
    this.#signal = signal;
  }

  get due(): boolean {
    return performance.now() - this.#since > SLICE_MS;
  }

  /** Give the main loop its turn. Rejects when the work was called off meanwhile. */
  async pause(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 1));
    this.#signal?.throwIfAborted();
    this.#since = performance.now();
  }
}

/**
 * Hand every line of `file` from byte `start` on to `visit`, with its place in the file, until that returns
 * `false`. A line is handed over whole, as bytes: a character that lies across two chunks is never cut. Blank
 * lines are left out.
 */
export async function eachLine(
  file: string,
  slices: Slices,
  visit: (line: Uint8Array, at: number) => boolean | Promise<boolean>,
  start = 0,
): Promise<void> {
  let parts: Uint8Array[] = [];
  let at = start;
  const take = async (last: Uint8Array): Promise<boolean> => {
    const line = parts.length === 0 ? last : Buffer.concat([...parts, last]);
    parts = [];
    const place = at;
    at += line.length + 1;
    const goesOn = line.length === 0 || (await visit(line, place));
    if (slices.due) await slices.pause();
    return goesOn;
  };
  const stream = createReadStream(file, { start, highWaterMark: CHUNK });
  try {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      let from = 0;
      for (let end = chunk.indexOf(LF); end >= 0; end = chunk.indexOf(LF, from)) {
        if (!(await take(chunk.subarray(from, end)))) return;
        from = end + 1;
      }
      if (from < chunk.length) parts.push(chunk.subarray(from));
    }
    if (parts.length > 0) await take(new Uint8Array(0));
  } finally {
    stream.destroy();
  }
}
