/**
 * Sub-sessions that start later because the processor is overloaded (ADR 0063): in the order they came, one at a
 * time, and by themselves. Pure, no `gi://`; memory only, so whoever asked is told when Lotsman ends (`session-desk.ts`).
 */

/** What a surface says about one. The first message is not in here. */
export interface WaitingStart {
  readonly id: string;
  /** The title the start named, or `null`. */
  readonly title: string | null;
  readonly agent: string;
  /** The session that asked; `null`: the main session before it has an id. */
  readonly parent: string | null;
  readonly since: number;
}

export interface HeldStart {
  readonly id: string;
  /** `true`: start it now. `false`: it was taken back. */
  readonly go: Promise<boolean>;
}

export interface WaitingStartsOptions {
  readonly overloaded: () => boolean;
  /** Whether there is memory for one more session; asked right before each. */
  readonly room: () => boolean;
  readonly now?: () => number;
  readonly onChange?: () => void;
  /** Look again later. Injected so a test decides when. */
  readonly later?: (run: () => void, ms: number) => void;
}

/** One after the other: what a start adds to the load shows only after a while. */
export const RELEASE_EVERY_MS = 30_000;
/** Something outside Lotsman can keep a processor busy for days. After this long one starts all the same … */
export const LONGEST_WAIT_MS = 30 * 60_000;
/** … and the next one not before this. */
const ANYWAY_EVERY_MS = 10 * 60_000;

export class WaitingStarts {
  readonly #options: WaitingStartsOptions;
  #waiting: { readonly start: WaitingStart; readonly settle: (go: boolean) => void }[] = [];
  #ids = 0;
  #timed = false;
  #anywayAt = -Infinity;

  constructor(options: WaitingStartsOptions) {
    this.#options = options;
  }

  get list(): readonly WaitingStart[] {
    return this.#waiting.map(({ start }) => start);
  }

  /** A place in the line, or `null` when it may start at once. Behind others it waits as well. */
  hold(about: Omit<WaitingStart, 'id' | 'since'>): HeldStart | null {
    if (this.#waiting.length === 0 && !this.#options.overloaded()) return null;
    const id = `waiting-${++this.#ids}`;
    const go = new Promise<boolean>((settle) =>
      this.#waiting.push({ start: { ...about, id, since: this.#now() }, settle }),
    );
    this.#lookLater();
    this.#options.onChange?.();
    return { id, go };
  }

  /** The person does not want to wait. */
  startNow(id: string): boolean {
    return this.#settle(id, true);
  }

  /** Whoever asked does not want it any more. */
  takeBack(id: string): boolean {
    return this.#settle(id, false);
  }

  /** Let the first one go when it may. The timer calls this; a test calls it directly. */
  look(): void {
    const [first] = this.#waiting;
    if (!first || !this.#options.room()) return;
    if (this.#options.overloaded()) {
      const now = this.#now();
      if (now - first.start.since < LONGEST_WAIT_MS || now - this.#anywayAt < ANYWAY_EVERY_MS) return;
      this.#anywayAt = now;
    }
    this.#settle(first.start.id, true);
  }

  #settle(id: string, go: boolean): boolean {
    const found = this.#waiting.find(({ start }) => start.id === id);
    if (!found) return false;
    this.#waiting = this.#waiting.filter((one) => one !== found);
    found.settle(go);
    this.#options.onChange?.();
    return true;
  }

  #lookLater(): void {
    if (this.#timed) return;
    this.#timed = true;
    const later = this.#options.later ?? ((run, ms) => void setTimeout(run, ms));
    later(() => {
      this.#timed = false;
      this.look();
      if (this.#waiting.length > 0) this.#lookLater();
    }, RELEASE_EVERY_MS);
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }
}
