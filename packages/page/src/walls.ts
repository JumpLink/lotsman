/**
 * What is around a viewer on this computer, as `PageProcess` needs it: how to start one, whether its limit is there,
 * how it ended and what was missing. bubblewrap, or in a Flatpak Flatpak's own box. Never one instead of the other.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';

import { currentSandboxFacts, isSandboxed, outOfMemoryIn, ownUnit, which } from '@lotsman/core';

import {
  bwrapArgv,
  displaySocket,
  GJS,
  memoryLimitFrom,
  outerEnv,
  pageScopeArgv,
  viewerArgv,
  type Box,
  type PageScope,
} from './box.ts';
import {
  flatpakBoxArgv,
  flatpakEnv,
  guardArgv,
  isInFlatpak,
  parseGuardLine,
  type GuardLine,
} from './flatpak.ts';
import { instanceFrom } from './flatpak-info.ts';
import { PAGE_TASKS_MAX } from './limits.ts';
import { LineReader } from './lines.ts';
import type { PageProblem } from './outcome.ts';

type Env = Readonly<Record<string, string | undefined>>;

export interface Wall {
  readonly argv: readonly string[];
  readonly env: Record<string, string>;
  /** The scope everything of the page is in; `null` until it is known. */
  readonly unit: string | null;
  /** Whether the viewer that says it runs is under its limit, as the kernel has it. Only then it gets the page. */
  holds(pid: number | undefined, instance: string | undefined): Promise<boolean>;
  /** The process is gone: come back when nothing of the page is left. */
  over(): Promise<void>;
  /** After `over`. */
  ranOutOfMemory(): Promise<boolean>;
  /** Which part did not work. `null`: all do and the viewer had started, so it was the page. */
  missing(isReady: boolean): Promise<PageProblem | null>;
}

export interface WallOptions {
  readonly slice?: string;
  readonly memoryMax: number;
}

/** A name for a scope that nobody else has. */
export type UnitName = (what: 'page' | 'guard') => string;

/** What there is here, or what can be seen to be missing without starting anything. */
export function wallOrProblem(
  viewer: string,
  env: Env,
): PageProblem | ((options: WallOptions, unitName: UnitName) => Wall) {
  if (process.platform !== 'linux') return 'system';
  const display = displaySocket(env);
  const runtimeDir = env['XDG_RUNTIME_DIR'];
  if (!display || !runtimeDir || !existsSync(display)) return 'display';
  if (isSandboxed(currentSandboxFacts())) {
    if (!which('flatpak-spawn', { PATH: env['PATH'] })) return 'flatpak';
    if (!isInFlatpak(viewer) || !existsSync(viewer)) return 'viewer';
    return (options, unitName) => new FlatpakWall(viewer, env, options, unitName('guard'));
  }
  const bwrap = which('bwrap', { PATH: env['PATH'] });
  if (!bwrap) return 'bubblewrap';
  if (!which('systemd-run', { PATH: env['PATH'] })) return 'scope';
  if (!existsSync(viewer)) return 'viewer';
  const box: Box = { bwrap, display, runtimeDir, viewer: realpathSync(viewer), env };
  return (options, unitName) =>
    new BubblewrapWall(box, { unit: unitName('page'), owner: ownUnit(), ...options }, env);
}

class BubblewrapWall implements Wall {
  readonly argv: readonly string[];
  readonly env: Record<string, string>;
  readonly unit: string;
  readonly #box: Box;
  readonly #scope: PageScope & WallOptions;

  constructor(box: Box, scope: PageScope & WallOptions, env: Env) {
    this.argv = viewerArgv(box, scope);
    this.env = outerEnv(env);
    this.unit = scope.unit;
    this.#box = box;
    this.#scope = scope;
  }

  /** The limit of the group the process is in, which has to be the scope it was started in. */
  async holds(pid: number | undefined): Promise<boolean> {
    try {
      const group = /^0::(.*)$/m.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8'))?.[1] ?? '';
      if (!group.endsWith(`/${this.unit}`)) return false;
      const limit = memoryLimitFrom(readFileSync(`/sys/fs/cgroup${group}/memory.max`, 'utf8'));
      return limit !== null && limit <= this.#scope.memoryMax;
    } catch {
      return false;
    }
  }

  /** The process is bubblewrap itself, and the first in the box dies with it. */
  async over(): Promise<void> {}

  async ranOutOfMemory(): Promise<boolean> {
    return (await outOfMemoryIn(this.unit)) !== null;
  }

  /** The same command lines around a program that does nothing. */
  async missing(isReady: boolean): Promise<PageProblem | null> {
    const nothing = ['/usr/bin/true'];
    const around = (argv: readonly string[], end: string): Promise<boolean> =>
      works(
        pageScopeArgv(argv, { ...this.#scope, unit: this.unit.replace(/\.scope$/, `-${end}.scope`) }),
        this.env,
      );
    if (!(await around(nothing, 'scope'))) return 'scope';
    if (!(await around(bwrapArgv(this.#box, nothing), 'box'))) return 'box';
    if (!isReady) return 'viewer';
    // WebKit shuts its own processes in once more, and ends when it cannot. Ubuntu's AppArmor profile for bubblewrap
    // allows a box but none inside it. WebKit has a switch for that; a page without this wall is what we do not open.
    const inner = ['/usr/bin/bwrap', '--unshare-all', '--ro-bind', '/', '/', ...nothing];
    return (await around(bwrapArgv(this.#box, inner), 'inner')) ? null : 'box';
  }
}

/** For the helper on the host to find the scope and limit it. Measured: 30 ms. */
const LIMIT_MS = 5000;

/** For it to say how the page ended. It waits up to a second for systemd itself. */
const END_MS = 3000;

/** Flatpak's own box, `flatpak.ts`. All pages and agents have no limit together in there: `slice` is not used. */
class FlatpakWall implements Wall {
  readonly argv: readonly string[];
  readonly env: Record<string, string>;
  unit: string | null = null;
  readonly #outside: Env;
  readonly #limit: { readonly memoryMax: number; readonly tasksMax: number };
  readonly #guardUnit: string;
  #guard: Guard | null = null;
  #result: string | null = null;

  constructor(viewer: string, env: Env, { memoryMax }: WallOptions, guardUnit: string) {
    this.argv = flatpakBoxArgv([GJS, '-m', viewer], env);
    this.env = flatpakEnv(env);
    this.#outside = env;
    this.#limit = { memoryMax, tasksMax: PAGE_TASKS_MAX };
    this.#guardUnit = guardUnit;
  }

  async holds(_pid: number | undefined, instance: string | undefined): Promise<boolean> {
    // The viewer names the instance it is in. It is still ours alone then: there is no page in it yet.
    if (instance === undefined || instance === ownInstance()) return false;
    this.#guard = new Guard(guardArgv(instance, this.#limit, this.#guardUnit), this.env);
    const said = await this.#guard.says('limit', LIMIT_MS);
    if (!said) return false;
    this.unit = said.unit;
    const { memoryMax, swapMax, tasksMax } = said.limit;
    return memoryMax <= this.#limit.memoryMax && swapMax === 0 && tasksMax <= this.#limit.tasksMax;
  }

  async over(): Promise<void> {
    if (!this.#guard) return;
    this.#guard.finish();
    this.#result = (await this.#guard.says('result', END_MS))?.result ?? null;
  }

  async ranOutOfMemory(): Promise<boolean> {
    return this.#result === 'oom-kill';
  }

  async missing(isReady: boolean): Promise<PageProblem | null> {
    if (isReady) return null;
    const isBox = await works(flatpakBoxArgv(['/usr/bin/true'], this.#outside), this.env);
    return isBox ? 'viewer' : 'flatpak';
  }
}

/** The instance this app is, or `null` where nobody says. */
function ownInstance(): string | null {
  try {
    return instanceFrom(readFileSync('/.flatpak-info', 'utf8'));
  } catch {
    return null;
  }
}

/** The helper on the host, and the two lines it says. */
class Guard {
  readonly #child: ChildProcess;
  readonly #said: GuardLine[] = [];
  readonly #waiting = new Set<() => void>();
  #isGone = false;

  constructor(argv: readonly string[], env: Record<string, string>) {
    const [program, ...args] = argv;
    this.#child = spawn(program!, args, { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = new LineReader(1024);
    this.#child.stdout!.setEncoding('utf8');
    this.#child.stdout!.on('data', (chunk: string) => {
      for (const line of lines.feed(chunk)) {
        const said = parseGuardLine(line);
        if (said) this.#said.push(said);
      }
      this.#wake();
    });
    const gone = (): void => {
      this.#isGone = true;
      this.#wake();
    };
    this.#child.stdin!.on('error', () => {});
    this.#child.on('error', gone);
    // Not `exit`, which can overtake the last line.
    this.#child.on('close', gone);
  }

  /** Its line with `what`, or `null` when it ends or takes too long without one. */
  says<K extends 'limit' | 'result'>(
    what: K,
    withinMs: number,
  ): Promise<Extract<GuardLine, Record<K, unknown>> | null> {
    return new Promise((resolve) => {
      const look = (): void => {
        const found = this.#said.find((one) => what in one);
        if (found || this.#isGone) done(found ?? null);
      };
      const done = (found: GuardLine | null): void => {
        clearTimeout(timer);
        this.#waiting.delete(look);
        resolve(found as Extract<GuardLine, Record<K, unknown>> | null);
      };
      const timer = setTimeout(() => done(null), withinMs);
      this.#waiting.add(look);
      look();
    });
  }

  /** The page may go: whatever is left of it is killed. */
  finish(): void {
    this.#child.stdin!.end();
  }

  #wake(): void {
    for (const look of this.#waiting) look();
  }
}

/** How long one look for what is missing may take. */
const LOOK_MS = 5000;

/** Whether a command line does its work. Awaited: the host has a window to draw meanwhile. */
function works(argv: readonly string[], env: Record<string, string>): Promise<boolean> {
  return new Promise((resolve) => {
    const [program, ...args] = argv;
    const child = spawn(program!, args, { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(false);
    }, LOOK_MS);
    const done = (answer: boolean): void => {
      clearTimeout(timer);
      resolve(answer);
    };
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0));
  });
}
