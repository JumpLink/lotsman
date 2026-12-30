/**
 * An agent in a systemd user scope of its own, with everything it starts (ADR 0047).
 *
 * **`systemd-run --scope` is not a parent.** It registers its own pid as the scope and then `exec`s the
 * program, so the agent keeps the pid, the pipes and the process group `StdioChannel` made. A signal to the
 * group reaches the agent exactly as without a scope.
 *
 * **No scope is not an error.** Without a user manager, or with one too old for a property, the same shell
 * line starts the program plainly. In a Flatpak, and off Linux, nothing is wrapped at all.
 */

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import type { GroupLimit, SessionLimits } from './session-limits.ts';
import type { AgentCommand } from './stdio.ts';

/** Where the scopes of this process go. Set once by the app; a host that sets nothing gets no scopes. */
export interface ScopeSettings {
  /** The slice that holds every session, for example `app-lotsman.slice`. */
  readonly slice: string;
  readonly limits: SessionLimits;
}

export interface AgentScope extends ScopeSettings {
  readonly unit: string;
  /** The unit this process runs in: when it ends, for whatever reason, the scope is stopped with it. */
  readonly owner: string | null;
}

/**
 * All agents together against the window, `listen` and other apps, which have 100 or more. It takes nothing
 * from an agent while the processor has time left; it only decides who waits when it has none.
 */
const AGENTS_CPU_WEIGHT = 50;

let settings: ScopeSettings | null = null;
let started = 0;

/** Set once by the app at start; `openAgent` puts every agent in a scope from then on. */
export function setSessionScopes(next: ScopeSettings | null): void {
  settings = next;
}

/** A scope for the next agent, or `null` when this process uses none. */
export function nextAgentScope(from: ScopeSettings | null = settings): AgentScope | null {
  if (!from) return null;
  started += 1;
  const unit = `lotsman-agent-${process.pid}-${Date.now().toString(36)}-${started}.scope`;
  return { ...from, unit, owner: ownUnit() };
}

/** The user unit this process runs in, or `null`: what a scope can be bound to. */
export function ownUnit(): string | null {
  try {
    return userUnitFrom(readFileSync('/proc/self/cgroup', 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The user unit in the text of `/proc/<pid>/cgroup`, or `null`. Only one below `user@<uid>.service`: the
 * user manager cannot depend on a login session's scope, which belongs to the system manager.
 */
export function userUnitFrom(cgroup: string): string | null {
  const path = /^0::(.*)$/m.exec(cgroup)?.[1] ?? '';
  const below = /\/user@\d+\.service\/(.*)$/.exec(path)?.[1];
  if (below === undefined) return null;
  return (
    below
      .split('/')
      .filter((part) => /\.(service|scope)$/.test(part))
      .at(-1) ?? null
  );
}

const quote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * A `sh -c` script that runs `"$@"` in a transient user scope, or plainly where that does not work. **The
 * one probe for it**: `systemd-run` on the PATH says nothing about a user manager to talk to, so an empty
 * scope with the same flags is tried first. `unit` is left out of the try, which would take the name.
 */
export function scopeOrPlain(flags: readonly string[], unit?: string): string {
  const run = ['systemd-run --user --scope --quiet', ...flags.map(quote)].join(' ');
  const named = unit === undefined ? run : `${run} ${quote(`--unit=${unit}`)}`;
  return `if ${run} -- true </dev/null >/dev/null 2>&1; then exec ${named} -- "$@"; fi; exec "$@"`;
}

/** One group with limits, and what it ends with. */
export interface LimitedScope {
  readonly unit: string;
  readonly description: string;
  readonly limit: GroupLimit & { readonly memoryHigh?: number };
  /** Absent: where the user manager puts a scope by itself. */
  readonly slice?: string;
  readonly owner: string | null;
}

function scopeFlags(scope: Omit<LimitedScope, 'unit'>): string[] {
  const { limit } = scope;
  // systemd unescapes a dependency's name once, and a desktop app's unit is full of `\x2d`.
  const owner = scope.owner?.replaceAll('\\', '\\\\');
  const properties = [
    ...(limit.memoryHigh === undefined ? [] : [`MemoryHigh=${limit.memoryHigh}`]),
    `MemoryMax=${limit.memoryMax}`,
    `MemorySwapMax=${limit.swapMax}`,
    `TasksMax=${limit.tasksMax}`,
    // The whole group at once: the kernel would otherwise take the largest process, often the agent, and
    // leave what it started running. It is also what makes systemd keep the reason (`Result=oom-kill`).
    'OOMPolicy=kill',
    'TimeoutStopSec=5s',
    // Both are needed. `BindsTo` covers a crash; on `systemctl restart` it leaves the scope running
    // (measured), and `StopPropagatedFrom` covers that.
    ...(owner ? [`BindsTo=${owner}`, `StopPropagatedFrom=${owner}`] : []),
  ];
  return [
    ...(scope.slice === undefined ? [] : [`--slice=${scope.slice}`]),
    `--description=${scope.description}`,
    // Otherwise a `$` in the agent's own arguments is replaced (measured on 262). Needs systemd 254.
    '--expand-environment=no',
    ...properties.map((property) => `--property=${property}`),
  ];
}

/**
 * `argv` in `scope`, or not at all: without a user manager `systemd-run` fails and nothing has started. For what must
 * not run without its limit (a page, ADR 0066); an agent goes through `scopedCommand`, which falls back.
 */
export function strictScopeArgv(argv: readonly string[], scope: LimitedScope): string[] {
  const flags = [...scopeFlags(scope), `--unit=${scope.unit}`];
  return ['systemd-run', '--user', '--scope', '--quiet', ...flags, '--', ...argv];
}

/** `command`, started in `scope`. The same directory and environment; only the program line changes. */
export function scopedCommand(command: AgentCommand, scope: AgentScope): AgentCommand {
  const { all } = scope.limits;
  const slice = [
    'systemctl --user set-property --runtime',
    quote(scope.slice),
    `MemoryMax=${all.memoryMax}`,
    `MemorySwapMax=${all.swapMax}`,
    `TasksMax=${all.tasksMax}`,
    `CPUWeight=${AGENTS_CPU_WEIGHT}`,
    '</dev/null >/dev/null 2>&1',
  ].join(' ');
  const flags = scopeFlags({ ...scope, description: 'Lotsman agent', limit: scope.limits.session });
  const script = `${slice}; ${scopeOrPlain(flags, scope.unit)}`;
  return { ...command, program: 'sh', args: ['-c', script, 'sh', command.program, ...command.args] };
}

/** Whether agents really get a scope here: a scoped command is run, and says which group it is in. */
export function scopesWork(from: ScopeSettings): boolean {
  const scope = nextAgentScope(from);
  if (!scope) return false;
  const look = { id: 'look', title: 'look', program: 'cat', args: ['/proc/self/cgroup'] };
  const { program, args } = scopedCommand(look, scope);
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 5000 });
  return (result.stdout ?? '').includes(scope.unit);
}

export interface ScopeEnd {
  /** The scope is over; until then the answer is not final. */
  readonly over: boolean;
  readonly outOfMemory: boolean;
  /** The most memory it used, when systemd knows it. */
  readonly peakBytes: number | null;
}

/** What `systemctl show` says about a scope that ended. Reads the properties, never a log line. */
export function parseScopeEnd(shown: string): ScopeEnd {
  const value = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(shown)?.[1] ?? '';
  const state = value('ActiveState');
  const peak = value('MemoryPeak');
  return {
    over: state === 'failed' || state === 'inactive',
    outOfMemory: value('Result') === 'oom-kill',
    peakBytes: /^\d+$/.test(peak) ? Number(peak) : null,
  };
}

const END_LOOKS = 10;
const END_LOOK_MS = 100;

/**
 * Whether `unit` was ended because memory ran out, and at how much; `null` for any other end. Looks a few
 * times: the agent's exit can reach us before systemd has read the kernel's event.
 */
export async function outOfMemoryIn(unit: string): Promise<{ readonly peakBytes: number | null } | null> {
  for (let look = 0; look < END_LOOKS; look++) {
    const shown = await systemctl(['show', unit, '--property=ActiveState,Result,MemoryPeak']);
    if (shown === null) return null;
    const end = parseScopeEnd(shown);
    if (end.outOfMemory) {
      // A failed scope stays listed until somebody has read why; that has happened now.
      void systemctl(['reset-failed', unit]);
      return { peakBytes: end.peakBytes };
    }
    if (end.over) return null;
    await new Promise((resolve) => setTimeout(resolve, END_LOOK_MS));
  }
  return null;
}

/** `systemctl --user …`, its output, or `null` when it could not answer. */
function systemctl(args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn('systemctl', ['--user', ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? stdout : null));
  });
}
