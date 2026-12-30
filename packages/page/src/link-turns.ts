/**
 * How often a page may bring up our question about a link. Pure.
 *
 * A page can ask without a press, as often as it likes. One question at a time, and after three noes in a row none for
 * a minute: a question that comes back at once is answered with yes only to be rid of it.
 */

export const LINK_NOES = 3;
export const LINK_REST_MS = 60_000;

export class LinkTurns {
  #isAsking = false;
  #noes = 0;
  #restsUntil = -Infinity;

  /** Whether to ask now. After `true`, `answered` has to follow. */
  ask(now: number): boolean {
    if (this.#isAsking || now < this.#restsUntil) return false;
    this.#isAsking = true;
    return true;
  }

  answered(isYes: boolean, now: number): void {
    this.#isAsking = false;
    this.#noes = isYes ? 0 : this.#noes + 1;
    if (this.#noes < LINK_NOES) return;
    this.#noes = 0;
    this.#restsUntil = now + LINK_REST_MS;
  }
}
