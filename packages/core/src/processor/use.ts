/**
 * Who uses the processor (ADR 0063), from what two small scripts print. Pure; `look.ts` runs them.
 *
 * **By unit, then whose the unit is.** A build is thousands of short processes, and a list of processes misses
 * them; the counter of their scope does not. A scope or a container that a session started is outside the
 * session's own scope, so its processes are followed to the agent's id. Where that finds none, or more than one,
 * the unit is named by its kind and nobody is blamed.
 */

import { AGENT_GROUP_ENV } from '../agents/agent-group.ts';
import type { SessionOfGroup } from '../memory/look.ts';

/** A name that says what a unit is, and cannot carry anything else. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,40}$/;

export type ProcessorUser = {
  /** How many threads it kept busy on average. */
  readonly threads: number;
} & (
  | { readonly kind: 'session'; readonly session: string | null }
  /** An agent's, and none that runs here: its session has ended, or it is another Lotsman's. */
  | { readonly kind: 'left' }
  | { readonly kind: 'container' }
  | { readonly kind: 'build' }
  | { readonly kind: 'program'; readonly name: string | null }
);

/** One look at every unit's counter: when (seconds), and microseconds by directory. */
interface UnitTimes {
  readonly at: number;
  readonly used: ReadonlyMap<string, number>;
}

function unitTimes(text: string): UnitTimes | null {
  const at = /^([\d.]+) [\d.]+$/m.exec(text)?.[1];
  if (at === undefined) return null;
  const used = new Map<string, number>();
  for (const line of text.split('\n')) {
    const found = /^(\/.*)\/cpu\.stat:usage_usec (\d+)$/.exec(line);
    if (found) used.set(found[1]!, Number(found[2]));
  }
  return { at: Number(at), used };
}

export interface UnitUse {
  readonly unit: string;
  readonly threads: number;
}

/** Below this it is not worth a line, and not worth asking whose it is. */
const WORTH_THREADS = 0.5;
const UNITS_ASKED = 12;

/** The busiest units from what `USE_SCRIPT` printed, the largest first. */
export function busyUnits(output: string): readonly UnitUse[] {
  const [first, second] = output.split(/^--\n/m).map(unitTimes);
  if (!first || !second || second.at <= first.at) return [];
  const micros = (second.at - first.at) * 1e6;
  return (
    [...second.used]
      // One that was not there before began in between: all it used, it used in this time.
      .map(([unit, used]) => ({ unit, threads: (used - (first.used.get(unit) ?? 0)) / micros }))
      .filter(({ threads }) => threads >= WORTH_THREADS)
      .sort((a, b) => b.threads - a.threads)
      .slice(0, UNITS_ASKED)
  );
}

/** The processes of the asked units, every process's parent, and the agent ids: what `OWNER_SCRIPT` printed. */
interface Processes {
  readonly inUnit: ReadonlyMap<string, readonly string[]>;
  readonly parent: ReadonlyMap<string, string>;
  readonly group: ReadonlyMap<string, string>;
}

const TAG = new RegExp(`^/proc/(\\d+)/environ:${AGENT_GROUP_ENV}=([0-9a-f-]+)$`);

function processesFrom(output: string): Processes {
  const inUnit = new Map<string, string[]>();
  const parent = new Map<string, string>();
  const group = new Map<string, string>();
  let current: string[] = [];
  for (const line of output.split('\n')) {
    if (line.startsWith('unit /')) inUnit.set(line.slice('unit '.length), (current = []));
    else if (/^\d+$/.test(line)) current.push(line);
    else {
      const up = /^\/proc\/(\d+)\/status:PPid:\s+(\d+)$/.exec(line);
      if (up) parent.set(up[1]!, up[2]!);
      const tag = TAG.exec(line);
      if (tag) group.set(tag[1]!, tag[2]!);
    }
  }
  return { inUnit, parent, group };
}

/** Longer chains than this are a mistake in what was read, not a family. */
const MAX_PARENTS = 64;

function groupOf(pid: string, { parent, group }: Processes): string | null {
  let at: string | undefined = pid;
  for (let step = 0; at !== undefined && step < MAX_PARENTS; step++) {
    const found = group.get(at);
    if (found !== undefined) return found;
    at = parent.get(at);
  }
  return null;
}

/** The agent id a unit belongs to, or `null` when its processes do not agree on one. */
function ownerOf(unit: string, processes: Processes): string | null {
  // One that ended between the two reads has no parent any more and says nothing.
  const pids = (processes.inUnit.get(unit) ?? []).filter((pid) => processes.parent.has(pid));
  const groups = new Set(pids.map((pid) => groupOf(pid, processes)));
  // An agent's own scope holds only what it started, also a process that lost its parent and its environment.
  if (/\/lotsman-agent-[^/]*\.scope$/.test(unit)) groups.delete(null);
  const [only] = groups;
  return groups.size === 1 ? only! : null;
}

/** `app-gnome-org.example.App-1234.scope` and `example.service` are named after their program. */
function programOf(unit: string): string | null {
  const base = unit.slice(unit.lastIndexOf('/') + 1).replace(/\.(scope|service)$/, '');
  const parts = base.replace(/@.*$/, '').split('-');
  // systemd writes a dash inside a name as `\x2d`, so the dashes left are between the parts.
  const scope = unit.endsWith('.scope');
  const name = parts[0] === 'app' && parts.length > 1 ? parts.at(scope ? -2 : -1)! : scope ? '' : base;
  const plain = name.replaceAll('\\x2d', '-').replace(/@.*$/, '');
  return SAFE_NAME.test(plain) && plain !== 'app' ? plain : null;
}

type WithoutThreads<T> = T extends unknown ? Omit<T, 'threads'> : never;

function nameOf(
  unit: string,
  owner: string | null,
  sessions: ReadonlyMap<string, string | null>,
): WithoutThreads<ProcessorUser> {
  if (owner !== null) {
    const session = sessions.get(owner);
    return session === undefined ? { kind: 'left' } : { kind: 'session', session };
  }
  const base = unit.slice(unit.lastIndexOf('/') + 1);
  if (/^(libpod|docker|crio|cri-containerd|buildah)-/.test(base)) return { kind: 'container' };
  if (base.startsWith('run-')) return { kind: 'build' };
  return { kind: 'program', name: programOf(unit) };
}

const USERS_KEPT = 5;

/** Whose the busy units are. Several of one session, or of one program, count together. */
export function processorUsers(
  units: readonly UnitUse[],
  owners: string,
  agents: readonly Pick<SessionOfGroup, 'group' | 'session'>[],
): readonly ProcessorUser[] {
  const processes = processesFrom(owners);
  const sessions = new Map(agents.map(({ group, session }) => [group, session]));
  const users = new Map<string, ProcessorUser>();
  for (const { unit, threads } of units) {
    const owner = ownerOf(unit, processes);
    const name = nameOf(unit, owner, sessions);
    // Two sessions without an id yet are two; two containers are named by one line all the same.
    const key = JSON.stringify(name.kind === 'session' && name.session === null ? [name, owner] : name);
    users.set(key, { ...name, threads: (users.get(key)?.threads ?? 0) + threads } as ProcessorUser);
  }
  return [...users.values()].sort((a, b) => b.threads - a.threads).slice(0, USERS_KEPT);
}
