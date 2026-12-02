/**
 * The power-key hold as a gesture over push to talk — what VibeOS's `hold` and `hold-cancel` mean.
 *
 * The shell activates two GApplication actions: `hold(held, locked)` when the key goes down (`true`) and
 * up (`false`), and `hold-cancel` when it gives the hold up before the key is released. This is the
 * ordering rule between them, as pure data, so the surface binds three calls and decides nothing.
 *
 * - **down** starts a recording (F9 down); a second down while held is a duplicate and ignored.
 * - **up** after a down stops and transcribes (F9 up); an up with no down is ignored.
 * - **cancel** during a hold drops the recording (Esc). A cancel after the up is ignored: the key is
 *   already released and the turn is committed to its transcription. Nothing is ever sent from here:
 *   the text lands where push to talk puts it (ADR 0010 stage 2, ADR 0012 context).
 * - **`locked` is a fact about the phone, never a grant.** It is the state at the hold's start and stays
 *   so to its end; it widens nothing. Outward actions still go through the confirmation rule (ADR 0011).
 * - **The target may arrive late.** A hold that starts a freshly launched app lands before its window
 *   exists; `attach` replays a hold that is still down, and a hold released before then is dropped.
 */

export interface HoldTarget {
  /** Key down: start recording. */
  press(): void;
  /** Key up: stop and transcribe. */
  release(): void;
  /** Hold given up: drop the recording. */
  cancel(): void;
}

export class HoldGesture {
  #target: HoldTarget | null = null;
  #held = false;
  #locked = false;

  /** The key is down now. */
  get held(): boolean {
    return this.#held;
  }

  /** The phone was locked when the current hold began; `false` when no hold is running. */
  get locked(): boolean {
    return this.#held && this.#locked;
  }

  /** Bind the surface. A hold that is still down starts now. */
  attach(target: HoldTarget): void {
    this.#target = target;
    if (this.#held) target.press();
  }

  /** `hold(held, locked)`. */
  hold(held: boolean, locked: boolean): void {
    if (held) {
      if (this.#held) return;
      this.#held = true;
      this.#locked = locked;
      this.#target?.press();
      return;
    }
    if (!this.#held) return;
    this.#held = false;
    this.#target?.release();
  }

  /** `hold-cancel`. */
  cancel(): void {
    if (!this.#held) return;
    this.#held = false;
    this.#target?.cancel();
  }
}

export function holdGesture(): HoldGesture {
  return new HoldGesture();
}
