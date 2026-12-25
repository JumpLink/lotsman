/**
 * Read who uses the processor (ADR 0063), in processes of their own so the main loop never waits. Two reads of a
 * counter per unit (142 units in 12 ms, measured), and then whose the busiest are.
 */

import { AGENT_GROUP_ENV, runProcScript } from '../agents/agent-group.ts';
import { currentSandboxFacts, isSandboxed } from '../agents/sandbox.ts';
import type { SessionOfGroup } from '../memory/look.ts';
import { busyUnits, processorUsers, type ProcessorUser } from './use.ts';

/**
 * `$1` is how long to wait in between. The topmost scopes and services: what is below one is in its counter. Only
 * the user manager is looked into, because every program of the person is below it.
 */
export const USE_SCRIPT = `
look() {
  cat /proc/uptime
  find /sys/fs/cgroup -type d \\( -name '*.scope' -o -name '*.service' -o -name 'libpod-*' \\) \\
    ! -name 'user@*.service' -prune -print 2>/dev/null |
    sed 's|$|/cpu.stat|' | tr '\\n' '\\0' | xargs -0 grep -sH '^usage_usec '
}
look; echo --; sleep "$1"; look; exit 0`;

/** The arguments are the units. A container's processes are one level below its scope. */
export const OWNER_SCRIPT = [
  'for unit in "$@"; do',
  '  printf "unit %s\\n" "$unit"',
  '  find "$unit" -name cgroup.procs -exec cat {} + 2>/dev/null',
  'done',
  `grep -sHaoE '${AGENT_GROUP_ENV}=[0-9a-f-]+' /proc/[0-9]*/environ`,
  "grep -sH '^PPid:' /proc/[0-9]*/status",
  'exit 0',
].join('\n');

/** What uses the most over `seconds`, the largest first; none where there are no cgroups to read. */
export async function lookAtProcessor(
  seconds: number,
  agents: () => readonly Pick<SessionOfGroup, 'group' | 'session'>[] | Promise<readonly SessionOfGroup[]>,
): Promise<readonly ProcessorUser[]> {
  const onHost = isSandboxed(currentSandboxFacts());
  const units = busyUnits(
    await runProcScript(USE_SCRIPT, [String(seconds)], onHost, seconds * 1000 + 10_000),
  );
  if (units.length === 0) return [];
  const owners = await runProcScript(
    OWNER_SCRIPT,
    units.map(({ unit }) => unit),
    onHost,
  );
  return processorUsers(units, owners, await agents());
}
