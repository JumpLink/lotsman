/**
 * Read what holds the memory (ADR 0053), in a process of its own, so the main loop never waits for `/proc`.
 *
 * Two passes. The first is a few `grep`s over all processes (0.25 s for 2300, measured). The second asks for
 * the proportional size, which makes the kernel walk a process's whole memory (12 ms each, measured): only the
 * largest programs, and only until its time is over. What it did not reach keeps the size of the first pass.
 */

import { readFileSync } from 'node:fs';

import { AGENT_GROUP_ENV, liveAgentGroups, measureAgents, runProcScript } from '../agents/agent-group.ts';
import { currentSandboxFacts, isSandboxed } from '../agents/sandbox.ts';
import {
  processesFrom,
  programsOf,
  sharesFrom,
  snapshotOf,
  withShares,
  worthSharing,
  type MemorySnapshot,
  type ProcessMemory,
} from './cause.ts';
import { memoryReadingFrom } from './stages.ts';

/** The start of a command line is enough for the script's name; the rest is not even read into Lotsman. */
export const PROCESS_SCRIPT = [
  `grep -sHaoE '${AGENT_GROUP_ENV}=[0-9a-f-]+' /proc/[0-9]*/environ`,
  `grep -sHE '^(Name|RssAnon|RssShmem|VmSwap):' /proc/[0-9]*/status`,
  'ls -l /proc/[0-9]*/exe 2>/dev/null',
  `grep -sHam1 '' /proc/[0-9]*/cmdline | cut -b1-1000`,
  'exit 0',
].join('; ');

const SHARE_SCRIPT =
  'for pid in "$@"; do grep -sHE "^(Pss_Anon|Pss_Shmem|SwapPss):" "/proc/$pid/smaps_rollup"; done; exit 0';

const PROCESS_MS = 5000;
const SHARE_MS = 2000;

/** Every process of this device. In a Flatpak that is the host's list: its own shows only the sandbox. */
export async function readProcesses(shares: () => boolean): Promise<readonly ProcessMemory[]> {
  const onHost = isSandboxed(currentSandboxFacts());
  const processes = processesFrom(await runProcScript(PROCESS_SCRIPT, [], onHost, PROCESS_MS));
  const pids = shares() ? worthSharing(processes) : [];
  if (pids.length === 0) return processes;
  return withShares(processes, sharesFrom(await runProcScript(SHARE_SCRIPT, pids, onHost, SHARE_MS)));
}

/** A session whose agent runs in this process. */
export interface SessionOfGroup {
  readonly group: string;
  readonly session: string | null;
  readonly idle: boolean;
}

export interface MemoryLookOptions {
  /** Absent in a process that runs no agents: then there are programs only. */
  readonly sessions?: () => readonly SessionOfGroup[];
  /** Whether there is room for the second pass; asked after the first. */
  readonly shares: () => boolean;
  readonly now?: () => number;
}

/** One snapshot, or `null` where `/proc` does not say. */
export async function lookAtMemory(options: MemoryLookOptions): Promise<MemorySnapshot | null> {
  let meminfo: string;
  try {
    meminfo = readFileSync('/proc/meminfo', 'utf8');
  } catch {
    return null;
  }
  const reading = memoryReadingFrom(meminfo, '');
  if (!reading) return null;
  const groups = liveAgentGroups();
  const measured = await measureAgents(groups);
  const live = options.sessions ? new Set(groups.map(({ id }) => id)) : null;
  const processes = await readProcesses(options.shares);
  const known = new Map(options.sessions?.().map((one) => [one.group, one]));
  return snapshotOf({
    at: new Date(options.now?.() ?? Date.now()).toISOString(),
    reading,
    meminfo,
    sessions: [...measured].map(([group, memory]) => ({
      session: known.get(group.id)?.session ?? null,
      agent: group.name,
      idle: known.get(group.id)?.idle ?? false,
      memory,
    })),
    programs: programsOf(processes, live),
  });
}
