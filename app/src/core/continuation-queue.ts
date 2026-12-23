/**
 * Going on with many interrupted sessions without starting them all at once (ADR 0045): a few at a time,
 * each one only while there is memory for another agent, and one that fails in nobody's way.
 *
 * A place is taken for the *start* only, until the session's turn runs or its start failed. Waiting for whole
 * turns would leave the last of ten sessions standing for hours. Shared by the window and
 * `lotsman listen`; pure, no `gi://`.
 */

/** How many agents come up at the same time. */
export const PARALLEL_STARTS = 2;
/** How often a start that waits for memory looks again. */
export const MEMORY_RETRY_MS = 5000;

export type QueueState = 'queued' | 'starting';

export interface ContinuationQueueOptions {
  /** Go on with one session: resolves once its turn runs, rejects when it cannot. */
  readonly start: (id: string) => Promise<void>;
  /** Whether there is memory for one more agent now. */
  readonly room: () => boolean;
  /** Something moved: a start began, ended or failed, or the queue was emptied. */
  readonly onChange?: () => void;
  readonly onFailed?: (id: string, error: unknown) => void;
  readonly parallel?: number;
  /** Look again later; returns nothing. Injected so a test decides when. */
  readonly later?: (run: () => void, ms: number) => void;
}

export class ContinuationQueue {
  readonly #options: ContinuationQueueOptions;
  #waiting: string[] = [];
  readonly #starting = new Set<string>();
  #total = 0;
  #retry = false;
  #short = false;

  constructor(options: ContinuationQueueOptions) {
    this.#options = options;
  }

  /** Sessions still to come, the ones starting now included. */
  get left(): number {
    return this.#waiting.length + this.#starting.size;
  }

  /** How many were put in since the queue was last empty. */
  get total(): number {
    return this.#total;
  }

  /** It holds back because memory is short. */
  get shortOfMemory(): boolean {
    return this.#short;
  }

  stateOf(id: string): QueueState | null {
    if (this.#starting.has(id)) return 'starting';
    return this.#waiting.includes(id) ? 'queued' : null;
  }

  /** Take a place in the line without starting anything yet; `add` starts. */
  reserve(ids: readonly string[]): void {
    if (this.left === 0) this.#total = 0;
    const fresh = [...new Set(ids)].filter((id) => this.stateOf(id) === null);
    this.#waiting.push(...fresh);
    this.#total += fresh.length;
  }

  /** Give up the place of `id`, which has not begun. */
  release(id: string): void {
    const at = this.#waiting.indexOf(id);
    if (at === -1) return;
    this.#waiting.splice(at, 1);
    this.#total -= 1;
  }

  add(ids: readonly string[]): void {
    this.reserve(ids);
    this.#pump();
    this.#options.onChange?.();
  }

  /** Nothing more is started. Returns the sessions that were still waiting. */
  stop(): string[] {
    const dropped = this.#waiting;
    this.#waiting = [];
    this.#short = false;
    this.#options.onChange?.();
    return dropped;
  }

  #pump(): void {
    while (this.#waiting.length > 0 && this.#starting.size < (this.#options.parallel ?? PARALLEL_STARTS)) {
      this.#short = !this.#options.room();
      if (this.#short) {
        this.#lookAgain();
        return;
      }
      this.#begin(this.#waiting.shift()!);
    }
  }

  #begin(id: string): void {
    this.#starting.add(id);
    // In a promise of its own, so a start that throws at once is a failed start like any other.
    void Promise.resolve()
      .then(() => this.#options.start(id))
      .catch((error: unknown) => this.#options.onFailed?.(id, error))
      .finally(() => {
        this.#starting.delete(id);
        this.#pump();
        this.#options.onChange?.();
      });
  }

  #lookAgain(): void {
    if (this.#retry) return;
    this.#retry = true;
    const later = this.#options.later ?? ((run, ms) => void setTimeout(run, ms));
    later(() => {
      this.#retry = false;
      this.#pump();
      this.#options.onChange?.();
    }, MEMORY_RETRY_MS);
  }
}
