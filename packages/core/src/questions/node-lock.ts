/**
 * One device node per profile (ADR 0030, plan 2.8).
 *
 * `lotsman listen` and the window can both run the peer node; **two never run at once for one profile**,
 * because two nodes would both dial the same devices and both answer a question. A lock file in the
 * state directory (`devices/node.lock`) names the holder: its pid, its kind and a heartbeat time.
 *
 * - **`listen` wins.** It is the long-running one (a unit, a server). A window that holds the node
 *   hands it over when `listen` asks (`devices/node.yield`), and takes it back when `listen` ends.
 * - A lock is **stale** when its pid is gone or its heartbeat is older than {@link STALE_MS}; a stale
 *   lock is replaced. The heartbeat also covers a reused pid.
 *
 * {@link NodeKeeper} is the window's side: a host timer calls `tick()`; the keeper starts the node when
 * it may, stops it when it must, and never throws at the timer.
 *
 * No `gi://`. File access is `node:fs`, kept to this file; the clock and the pid probe are injectable.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type NodeKind = 'listen' | 'window';

export interface NodeHolder {
  readonly pid: number;
  readonly kind: NodeKind;
  readonly startedAt: string;
  readonly touchedAt: string;
}

/** A holder that has not touched the lock for this long is gone, whatever its pid says. */
export const STALE_MS = 30_000;

export interface NodeLockOptions {
  /** `devices/node.lock`; the yield request is `<file>.yield` beside it. */
  readonly file: string;
  readonly pid?: number;
  readonly now?: () => Date;
  /** Whether a process exists. Default: `process.kill(pid, 0)`. */
  readonly alive?: (pid: number) => boolean;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it is somebody else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parseHolder(text: string): NodeHolder | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (
      typeof v['pid'] === 'number' &&
      (v['kind'] === 'listen' || v['kind'] === 'window') &&
      typeof v['startedAt'] === 'string' &&
      typeof v['touchedAt'] === 'string'
    ) {
      return { pid: v['pid'], kind: v['kind'], startedAt: v['startedAt'], touchedAt: v['touchedAt'] };
    }
  } catch {
    // unreadable: treated as no holder
  }
  return null;
}

export class NodeLock {
  readonly #file: string;
  readonly #yieldFile: string;
  readonly #pid: number;
  readonly #now: () => Date;
  readonly #alive: (pid: number) => boolean;
  #held: NodeKind | null = null;
  #startedAt = '';

  constructor(options: NodeLockOptions) {
    this.#file = options.file;
    this.#yieldFile = `${options.file}.yield`;
    this.#pid = options.pid ?? process.pid;
    this.#now = options.now ?? (() => new Date());
    this.#alive = options.alive ?? processExists;
  }

  get held(): boolean {
    return this.#held !== null;
  }

  /** Who holds it right now; `null` when nobody does or the holder is stale. This process counts as a holder. */
  holder(): NodeHolder | null {
    let text: string;
    try {
      text = readFileSync(this.#file, 'utf8');
    } catch {
      return null;
    }
    const holder = parseHolder(text);
    if (!holder) return null;
    if (holder.pid === this.#pid) return holder;
    if (!this.#alive(holder.pid)) return null;
    if (this.#now().getTime() - Date.parse(holder.touchedAt) > STALE_MS) return null;
    return holder;
  }

  /** Take the lock. `{ heldBy }` says who has it instead; a stale lock is replaced. */
  acquire(kind: NodeKind): { ok: true } | { ok: false; heldBy: NodeHolder } {
    if (this.#held) {
      this.#held = kind;
      this.#write();
      return { ok: true };
    }
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const current = this.holder();
    if (current && current.pid !== this.#pid) return { ok: false, heldBy: current };
    this.#startedAt = this.#now().toISOString();
    try {
      // `wx` makes the take exclusive; a stale file is removed first, and a race between two takers
      // is decided by whoever creates the file.
      if (existsSync(this.#file)) rmSync(this.#file, { force: true });
      writeFileSync(this.#file, this.#text(kind), { flag: 'wx', mode: 0o600 });
    } catch {
      const winner = this.holder();
      if (winner && winner.pid !== this.#pid) return { ok: false, heldBy: winner };
      return { ok: false, heldBy: { pid: 0, kind: 'window', startedAt: '', touchedAt: '' } };
    }
    this.#held = kind;
    return { ok: true };
  }

  /** Refresh the heartbeat. Returns `false` when the lock is no longer ours (another process took it). */
  touch(): boolean {
    if (!this.#held) return false;
    const current = this.holder();
    if (current && current.pid !== this.#pid) {
      this.#held = null;
      return false;
    }
    this.#write();
    return true;
  }

  release(): void {
    if (!this.#held) return;
    const current = this.holder();
    this.#held = null;
    if (!current || current.pid === this.#pid) rmSync(this.#file, { force: true });
    rmSync(this.#yieldFile, { force: true });
  }

  /** `listen` asks the window that holds the node to let go. */
  requestYield(): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    writeFileSync(this.#yieldFile, this.#now().toISOString(), { mode: 0o600 });
  }

  /** Whether a yield was asked for recently; an old request nobody answered is ignored. */
  yieldRequested(): boolean {
    try {
      const at = Date.parse(readFileSync(this.#yieldFile, 'utf8'));
      return Number.isFinite(at) && this.#now().getTime() - at <= STALE_MS;
    } catch {
      return false;
    }
  }

  clearYield(): void {
    rmSync(this.#yieldFile, { force: true });
  }

  #text(kind: NodeKind): string {
    const holder: NodeHolder = {
      pid: this.#pid,
      kind,
      startedAt: this.#startedAt || this.#now().toISOString(),
      touchedAt: this.#now().toISOString(),
    };
    return `${JSON.stringify(holder)}\n`;
  }

  #write(): void {
    writeFileSync(this.#file, this.#text(this.#held ?? 'window'), { mode: 0o600 });
  }
}

/**
 * `listen` takes the node: when a window holds it, asks it to hand over and waits. Returns who still
 * holds it when the wait ends (`null`: this process holds it now).
 */
export async function acquireForListen(
  lock: NodeLock,
  options: { waitMs?: number; stepMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<NodeHolder | null> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const first = lock.acquire('listen');
  if (first.ok) return null;
  if (first.heldBy.kind === 'listen') return first.heldBy;
  lock.requestYield();
  const step = options.stepMs ?? 250;
  let waited = 0;
  let last = first.heldBy;
  while (waited < (options.waitMs ?? 10_000)) {
    await sleep(step);
    waited += step;
    const next = lock.acquire('listen');
    if (next.ok) {
      lock.clearYield();
      return null;
    }
    last = next.heldBy;
  }
  return last;
}

/** A running node the keeper starts and stops. */
export interface KeptNode {
  start(): Promise<unknown>;
  stop(): Promise<void>;
}

export interface NodeKeeperOptions {
  readonly lock: NodeLock;
  /** Build the node (not started). Called each time the keeper takes the lock. */
  readonly create: () => KeptNode;
  readonly log?: (line: string) => void;
}

export type KeeperState = 'running' | 'listen' | 'starting' | 'stopped';

/**
 * The window's side of the lock. `tick()` every few seconds: when nobody holds the lock the keeper
 * takes it and starts a node; while running it keeps the heartbeat and lets go when `listen` asks or
 * when the lock was lost; while `listen` holds it, it waits.
 */
export class NodeKeeper {
  readonly #options: NodeKeeperOptions;
  #node: KeptNode | null = null;
  #state: KeeperState = 'stopped';
  #busy = false;

  constructor(options: NodeKeeperOptions) {
    this.#options = options;
  }

  /** `running`: this process runs the node. `listen`: another process does. */
  get state(): KeeperState {
    return this.#state;
  }

  get node(): KeptNode | null {
    return this.#state === 'running' ? this.#node : null;
  }

  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      const { lock } = this.#options;
      if (this.#state === 'running') {
        if (lock.yieldRequested() || !lock.touch()) {
          this.#options.log?.('handing the device node over to `lotsman listen`');
          await this.#stop();
          lock.release();
          lock.clearYield();
        }
        return;
      }
      const taken = lock.acquire('window');
      if (!taken.ok) {
        this.#state = taken.heldBy.kind === 'listen' ? 'listen' : 'stopped';
        return;
      }
      this.#state = 'starting';
      const node = this.#options.create();
      try {
        await node.start();
        this.#node = node;
        this.#state = 'running';
      } catch (error) {
        this.#options.log?.(
          `device node not started: ${error instanceof Error ? error.message : String(error)}`,
        );
        await node.stop().catch(() => undefined);
        lock.release();
        this.#state = 'stopped';
      }
    } finally {
      this.#busy = false;
    }
  }

  /** Stop the node and release the lock (the window closes). */
  async dispose(): Promise<void> {
    await this.#stop();
    this.#options.lock.release();
  }

  async #stop(): Promise<void> {
    const node = this.#node;
    this.#node = null;
    this.#state = 'stopped';
    await node?.stop().catch(() => undefined);
  }
}
