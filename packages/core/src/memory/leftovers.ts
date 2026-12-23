/**
 * Processes left over from ended agents (ADR 0053): find them, and end the ones a person said yes to.
 *
 * **Only what an agent of this Lotsman started, after that agent ended.** Every agent hands a random id down to
 * all it starts (ADR 0050). The caller names the ids it has seen end, so a running agent's processes and another
 * Lotsman's are never in the list. A left-over process that something still in use descends from is not either.
 */

import { AGENT_GROUP_ENV, runProcScript } from '../agents/agent-group.ts';
import { currentSandboxFacts, isSandboxed } from '../agents/sandbox.ts';
import { processesFrom, type ProcessMemory } from './cause.ts';
import { PROCESS_SCRIPT } from './look.ts';

export interface LeftOver extends ProcessMemory {
  readonly group: string;
  /** When it started, in the kernel's ticks: with the pid it is this process and never a later one. */
  readonly start: string;
}

const LEFT_SCRIPT = `grep -sHa '' /proc/[0-9]*/stat; ${PROCESS_SCRIPT}`;

/** The parent and the start of each process. The name in brackets can hold anything, so it is read past. */
function treeFrom(output: string): ReadonlyMap<string, { readonly parent: string; readonly start: string }> {
  const tree = new Map<string, { parent: string; start: string }>();
  for (const line of output.split('\n')) {
    const stat = /^\/proc\/(\d+)\/stat:\d+ \(.*\) \S (\d+) (.+)$/.exec(line);
    const start = stat?.[3]!.split(' ')[17];
    if (stat && start !== undefined && /^\d+$/.test(start)) tree.set(stat[1]!, { parent: stat[2]!, start });
  }
  return tree;
}

/** Those of `LEFT_SCRIPT`'s output, largest first. `own` is this process, or `null` where its pid is another one. */
export function leftOversFrom(output: string, ended: ReadonlySet<string>, own: string | null): LeftOver[] {
  const tree = treeFrom(output);
  const processes = processesFrom(output);
  const inUse = new Set<string>();
  const keep = (from: string | undefined): void => {
    for (let pid = from; pid !== undefined && !inUse.has(pid); pid = tree.get(pid)?.parent) inUse.add(pid);
  };
  if (own !== null) keep(own);
  for (const { pid, name, group } of processes)
    if (name.startsWith('lotsman') || (group !== null && !ended.has(group))) keep(pid);
  return processes
    .flatMap((one) => {
      const start = tree.get(one.pid)?.start;
      if (one.group === null || !ended.has(one.group) || start === undefined || inUse.has(one.pid)) return [];
      return [{ ...one, group: one.group, start }];
    })
    .sort((a, b) => b.bytes - a.bytes);
}

export async function readLeftOvers(ended: ReadonlySet<string>): Promise<readonly LeftOver[]> {
  if (ended.size === 0) return [];
  const onHost = isSandboxed(currentSandboxFacts());
  return leftOversFrom(
    await runProcScript(LEFT_SCRIPT, [], onHost),
    ended,
    onHost ? null : String(process.pid),
  );
}

/**
 * Each argument is `pid:start:id`. `same` is asked right before every signal: a process that ended meanwhile, and
 * another one that got its pid, are left alone. Politely first, then for good after 3 s.
 */
const END_SCRIPT = [
  'same() {',
  '  pid=${1%%:*}; rest=${1#*:}; begun=${rest%%:*}; id=${rest#*:}',
  '  stat=$(cat "/proc/$pid/stat" 2>/dev/null) || return 1',
  '  set -- ${stat##*) }',
  '  [ "${20}" = "$begun" ] && grep -qsaF "' + AGENT_GROUP_ENV + '=$id" "/proc/$pid/environ"',
  '}',
  'sent=',
  'for one in "$@"; do same "$one" && kill -15 "$pid" 2>/dev/null && sent="$sent $one"; done',
  'for pass in 1 2 3 4 5 6; do',
  '  left=; for one in $sent; do same "$one" && left=1 && break; done',
  '  [ -n "$left" ] || break',
  '  sleep 0.5',
  'done',
  'for one in $sent; do same "$one" && kill -9 "$pid" 2>/dev/null; done',
  '[ -z "$left" ] || sleep 0.3',
  'for one in $sent; do same "$one" || echo ended; done',
  'exit 0',
].join('\n');

const END_MS = 30_000;

/**
 * End `chosen`, as they were shown to the person: what is no longer in the list by now stays. How many ended.
 */
export async function endLeftOvers(chosen: readonly LeftOver[], ended: ReadonlySet<string>): Promise<number> {
  const key = ({ pid, start, group }: LeftOver): string => `${pid}:${start}:${group}`;
  const wanted = new Set(chosen.map(key));
  const still = (await readLeftOvers(ended)).map(key).filter((one) => wanted.has(one));
  if (still.length === 0) return 0;
  const said = await runProcScript(END_SCRIPT, still, isSandboxed(currentSandboxFacts()), END_MS);
  return said.split('\n').filter((line) => line === 'ended').length;
}
