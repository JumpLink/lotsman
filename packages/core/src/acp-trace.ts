/**
 * `LOTSMAN_ACP_TRACE`: the ACP wire of every agent lotsman starts, one JSON line per message, in
 * `<state dir>/acp-trace.jsonl`. Off by default. The file holds session text, so it is `0600` in a
 * `0700` directory, like the session records, and never leaves the machine.
 */
import { appendFileSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { TraceEntry } from '@lotsman/acp';

import { envKnob } from './env.ts';

export const ACP_TRACE_FILE = 'acp-trace.jsonl';

/** The trace file, or `null` when the knob is off (unset, `0`, `false`). */
export function acpTraceFile(env: Record<string, string | undefined>, stateDir: string): string | null {
  const value = envKnob(env, 'ACP_TRACE');
  if (!value || value === '0' || value.toLowerCase() === 'false') return null;
  return join(stateDir, ACP_TRACE_FILE);
}

/** A sink appending to `file`; creates the directory `0700` and the file `0600`. */
export function fileTraceSink(file: string): (entry: TraceEntry) => void {
  let ready = false;
  return (entry) => {
    if (!ready) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, '', { mode: 0o600 });
      chmodSync(file, 0o600);
      ready = true;
    }
    appendFileSync(file, `${JSON.stringify(entry)}\n`);
  };
}

let defaultSink: ((entry: TraceEntry) => void) | null = null;

/** Set once by the app at start (it knows the state directory); `openAgent` traces through it. */
export function setAcpTrace(sink: ((entry: TraceEntry) => void) | null): void {
  defaultSink = sink;
}

export function acpTraceSink(): ((entry: TraceEntry) => void) | null {
  return defaultSink;
}
