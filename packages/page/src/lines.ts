/** Lines out of a stream nobody vouches for: bounded in length, and bounded in how many come. Pure. */

/** Cuts chunks into lines. A line over `maxChars` is dropped whole and never kept in memory. */
export class LineReader {
  #rest = '';
  #skipping = false;
  readonly #maxChars: number;

  constructor(maxChars: number) {
    this.#maxChars = maxChars;
  }

  feed(chunk: string): string[] {
    const lines: string[] = [];
    let from = 0;
    for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
      this.#keep(chunk.slice(from, end));
      if (!this.#skipping) lines.push(this.#rest);
      this.#rest = '';
      this.#skipping = false;
      from = end + 1;
    }
    this.#keep(chunk.slice(from));
    return lines;
  }

  #keep(part: string): void {
    if (this.#skipping) return;
    if (this.#rest.length + part.length > this.#maxChars) {
      this.#rest = '';
      this.#skipping = true;
    } else this.#rest += part;
  }
}

/**
 * So much at once, and so much per second after that. `take` says whether `amount` still fits; the clock is the
 * caller's.
 */
export class Allowance {
  #left: number;
  #at: number | null = null;
  readonly #most: number;
  readonly #perSecond: number;

  constructor(most: number, perSecond: number) {
    this.#most = most;
    this.#perSecond = perSecond;
    this.#left = most;
  }

  take(amount: number, nowMs: number): boolean {
    const passed = this.#at === null ? 0 : Math.max(0, nowMs - this.#at);
    this.#at = nowMs;
    this.#left = Math.min(this.#most, this.#left + (passed / 1000) * this.#perSecond);
    if (this.#left < amount) return false;
    this.#left -= amount;
    return true;
  }
}
