/**
 * Which message a picture belongs to while it is still being read
 * ([ADR 0028](../../../docs/adr/0028-images-in-a-prompt.md), "A read under way").
 *
 * Reading the clipboard is asynchronous: the compositor hands the bytes over when it has them, and a
 * screenshot then has to be scaled and encoded. A Send in that gap used to go out without the
 * picture, and the picture arrived in the entry of the *next* message (review of #235).
 *
 * **A picture belongs to the message that was being written when its paste started.** So:
 *
 * - `send` holds a send while a read is under way and runs it when the last one has ended, with the
 *   picture attached. The caller bounds the wait (`PASTE_HOLD_MS`) and calls `expire`: the message
 *   goes out without the picture, and the picture is dropped when it arrives.
 * - `abandon` is the draft being cleared by anything else (the agent went away, a host sent in the
 *   person's place). Reads under way then belong to no message, and `end` says so.
 *
 * Pure: no `gi://` and no timer. The surface owns the clock, as with the send queue.
 */

/** How long a send waits for a picture that is still being read, in milliseconds. */
export const PASTE_HOLD_MS = 3000;

export class PasteGate {
  /** Which draft is being written. A read remembers the one it started in. */
  #draft = 0;
  #reading = 0;
  #held: (() => void) | null = null;

  /** A read is under way for the message being written. */
  get reading(): boolean {
    return this.#reading > 0;
  }

  /** A send waits for a read to end. */
  get holding(): boolean {
    return this.#held !== null;
  }

  /** A read starts. The ticket goes back into `end`. */
  begin(): number {
    this.#reading++;
    return this.#draft;
  }

  /**
   * A read ended. With a picture, `attach` puts it into the message; it runs only when that message
   * is still the one being written. Then a held send goes out, once no other read is under way.
   * False when the picture belongs to a message that is gone: the caller drops it.
   */
  end(ticket: number, attach?: () => void): boolean {
    if (ticket !== this.#draft) return false;
    this.#reading = Math.max(0, this.#reading - 1);
    attach?.();
    // `attach` may have cleared the draft itself; then there is nothing held any more.
    if (this.#reading === 0) this.#release();
    return true;
  }

  /** How many reads are under way for this draft: each will want room for one more picture. */
  get pending(): number {
    return this.#reading;
  }

  /**
   * Send now, or when the reads under way have ended. True when the send was held; a second send
   * while one is held is the same send.
   */
  send(run: () => void): boolean {
    if (this.#reading === 0) {
      run();
      return false;
    }
    this.#held ??= run;
    return true;
  }

  /** The draft was cleared: reads under way belong to no message, and nothing waits to be sent. */
  abandon(): void {
    this.#draft++;
    this.#reading = 0;
    this.#held = null;
  }

  /**
   * The wait is over: the held send goes out without the pictures still being read, and those are
   * dropped when they arrive. True when a send was held.
   */
  expire(): boolean {
    const held = this.#held;
    this.abandon();
    held?.();
    return held !== null;
  }

  #release(): void {
    const held = this.#held;
    this.#held = null;
    held?.();
  }
}
