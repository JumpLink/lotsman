/**
 * The live agents of this process, each with everything it started: how much memory they hold, and how to end
 * one of them whole (ADR 0050).
 *
 * **Told by what Lotsman put there, never by a name.** An agent in a scope (ADR 0047) is its cgroup. Without
 * one (Flatpak, no user manager) it is every process that inherited a random id from the agent's environment,
 * also one that left the process group or lost its parent. Nothing else can match, so nothing else is touched.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import type { GroupMemory } from '../memory/stages.ts';
import type { WatchedGroup } from '../memory/watchdog.ts';
import { currentSandboxFacts, FLATPAK_SPAWN, isSandboxed } from './sandbox.ts';
import type { StdioChannel } from './stdio.ts';

/** Set on every agent, and so on all it starts. It names a group and grants nothing. */
export const AGENT_GROUP_ENV = 'LOTSMAN_AGENT_GROUP';

export const newAgentGroupId = (): string => randomUUID();

export interface AgentGroup extends WatchedGroup {
  readonly id: string;
  /** Its scope's directory in the cgroup tree, or `null` when it runs without one. */
  readonly cgroup: () => string | null;
  /** End all of it, politely first. Nothing it started is left when this settles. Never rejects. */
  readonly end: (graceMs?: number) => Promise<void>;
  /** Its processes are on the host, on the other side of a Flatpak. */
  readonly onHost: boolean;
}

const END_GRACE_MS = 2000;

const live = new Set<AgentGroup>();
const listeners = new Set<() => void>();
const endListeners = new Set<(id: string) => void>();

export const liveAgentGroups = (): readonly AgentGroup[] => [...live];

/** Called whenever an agent starts. Returns what ends that. */
export function onAgentStart(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Called with the id of every agent this process sees end. What it started may live on. Returns what ends that. */
export function onAgentEnd(listener: (id: string) => void): () => void {
  endListeners.add(listener);
  return () => void endListeners.delete(listener);
}

/** Keep `channel`'s agent in the list for as long as it lives. */
export function trackAgent(channel: StdioChannel): AgentGroup {
  const group: AgentGroup = {
    id: channel.groupId,
    name: channel.command.id,
    cgroup: () => scopeDirectory(channel.pid, channel.scopeUnit),
    onHost: isSandboxed(currentSandboxFacts()) && channel.command.bundled !== true,
    stopForMemory: async (bytes) => {
      channel.endedForMemory(bytes);
      if (!killCgroup(group.cgroup())) await runProcScript(KILL_SCRIPT, [group.id], group.onHost);
      // What neither reached (a script that failed, a Flatpak's carrier) ends the usual way.
      channel.terminate();
    },
    end: async (graceMs = END_GRACE_MS) => {
      // Asked for now: with its first process gone, nobody says any more which one it was.
      const directory = group.cgroup();
      if (!channel.isClosed) {
        const over = new Promise<void>((resolve) => channel.onEnd(() => resolve()));
        channel.terminate();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([over, new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)))]);
        clearTimeout(timer);
      }
      if (!killCgroup(directory)) await runProcScript(KILL_SCRIPT, [group.id], group.onHost);
    },
  };
  live.add(group);
  channel.onEnd(() => {
    live.delete(group);
    for (const listener of endListeners) listener(group.id);
  });
  for (const listener of listeners) listener();
  return group;
}

/** The directory of `unit` from the text of `/proc/<pid>/cgroup`: only that unit's, never one above it. */
export function cgroupOf(text: string, unit: string): string | null {
  const parts = (/^0::(.*)$/m.exec(text)?.[1] ?? '').split('/');
  const at = parts.indexOf(unit);
  return at < 0 ? null : `/sys/fs/cgroup${parts.slice(0, at + 1).join('/')}`;
}

function scopeDirectory(pid: number | undefined, unit: string | null): string | null {
  if (pid === undefined || unit === null) return null;
  try {
    return cgroupOf(readFileSync(`/proc/${pid}/cgroup`, 'utf8'), unit);
  } catch {
    return null;
  }
}

/** What a cgroup holds that the kernel cannot simply drop, from `memory.stat` and `memory.swap.current`. */
export function cgroupMemory(stat: string, swap: string): GroupMemory {
  const value = (name: string): number => Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0);
  return { resident: value('anon') + value('shmem'), swap: Number(swap.trim()) || 0 };
}

function readCgroup(directory: string): GroupMemory | null {
  try {
    const stat = readFileSync(`${directory}/memory.stat`, 'utf8');
    let swap = '0';
    try {
      swap = readFileSync(`${directory}/memory.swap.current`, 'utf8');
    } catch {
      // A kernel without swap accounting has no such file.
    }
    return cgroupMemory(stat, swap);
  } catch {
    return null;
  }
}

/** The kernel's own "end all of it", which a process that forks meanwhile cannot outrun. */
function killCgroup(directory: string | null): boolean {
  if (directory === null) return false;
  try {
    writeFileSync(`${directory}/cgroup.kill`, '1');
    return true;
  } catch {
    return false;
  }
}

/**
 * Who carries an id, and what every process holds. Two passes of `grep` rather than a loop: 60 ms for 740
 * processes (measured), beside the main loop. `-a` because an environment is separated by NUL bytes.
 */
const LOOK_SCRIPT = [
  `grep -sHaoE '${AGENT_GROUP_ENV}=[0-9a-f-]+' /proc/[0-9]*/environ`,
  `grep -sHE '^(RssAnon|RssShmem|VmSwap):' /proc/[0-9]*/status`,
  'exit 0',
].join('; ');

/** `$1` is the id. Again until nothing is left: a process can have forked between looking and killing. */
const KILL_SCRIPT = [
  'for pass in 1 2 3 4 5; do',
  `  pids=$(grep -slaF "${AGENT_GROUP_ENV}=$1" /proc/[0-9]*/environ | cut -d/ -f3)`,
  '  [ -n "$pids" ] || exit 0',
  '  kill -9 $pids 2>/dev/null',
  'done',
].join('\n');

/** The memory of each id from `LOOK_SCRIPT`'s output, by process. */
export function groupsFromProc(output: string): ReadonlyMap<string, GroupMemory> {
  const idOf = new Map<string, string>();
  const sums = new Map<string, { anon: number; shmem: number; swap: number }>();
  for (const line of output.split('\n')) {
    const tag = /^\/proc\/(\d+)\/environ:[A-Z_]+=([0-9a-f-]+)$/.exec(line);
    if (tag) {
      idOf.set(tag[1]!, tag[2]!);
      continue;
    }
    const field = /^\/proc\/(\d+)\/status:(RssAnon|RssShmem|VmSwap):\s+(\d+) kB$/.exec(line);
    const id = field ? idOf.get(field[1]!) : undefined;
    if (!field || id === undefined) continue;
    const sum = sums.get(id) ?? { anon: 0, shmem: 0, swap: 0 };
    const bytes = Number(field[3]) * 1024;
    if (field[2] === 'RssAnon') sum.anon += bytes;
    else if (field[2] === 'VmSwap') sum.swap += bytes;
    // Shared memory is in the count of every process that maps it: the largest one, not the sum.
    else sum.shmem = Math.max(sum.shmem, bytes);
    sums.set(id, sum);
  }
  return new Map([...sums].map(([id, sum]) => [id, { resident: sum.anon + sum.shmem, swap: sum.swap }]));
}

const SCRIPT_TIMEOUT_MS = 10_000;

/** What `script` printed. After `limitMs` it is ended, and what it printed until then counts. */
export function runProcScript(
  script: string,
  args: readonly string[],
  onHost: boolean,
  limitMs: number = SCRIPT_TIMEOUT_MS,
): Promise<string> {
  const argv = ['sh', '-c', script, 'sh', ...args];
  const [program, ...rest] = onHost ? [FLATPAK_SPAWN, '--host', ...argv] : argv;
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn(program!, rest, { stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill();
      resolve(stdout);
    }, limitMs);
    const finish = (output: string): void => {
      clearTimeout(timer);
      resolve(output);
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('error', () => finish(''));
    child.on('close', () => finish(stdout));
  });
}

/** What each group holds. One that cannot be measured is left out, and so is never the largest. */
export async function measureAgents(
  groups: readonly AgentGroup[],
): Promise<ReadonlyMap<AgentGroup, GroupMemory>> {
  const measured = new Map<AgentGroup, GroupMemory>();
  const rest: AgentGroup[] = [];
  for (const group of groups) {
    const directory = group.cgroup();
    const memory = directory === null ? null : readCgroup(directory);
    if (memory) measured.set(group, memory);
    else rest.push(group);
  }
  for (const onHost of [false, true]) {
    const here = rest.filter((group) => group.onHost === onHost);
    if (here.length === 0) continue;
    const found = groupsFromProc(await runProcScript(LOOK_SCRIPT, [], onHost));
    for (const group of here) {
      const memory = found.get(group.id);
      if (memory) measured.set(group, memory);
    }
  }
  return measured;
}
