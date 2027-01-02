/**
 * What another device asks of a person here, when `lotsman listen` holds the device node: it is handed to the
 * window that watches, over the local link, and that window's answer goes back. Without a window there is
 * nobody to ask.
 */

/** How long a window has to answer; below the other device's own timeout. */
export const WINDOW_ANSWER_MS = 20_000;

interface OpenAsk<Answer> {
  readonly watcher: unknown;
  readonly settle: (answer: Answer) => void;
}

export interface WindowRelayOptions<Answer> {
  /** The answer when no window watches, or the one that was asked went away. */
  readonly nobody: () => Answer;
  /** The answer when the window did not give one in time. */
  readonly silent: () => Answer;
  readonly waitMs?: number | undefined;
}

export class WindowRelay<Ask, Answer> {
  readonly #options: WindowRelayOptions<Answer>;
  readonly #watchers = new Set<(key: string, ask: Ask) => void>();
  readonly #open = new Map<string, OpenAsk<Answer>>();
  #next = 1;

  constructor(options: WindowRelayOptions<Answer>) {
    this.#options = options;
  }

  /** A window that answers; returns the way out, called when its link closes. */
  watch(send: (key: string, ask: Ask) => void): () => void {
    this.#watchers.add(send);
    return () => {
      this.#watchers.delete(send);
      for (const open of [...this.#open.values()])
        if (open.watcher === send) open.settle(this.#options.nobody());
    };
  }

  receive(ask: Ask): Promise<Answer> {
    // The window opened last is the one on screen.
    const watcher = [...this.#watchers].at(-1);
    if (!watcher) return Promise.resolve(this.#options.nobody());
    const key = `o${this.#next++}`;
    return new Promise((resolve) => {
      const settle = (answer: Answer): void => {
        clearTimeout(timer);
        this.#open.delete(key);
        resolve(answer);
      };
      const timer = setTimeout(
        () => settle(this.#options.silent()),
        this.#options.waitMs ?? WINDOW_ANSWER_MS,
      );
      this.#open.set(key, { watcher, settle });
      watcher(key, ask);
    });
  }

  /** The window's answer; `false` when nothing waits for it (any more). */
  answer(key: string, answer: Answer): boolean {
    const open = this.#open.get(key);
    open?.settle(answer);
    return open !== undefined;
  }
}
