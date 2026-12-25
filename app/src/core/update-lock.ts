/**
 * What every Lotsman of this person shares about agent updates (ADR 0054): one lock, who used which agent
 * just now, and which version was tried last.
 *
 * It lies in the home directory and not in the profile's state directory: a development copy, a Flatpak and
 * `lotsman listen` have states of their own, and the agents they would update are the same ones.
 *
 * `0600` files in a `0700` directory; agent ids, versions, process numbers and times, nothing else.
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { envKnob, type TriedVersion } from '@lotsman/core';

import { ensureDir, writePrivateFile } from './private-file.ts';

/** `~/.local/state/lotsman/agent-updates`, or `LOTSMAN_AGENT_UPDATES_DIR`. */
export function sharedUpdatesDir(env: NodeJS.ProcessEnv = process.env): string {
  return envKnob(env, 'AGENT_UPDATES_DIR') || join(homedir(), '.local', 'state', 'lotsman', 'agent-updates');
}

// ─── who wrote it, and is that process still there ─────────────────────────────────────────────

/** A process as another one can check it. A pid only means something within one boot and pid namespace. */
export interface ProcessMark {
  readonly pid: number;
  /** Boot and pid namespace; `''` where the system does not say. */
  readonly world: string;
  /** The start time from `/proc/<pid>/stat`, so a pid used again is not taken for the old process. */
  readonly start: string;
}

export interface ProcessView {
  readonly me: ProcessMark;
  /** The start time of a process of this world, or `null` when there is none. */
  readonly startOf: (pid: number) => string | null;
}

function attempt<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

/** Field 22; the name in field 2 may hold anything, so counting begins after its closing bracket. */
function startOf(pid: number): string | null {
  return attempt(() => {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  }, null);
}

export function thisProcess(): ProcessView {
  const boot = attempt(() => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), '');
  const space = attempt(() => readlinkSync('/proc/self/ns/pid'), '');
  return {
    me: {
      pid: process.pid,
      world: boot && space ? `${boot} ${space}` : '',
      start: startOf(process.pid) ?? '',
    },
    startOf,
  };
}

/** `null`: it cannot be told from here, only the times in the file can. */
function lives(mark: ProcessMark, view: ProcessView): boolean | null {
  if (mark.world === '' || mark.world !== view.me.world) return null;
  return view.startOf(mark.pid) === mark.start;
}

function parseJson(file: string): Record<string, unknown> | null {
  return attempt(() => {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }, null);
}

function markIn(value: Record<string, unknown>): ProcessMark | null {
  const { pid, world, start } = value;
  return typeof pid === 'number' && typeof world === 'string' && typeof start === 'string'
    ? { pid, world, start }
    : null;
}

// ─── the lock ──────────────────────────────────────────────────────────────────────────────────

export interface UpdateHolder extends ProcessMark {
  readonly token: string;
  readonly agentId: string;
  readonly touchedAt: number;
}

/** How often a holder says that it is still there. */
const TOUCH_MS = 30_000;

/** A holder this process cannot see is gone after this. Long, because a computer may have slept. */
const SILENT_MS = 10 * 60_000;

const WAIT_STEP_MS = 500;

/** An agent that starts waits for its update at most this long. */
const START_WAIT_MS = 5 * 60_000;

export interface UpdateLockOptions {
  readonly dir: string;
  /** Of the lock's file, for a lock on something else than updates. */
  readonly name?: string;
  readonly now?: () => number;
  readonly process?: ProcessView;
  readonly stepMs?: number;
}

/** One update at a time, whichever Lotsman runs it and whoever asked for it. */
export class UpdateLock {
  readonly #dir: string;
  readonly #file: string;
  readonly #now: () => number;
  readonly #process: ProcessView;
  readonly #stepMs: number;

  constructor(options: UpdateLockOptions) {
    this.#dir = options.dir;
    this.#file = join(options.dir, `${options.name ?? 'update'}.lock`);
    this.#now = options.now ?? Date.now;
    this.#process = options.process ?? thisProcess();
    this.#stepMs = options.stepMs ?? WAIT_STEP_MS;
  }

  #read(): UpdateHolder | null {
    const value = parseJson(this.#file);
    const mark = value && markIn(value);
    if (!value || !mark) return null;
    const { token, agentId, touchedAt } = value;
    return typeof token === 'string' && typeof agentId === 'string' && typeof touchedAt === 'number'
      ? { ...mark, token, agentId, touchedAt }
      : null;
  }

  /** Who updates right now, or `null`. */
  holder(): UpdateHolder | null {
    const holder = this.#read();
    if (holder === null) return null;
    const alive = lives(holder, this.#process) ?? Math.abs(this.#now() - holder.touchedAt) < SILENT_MS;
    return alive ? holder : null;
  }

  /** Take it, or `null` when somebody has it. The answer gives it back. */
  take(agentId: string): (() => void) | null {
    ensureDir(this.#dir);
    if (this.holder() !== null) return null;
    this.#clear();
    const token = randomUUID();
    const text = (): string =>
      `${JSON.stringify({ ...this.#process.me, token, agentId, touchedAt: this.#now() })}\n`;
    try {
      writeFileSync(this.#file, text(), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
      throw error;
    }
    const mine = (): boolean => this.#read()?.token === token;
    const beat = setInterval(() => {
      if (mine()) attempt(() => writePrivateFile(this.#file, text(), 'update-lock'), undefined);
    }, TOUCH_MS);
    (beat as { unref?: () => void }).unref?.();
    return () => {
      clearInterval(beat);
      if (mine()) rmSync(this.#file, { force: true });
    };
  }

  /**
   * Remove what a dead holder left. Moved aside first and looked at there: between the look and the move
   * another process may have taken the lock, and then its file goes back.
   */
  #clear(): void {
    const seen = existsSync(this.#file) ? (this.#read()?.token ?? null) : undefined;
    if (seen === undefined) return;
    const aside = `${this.#file}.${this.#process.me.pid}-${randomUUID()}`;
    if (!attempt(() => (renameSync(this.#file, aside), true), false)) return;
    const moved = parseJson(aside)?.['token'] ?? null;
    if (moved !== seen && !existsSync(this.#file)) attempt(() => renameSync(aside, this.#file), undefined);
    rmSync(aside, { force: true });
  }

  /** Wait for it; `null` when `signal` ended the wait. */
  async wait(agentId: string, signal: AbortSignal): Promise<(() => void) | null> {
    for (;;) {
      if (signal.aborted) return null;
      const release = this.take(agentId);
      if (release) return release;
      await new Promise((resolve) => setTimeout(resolve, this.#stepMs));
    }
  }

  /** What the start of `agentId` waits for, or `null` when nobody replaces it right now. */
  startGate(agentId: string): Promise<void> | null {
    if (this.holder()?.agentId !== agentId) return null;
    const until = this.#now() + START_WAIT_MS;
    return (async () => {
      while (this.#now() < until && this.holder()?.agentId === agentId)
        await new Promise((resolve) => setTimeout(resolve, this.#stepMs));
    })();
  }
}

// ─── who used which agent just now ─────────────────────────────────────────────────────────────

/** An agent rests when nobody used it for this long. */
export const REST_MS = 5 * 60_000;

/** While an agent works its time is renewed this often. */
const RENEW_MS = 60_000;

/** Says for one process which agents work in it, for every Lotsman to read. */
export class AgentUse {
  readonly #file: string;
  readonly #dir: string;
  readonly #now: () => number;
  readonly #process: ProcessView;
  readonly #used = new Map<string, number>();
  #working: readonly string[] = [];
  #written = 0;

  constructor(options: Omit<UpdateLockOptions, 'stepMs'>) {
    this.#dir = options.dir;
    this.#now = options.now ?? Date.now;
    this.#process = options.process ?? thisProcess();
    // Two pid namespaces may use the same number.
    this.#file = join(options.dir, `use-${this.#process.me.pid}-${randomUUID().slice(0, 8)}.json`);
  }

  /** The agents that work right now. Written when that changed, and once a minute while one does. */
  say(working: readonly string[]): void {
    const now = this.#now();
    const changed = working.join() !== this.#working.join();
    for (const id of [...working, ...this.#working]) this.#used.set(id, now);
    this.#working = [...working];
    if (!changed && (working.length === 0 || now - this.#written < RENEW_MS)) return;
    // Every command that starts an agent writes a file, so each clears what ended ones left.
    if (this.#written === 0) agentInUse('', { dir: this.#dir, now: this.#now, process: this.#process });
    this.#written = now;
    attempt(() => {
      ensureDir(this.#dir);
      const text = JSON.stringify({ ...this.#process.me, used: Object.fromEntries(this.#used) });
      writePrivateFile(this.#file, `${text}\n`, 'use');
    }, undefined);
  }

  /** This process ends. */
  close(): void {
    rmSync(this.#file, { force: true });
  }
}

/** Whether `agentId` works, starts or did so a moment ago, in any Lotsman of this person. */
export function agentInUse(agentId: string, options: Omit<UpdateLockOptions, 'stepMs'>): boolean {
  const now = (options.now ?? Date.now)();
  const view = options.process ?? thisProcess();
  let inUse = false;
  for (const name of attempt(() => readdirSync(options.dir), [])) {
    if (!/^use-.*\.json$/.test(name)) continue;
    const file = join(options.dir, name);
    const value = parseJson(file);
    const mark = value && markIn(value);
    if (!value || !mark) continue;
    const times = Object.entries((value['used'] ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number' && now - entry[1] < REST_MS,
    );
    const alive = lives(mark, view);
    if (alive === false || (alive === null && times.length === 0)) {
      rmSync(file, { force: true });
      continue;
    }
    inUse ||= times.some(([id]) => id === agentId);
  }
  return inUse;
}

// ─── which version was tried last ──────────────────────────────────────────────────────────────

/** A try, and whether it has ended: `from` stays while it runs, for a process that died in the middle. */
export interface Try extends TriedVersion {
  readonly from?: string;
}

export function readTries(dir: string): Readonly<Record<string, Try>> {
  const out: Record<string, Try> = {};
  for (const [key, value] of Object.entries(parseJson(join(dir, 'tried.json')) ?? {})) {
    const { version, at, from } = (value ?? {}) as Partial<Try>;
    if (typeof version !== 'string' || typeof at !== 'number') continue;
    out[key] = { version, at, ...(typeof from === 'string' ? { from } : {}) };
  }
  return out;
}

/** Only while the lock is held: then nobody else writes it. */
export function writeTry(dir: string, key: string, tried: Try): void {
  const next = { ...readTries(dir), [key]: tried };
  writePrivateFile(join(dir, 'tried.json'), `${JSON.stringify(next, null, 2)}\n`, 'tried');
}
