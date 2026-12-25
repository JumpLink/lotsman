/** The processor watcher of this app (ADR 0063): reads `/proc`. Where that has no pressure there is no watcher. */

import { readFileSync } from 'node:fs';

import {
  busyShare,
  envKnob,
  overloadedNow,
  processorPressureFrom,
  processorTimeFrom,
  ProcessorWatch,
  waitsForMinutes,
  type ProcessorPressure,
  type ProcessorTime,
  type ProcessorWatchPorts,
  type SessionOfGroup,
} from '@lotsman/core';

const read = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

export function readPressure(): ProcessorPressure | null {
  const text = read('/proc/pressure/cpu');
  return text === null ? null : processorPressureFrom(text);
}

export function readProcessorTime(): ProcessorTime | null {
  const text = read('/proc/stat');
  return text === null ? null : processorTimeFrom(text);
}

const off = (env: NodeJS.ProcessEnv): boolean =>
  ['0', 'false'].includes(envKnob(env, 'PROCESSOR_WATCH')?.toLowerCase() ?? '');

/** `null` where the kernel does not say, or `LOTSMAN_PROCESSOR_WATCH=0` turned it off. */
export function startProcessorWatch(
  ports: Pick<ProcessorWatchPorts, 'active' | 'users' | 'onState' | 'log'>,
  env: NodeJS.ProcessEnv = process.env,
): ProcessorWatch | null {
  if (off(env) || !readPressure()) return null;
  return new ProcessorWatch({ ...ports, pressure: readPressure, time: readProcessorTime }).start();
}

/** Which session each agent of `lotsman listen` belongs to, as it came over the host's link. */
export function parseAgentSessions(value: unknown): readonly SessionOfGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one: unknown) => {
    const { group, session, idle } = (one ?? {}) as Record<string, unknown>;
    if (typeof group !== 'string') return [];
    return [{ group, session: typeof session === 'string' ? session : null, idle: idle === true }];
  });
}

export interface ProcessorNow {
  readonly overloaded: boolean;
  /** Percent of the last minute in which some work waited for a processor. */
  readonly waiting: number;
}

export interface ProcessorNowOptions {
  readonly pressure?: () => ProcessorPressure | null;
  readonly time?: () => ProcessorTime | null;
  readonly sleep?: (ms: number) => Promise<void>;
}

const BETWEEN_MS = 1000;

/** For a process that looks once, as `lotsman mcp` does; `null` where nothing says. Takes a second only under load. */
export async function processorNow(
  options: ProcessorNowOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProcessorNow | null> {
  const pressure = off(env) ? null : (options.pressure ?? readPressure)();
  if (!pressure) return null;
  const waiting = Math.round(pressure.avg60);
  if (!waitsForMinutes(pressure)) return { overloaded: false, waiting };
  const time = options.time ?? readProcessorTime;
  const before = time();
  await (options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))))(BETWEEN_MS);
  const after = time();
  const busy = before && after ? busyShare(before, after) : null;
  return { overloaded: overloadedNow(pressure, busy), waiting };
}
