/**
 * What holds the device's memory (ADR 0053): one snapshot by session and by program, and its main cause.
 * Pure: `look.ts` reads `/proc`, a test names the texts.
 *
 * **A program is a safe name and nothing else.** A command line can hold a key, a path a person's or a
 * customer's name. Both are read to find the name and dropped here; no snapshot, file, log or tool has them.
 */

import type { GroupMemory, MemoryReading } from './stages.ts';

const MIB = 1024 ** 2;

export interface ProgramMemory {
  readonly name: string;
  /** How many processes run it. */
  readonly count: number;
  readonly bytes: number;
  /** How many of them an agent started, by the id every agent hands down (ADR 0050). */
  readonly fromAgents: number;
  /**
   * How many of those belong to no agent that runs in this Lotsman: left over, or another Lotsman's. `null` when
   * whoever looked runs no agents and cannot tell.
   */
  readonly loose: number | null;
}

export interface SessionMemory {
  /** `null` for an agent whose session has no id yet. */
  readonly session: string | null;
  readonly agent: string;
  readonly bytes: number;
  /** Its agent does nothing right now, so it can be ended without losing work. */
  readonly idle: boolean;
}

export interface MemorySnapshot {
  readonly at: string;
  readonly total: number;
  readonly available: number;
  readonly swapUsed: number;
  readonly swapTotal: number;
  /** Shared memory, and files kept in memory (`tmpfs`, as `/tmp` often is). */
  readonly shared: number;
  /** What is in use beside the sessions, swap left out: other programs, and the kernel. */
  readonly outside: number;
  /** Largest first. */
  readonly sessions: readonly SessionMemory[];
  /** Largest first, `PROGRAMS_KEPT` at most. */
  readonly programs: readonly ProgramMemory[];
  /** What the programs that are not listed hold together. */
  readonly otherPrograms: number;
}

/** One process, already without its command line. */
export interface ProcessMemory {
  readonly pid: string;
  readonly name: string;
  readonly bytes: number;
  /** The agent group it was started in, or `null`. */
  readonly group: string | null;
}

export const PROGRAMS_KEPT = 12;
const SESSIONS_KEPT = 50;
const NAME_LENGTH = 40;

interface Interpreter {
  readonly name: RegExp;
  /** Options that take a value of their own, before the script. */
  readonly valued: readonly string[];
  /** Code on the command line, in a group of short options too: what follows is the code, not a script. */
  readonly code: RegExp;
}

const INTERPRETERS: readonly Interpreter[] = [
  {
    name: /^(node|nodejs|bun|deno|electron)$/,
    valued: [
      '-r',
      '--require',
      '--import',
      '--loader',
      '--experimental-loader',
      '-C',
      '--conditions',
      '--env-file',
    ],
    code: /^(-[A-Za-z0-9]*[ep]|--eval|--print)/,
  },
  {
    name: /^gjs(-console)?$/,
    valued: ['-I', '--include-path', '-C', '--coverage-prefix', '--coverage-output'],
    code: /^(-[A-Za-z0-9]*c|--command)/,
  },
  { name: /^(python|pypy)[\d.]*$/, valued: ['-W', '-X'], code: /^-[A-Za-z0-9]*c/ },
  {
    name: /^(sh|bash|dash|zsh|fish|ash)$/,
    valued: ['-o', '-O', '--rcfile', '--init-file'],
    code: /^(-[A-Za-z0-9]*c|--command)/,
  },
  { name: /^(perl|ruby)[\d.]*$/, valued: ['-I'], code: /^-[A-Za-z0-9]*[eE]/ },
];
/** What a path to a script does not have, and code or an address does. */
const NOT_A_PATH = /[\s'"`;&|$(){}<>=]|:\/\//;
const SCRIPT = /\.([cm]?[jt]s|py|sh|pl|rb)$/;
/** A script name that says nothing alone; its package does. */
const PLAIN_SCRIPT = /^(index|main|cli|bin|server|start|run|app|__main__)(\.\w+)*$/;

/** The package a script lies in; `@example/cli` says nothing without its scope either. */
function packageOf(script: string): string | null {
  const found = [...script.matchAll(/(?:^|\/)node_modules\/(?:@([^/]+)\/)?([^/]+)\//g)].at(-1);
  if (!found) return null;
  const [, scope, name] = found;
  return safeName(scope !== undefined && PLAIN_SCRIPT.test(name!) ? `${scope}-${name}` : name!);
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** A name that is only a name: no space, `=`, `@` or `:` that a value or an address would have. */
function safeName(name: string): string | null {
  const text = name.trim();
  return /^[\p{L}\p{N}_.][\p{L}\p{N}_.+-]*$/u.test(text) ? text.slice(0, NAME_LENGTH) : null;
}

/** The script an interpreter runs, or `null` when it runs none or it cannot be told for sure. */
function scriptOf(args: readonly string[], { valued, code }: Interpreter): string | null {
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (valued.includes(arg)) at += 1;
    else if (code.test(arg)) return null;
    else if (!arg.startsWith('-'))
      return !NOT_A_PATH.test(arg) && (arg.includes('/') || SCRIPT.test(arg)) ? arg : null;
  }
  return null;
}

/**
 * What to call a process: its executable, or the script an interpreter runs. `comm` is the kernel's short
 * name, used where the executable cannot be read (another user's) or is only a version number.
 */
export function programName(comm: string, exe: string | null, args: readonly string[]): string {
  const file = baseName((exe ?? '').replace(/ \(deleted\)$/, ''));
  const named = file !== '' && !/^v?[\d.]+$/.test(file) ? file : comm;
  const program = safeName(named) ?? safeName(comm.split(/[\s:/]/)[0] ?? '') ?? '?';
  const interpreter = INTERPRETERS.find((one) => one.name.test(program));
  const script = interpreter ? scriptOf(args.slice(1), interpreter) : null;
  if (script === null) return program;
  const name = safeName(baseName(script));
  if (name === null) return program;
  if (!PLAIN_SCRIPT.test(name)) return name;
  return packageOf(script) ?? name;
}

/** The processes from `PROCESS_SCRIPT`'s output (`look.ts`). A kernel thread has no memory of its own. */
export function processesFrom(output: string): ProcessMemory[] {
  const found = new Map<
    string,
    { comm: string; exe: string | null; args: string[]; group: string | null; bytes: number | null }
  >();
  const of = (pid: string) => {
    const known = found.get(pid) ?? { comm: '', exe: null, args: [], group: null, bytes: null };
    found.set(pid, known);
    return known;
  };
  for (const line of output.split('\n')) {
    const link = /\s\/proc\/(\d+)\/exe -> (.+)$/.exec(line);
    if (link) {
      of(link[1]!).exe = link[2]!;
      continue;
    }
    const part = /^\/proc\/(\d+)\/(status|environ|cmdline):(.*)$/s.exec(line);
    if (!part) continue;
    const one = of(part[1]!);
    const text = part[3]!;
    if (part[2] === 'environ') one.group = /=([0-9a-f-]+)$/.exec(text)?.[1] ?? null;
    else if (part[2] === 'cmdline') one.args = text.split('\0');
    else if (text.startsWith('Name:')) one.comm = text.slice(5).trim();
    else {
      const kib = /^(?:RssAnon|RssShmem|VmSwap):\s+(\d+) kB$/.exec(text)?.[1];
      if (kib !== undefined) one.bytes = (one.bytes ?? 0) + Number(kib) * 1024;
    }
  }
  return [...found].flatMap(([pid, { comm, exe, args, group, bytes }]) =>
    bytes === null ? [] : [{ pid, name: programName(comm, exe, args), bytes, group }],
  );
}

/** The proportional size of each process from `SHARE_SCRIPT`'s output: what it shares is split among them. */
export function sharesFrom(output: string): ReadonlyMap<string, number> {
  const sums = new Map<string, number>();
  for (const line of output.split('\n')) {
    const field = /^\/proc\/(\d+)\/smaps_rollup:(?:Pss_Anon|Pss_Shmem|SwapPss):\s+(\d+) kB$/.exec(line);
    if (field) sums.set(field[1]!, (sums.get(field[1]!) ?? 0) + Number(field[2]) * 1024);
  }
  return sums;
}

const bySize = (a: { readonly bytes: number }, b: { readonly bytes: number }): number => b.bytes - a.bytes;

/** The programs, largest first. `live` are the agent groups of this process; `null`: it runs none, so ask nobody. */
export function programsOf(
  processes: readonly ProcessMemory[],
  live: ReadonlySet<string> | null,
): readonly ProgramMemory[] {
  const programs = new Map<
    string,
    { name: string; count: number; bytes: number; fromAgents: number; loose: number }
  >();
  for (const { name, bytes, group } of processes) {
    const sum = programs.get(name) ?? { name, count: 0, bytes: 0, fromAgents: 0, loose: 0 };
    sum.count += 1;
    sum.bytes += bytes;
    if (group !== null) sum.fromAgents += 1;
    if (group !== null && live?.has(group) === false) sum.loose += 1;
    programs.set(name, sum);
  }
  return [...programs.values()].map((one) => (live ? one : { ...one, loose: null })).sort(bySize);
}

/** Only a program this large is worth asking for its proportional size. */
const WORTH_SHARING = 200 * MIB;
const SHARED_PROGRAMS = 5;
const SHARED_PROCESSES = 200;

/** The processes whose proportional size decides the order: those of the largest programs, largest first. */
export function worthSharing(processes: readonly ProcessMemory[]): readonly string[] {
  const largest = programsOf(processes, null)
    .filter(({ bytes }) => bytes >= WORTH_SHARING)
    .slice(0, SHARED_PROGRAMS);
  return largest
    .flatMap(({ name }) => processes.filter((one) => one.name === name).sort(bySize))
    .slice(0, SHARED_PROCESSES)
    .map(({ pid }) => pid);
}

/** The processes with the proportional size where there is one. */
export const withShares = (
  processes: readonly ProcessMemory[],
  shares: ReadonlyMap<string, number>,
): readonly ProcessMemory[] => processes.map((one) => ({ ...one, bytes: shares.get(one.pid) ?? one.bytes }));

export interface SnapshotParts {
  readonly at: string;
  readonly reading: MemoryReading;
  readonly meminfo: string;
  readonly sessions: readonly (Omit<SessionMemory, 'bytes'> & { readonly memory: GroupMemory })[];
  readonly programs: readonly ProgramMemory[];
}

export function snapshotOf({ at, reading, meminfo, sessions, programs }: SnapshotParts): MemorySnapshot {
  const field = (name: string): number =>
    Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(meminfo)?.[1] ?? 0) * 1024;
  return {
    at,
    total: reading.total,
    available: reading.available,
    swapUsed: Math.max(0, field('SwapTotal') - field('SwapFree')),
    swapTotal: field('SwapTotal'),
    shared: field('Shmem'),
    outside: Math.max(
      0,
      reading.total - reading.available - sessions.reduce((sum, { memory }) => sum + memory.resident, 0),
    ),
    sessions: sessions
      .map(({ session, agent, idle, memory }) => ({
        session,
        agent,
        idle,
        bytes: memory.resident + memory.swap,
      }))
      .sort(bySize)
      .slice(0, SESSIONS_KEPT),
    programs: programs.slice(0, PROGRAMS_KEPT),
    otherPrograms: programs.slice(PROGRAMS_KEPT).reduce((sum, { bytes }) => sum + bytes, 0),
  };
}

/** What uses the most, in the terms a person can act on. */
export type MemoryCause =
  | { readonly kind: 'program'; readonly name: string; readonly count: number; readonly bytes: number }
  | { readonly kind: 'session'; readonly session: string | null; readonly bytes: number }
  | { readonly kind: 'shared'; readonly bytes: number };

/** Below this share of the device's memory nothing stands out, and naming one thing would mislead. */
const STANDS_OUT = 0.1;

/**
 * The largest single thing. A session wins over the program that makes it large: it is what a person can
 * open or end. Many copies of a program over several sessions are larger than any one of them.
 */
export function mainCause(snapshot: MemorySnapshot): MemoryCause | null {
  const [session] = snapshot.sessions;
  const [program] = snapshot.programs;
  const all: MemoryCause[] = [
    ...(session ? [{ kind: 'session' as const, session: session.session, bytes: session.bytes }] : []),
    ...(program
      ? [{ kind: 'program' as const, name: program.name, count: program.count, bytes: program.bytes }]
      : []),
    { kind: 'shared', bytes: snapshot.shared },
  ];
  const largest = all.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  return largest.bytes >= snapshot.total * STANDS_OUT ? largest : null;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const size = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const list = (value: unknown): readonly Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(record) : [];

/** A snapshot from a file or the host's link, or `null`. A name is checked again: a file can be edited. */
export function parseMemorySnapshot(value: unknown): MemorySnapshot | null {
  const from = record(value);
  if (typeof from['at'] !== 'string' || size(from['total']) === 0) return null;
  return {
    at: from['at'],
    total: size(from['total']),
    available: size(from['available']),
    swapUsed: size(from['swapUsed']),
    swapTotal: size(from['swapTotal']),
    shared: size(from['shared']),
    outside: size(from['outside']),
    sessions: list(from['sessions'])
      .slice(0, SESSIONS_KEPT)
      .map((one) => ({
        session: typeof one['session'] === 'string' ? one['session'] : null,
        agent: safeName(String(one['agent'])) ?? '?',
        bytes: size(one['bytes']),
        idle: one['idle'] === true,
      })),
    programs: list(from['programs'])
      .slice(0, PROGRAMS_KEPT)
      .map((one) => ({
        name: safeName(String(one['name'])) ?? '?',
        count: size(one['count']),
        bytes: size(one['bytes']),
        fromAgents: size(one['fromAgents']),
        loose: one['loose'] === null ? null : size(one['loose']),
      })),
    otherPrograms: size(from['otherPrograms']),
  };
}

export function parseMemoryCause(value: unknown): MemoryCause | null {
  const from = record(value);
  const bytes = size(from['bytes']);
  if (bytes === 0) return null;
  if (from['kind'] === 'shared') return { kind: 'shared', bytes };
  if (from['kind'] === 'session')
    return {
      kind: 'session',
      session: typeof from['session'] === 'string' ? from['session'] : null,
      bytes,
    };
  if (from['kind'] !== 'program') return null;
  return { kind: 'program', name: safeName(String(from['name'])) ?? '?', count: size(from['count']), bytes };
}
