/**
 * The memory watchdog of this app process (ADR 0050): reads `/proc`, ends agents through the session host,
 * and answers the one question every start asks (`roomForSession`).
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  currentSandboxFacts,
  envKnob,
  isSandboxed,
  liveAgentGroups,
  measureAgents,
  memoryMarks,
  memoryReadingFrom,
  MemoryWatchdog,
  onAgentStart,
  STAGE,
  stageOf,
  type MemoryMarks,
  type MemoryReading,
  type MemoryWatchState,
  type SessionService,
} from '@lotsman/core';

import { IncidentKeeper, incidentStore, lookWithRoom, type MemoryReport } from './memory-cause.ts';

/** The device's memory right now, or `null` where `/proc` does not say. */
export function readMemory(): MemoryReading | null {
  try {
    const meminfo = readFileSync('/proc/meminfo', 'utf8');
    let pressure = '';
    try {
      pressure = readFileSync('/proc/pressure/memory', 'utf8');
    } catch {
      // A kernel without PSI: available memory decides alone.
    }
    return memoryReadingFrom(meminfo, pressure);
  } catch {
    return null;
  }
}

export interface SessionRoom {
  readonly enough: boolean;
  /** Available memory in bytes, or `null` when it cannot be read; then there is never enough. */
  readonly available: number | null;
}

/** Whether a session may start by itself: not while the device is short of memory, or was a moment ago. */
export function sessionRoom(reading: MemoryReading | null, held: MemoryWatchState | null): SessionRoom {
  if (!reading) return { enough: false, available: null };
  const now = stageOf(reading, memoryMarks(reading.total));
  return {
    enough: now === STAGE.fine && (held?.stage ?? STAGE.fine) === STAGE.fine,
    available: reading.available,
  };
}

/** Very tight or worse right now; also when it cannot be read. */
export function memoryTooTight(reading: MemoryReading | null = readMemory()): boolean {
  return !reading || stageOf(reading, memoryMarks(reading.total)) >= STAGE.veryTight;
}

let running: MemoryWatchdog | null = null;

/**
 * **The one rule for a start nobody pressed a button for**: an agent's `lotsman_session_start`, and anything
 * that waits for its turn. A person's own chat is not asked; the banner tells them.
 */
export function roomForSession(): SessionRoom {
  return sessionRoom(readMemory(), running?.state ?? null);
}

/** What holds the memory now, and what held it the last times it ran low. */
export async function memoryReport(
  stateDir: string,
  sessions?: SessionService['agentSessions'],
): Promise<MemoryReport> {
  return { now: await lookWithRoom(readMemory, sessions), incidents: incidentStore(stateDir).read() };
}

const CLAIM_MS = 10_000;
const CLAIM = /^stop-(\d+)$/;

/**
 * One stop at a time on this device, whoever watches. Two Lotsmans (a development copy beside the installed
 * one) see the same emergency at the same moment. A file per 10 s, made exclusively: the first one has it, and
 * the next 10 s are checked against the ones before, so there is no stale file to take over.
 */
export function claimStop(directory: string, now: number = Date.now()): boolean {
  const slot = Math.floor(now / CLAIM_MS);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const slots = readdirSync(directory).flatMap((name) => CLAIM.exec(name)?.[1] ?? []);
    if (slots.some((other) => Math.abs(Number(other) - slot) <= 1)) return false;
    writeFileSync(join(directory, `stop-${slot}`), '', { flag: 'wx', mode: 0o600 });
    for (const old of slots) rmSync(join(directory, `stop-${old}`), { force: true });
    return true;
  } catch (error) {
    // Somebody was faster. Any other failure must not keep a dying device from being saved.
    return (error as { code?: string }).code !== 'EEXIST';
  }
}

/** A Flatpak has a runtime directory of its own; only the application's part of it is shared. */
function claimDirectory(env: NodeJS.ProcessEnv): string | null {
  const runtime = env['XDG_RUNTIME_DIR'];
  if (!runtime) return null;
  const app = env['FLATPAK_ID'];
  return isSandboxed(currentSandboxFacts()) && app
    ? join(runtime, 'app', app, 'memory')
    : join(runtime, 'lotsman', 'memory');
}

export interface MemoryWatchOptions {
  readonly service: Pick<SessionService, 'restIdle' | 'agentSessions'>;
  /** Where the last times of low memory are kept (ADR 0053). */
  readonly stateDir: string;
  readonly onState?: (state: MemoryWatchState) => void;
  readonly log: (line: string) => void;
  /** Instead of the device's own: a run that must not wait for real pressure. */
  readonly marks?: MemoryMarks;
  readonly claims?: string;
}

/**
 * Watch from now on, for the process that hosts the sessions; `null` where there is nothing to read or
 * `LOTSMAN_MEMORY_WATCH=0` turned it off. The rule for starts holds either way.
 */
export function startMemoryWatch(
  options: MemoryWatchOptions,
  env: NodeJS.ProcessEnv = process.env,
): { readonly state: () => MemoryWatchState; close(): void } | null {
  const knob = envKnob(env, 'MEMORY_WATCH')?.toLowerCase();
  const first = readMemory();
  if (knob === '0' || knob === 'false' || !first) return null;
  const claims = options.claims ?? claimDirectory(env);
  const incidents = new IncidentKeeper({
    store: incidentStore(options.stateDir),
    look: () => lookWithRoom(readMemory, () => options.service.agentSessions()),
    log: options.log,
    onCause: () => options.onState?.(state()),
  });
  const state = (): MemoryWatchState => {
    const { cause } = incidents;
    return cause ? { ...watchdog.state, cause } : watchdog.state;
  };
  const watchdog = new MemoryWatchdog(
    {
      read: readMemory,
      groups: liveAgentGroups,
      measure: () => measureAgents(liveAgentGroups()),
      endIdle: () => options.service.restIdle(),
      ...(claims === null ? {} : { mayStop: () => claimStop(claims) }),
      log: options.log,
      onState: (next) => {
        incidents.follow(next);
        options.onState?.(state());
      },
    },
    options.marks ?? memoryMarks(first.total),
  );
  running = watchdog;
  const unhook = onAgentStart(() => watchdog.wake());
  if (liveAgentGroups().length > 0) watchdog.wake();
  return {
    state,
    close: () => {
      unhook();
      watchdog.close();
      if (running === watchdog) running = null;
    },
  };
}
