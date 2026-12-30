/**
 * The caller's side of a page: start a viewer in its box, hand it the page, hear what it says, know why it ended. No
 * `gi://`: `node:child_process` runs on GJS and on Node.
 *
 * **Fail closed.** A viewer gets the page only after it runs and after its limit has been read back from the kernel.
 * Whatever is missing ends in `{ why: 'no-page', problem }`; there is no second, weaker try.
 *
 * **Nothing here waits for the page.** Lines are bounded in length and in number, writing does not block, and the end
 * is a SIGKILL: a page has nothing to save, and one that hangs does not listen.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';

import { currentSandboxFacts, isSandboxed, memTotalFrom, outOfMemoryIn, ownUnit, which } from '@lotsman/core';

import {
  bwrapArgv,
  displaySocket,
  memoryLimitFrom,
  outerEnv,
  pageScopeArgv,
  viewerArgv,
  type Box,
  type PageScope,
} from './box.ts';
import { barText, LINE_MAX_CHARS, pageMemoryMax, sizeProblem } from './limits.ts';
import { Allowance, LineReader } from './lines.ts';
import type { PageEnd, PageProblem } from './outcome.ts';
import {
  messageLine,
  pageWish,
  parseFromViewer,
  type FromViewer,
  type OpenRequest,
  type PageWish,
  type Refusal,
  type Theme,
} from './protocol.ts';

/** What happens while a page is open. A wish is a report: nothing has been done about it. */
export type PageReport =
  | { readonly kind: 'shown' }
  | { readonly kind: 'loaded' }
  /** What the compositor calls the page's window: a parent for a window of the host's own. */
  | { readonly kind: 'window'; readonly handle: string }
  | PageWish
  /** Anything else the page said, as it is. */
  | { readonly kind: 'data'; readonly data: unknown }
  | { readonly kind: 'refused'; readonly what: Refusal; readonly address?: string };

export interface PageOptions {
  /** The built viewer: the bundle of `@lotsman/page/viewer`. */
  readonly viewer: string;
  readonly page: OpenRequest;
  /** Where the limits of all pages and agents together are, for example `app-lotsman.slice`. */
  readonly slice?: string;
  /** Less memory than `pageMemoryMax` allows here, in bytes. */
  readonly memoryMax?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly onReport?: (report: PageReport) => void;
}

/** A page that has not loaded by then never will. A cold start on a slow phone is a few seconds. */
const START_MS = 30_000;

/** How long the last line may take after the process has gone. */
const LAST_LINE_MS = 1000;

/** What a viewer may say at once, and per second after that. It keeps its page far below this by itself. */
const LINES_AT_ONCE = 1000;
const LINES_PER_SECOND = 200;
const CHARS_AT_ONCE = 32 * 1024 ** 2;
const CHARS_PER_SECOND = 4 * 1024 ** 2;

/** Waiting for a viewer that does not read. A page is at most a third of it, however it is written. */
const UNREAD_MAX_BYTES = 40 * 1024 ** 2;

let count = 0;

/** Open one page. Never throws: what is missing is the `ended` of what comes back. */
export function openPage(options: PageOptions): PageProcess {
  return new PageProcess(options);
}

/**
 * What can be seen to be missing here without starting anything, or `null`. Cheap: a few looks at files. `null` is no
 * promise: whether user namespaces, the scope and WebKitGTK work shows only when a page is opened.
 */
export function missingHere(
  viewer: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): PageProblem | null {
  const box = boxOrProblem(viewer, env);
  return typeof box === 'string' ? box : null;
}

function boxOrProblem(viewer: string, env: Readonly<Record<string, string | undefined>>): Box | PageProblem {
  if (process.platform !== 'linux' || isSandboxed(currentSandboxFacts())) return 'system';
  const display = displaySocket(env);
  const runtimeDir = env['XDG_RUNTIME_DIR'];
  if (!display || !runtimeDir || !existsSync(display)) return 'display';
  const bwrap = which('bwrap', { PATH: env['PATH'] });
  if (!bwrap) return 'bubblewrap';
  if (!which('systemd-run', { PATH: env['PATH'] })) return 'scope';
  if (!existsSync(viewer)) return 'viewer';
  return { bwrap, display, runtimeDir, viewer: realpathSync(viewer), env };
}

export class PageProcess {
  /** Settles once, when nothing of the page is left. */
  readonly ended: Promise<PageEnd>;
  /** The scope everything of the page is in, or `null` when nothing was started. */
  readonly unit: string | null;
  #child: ChildProcessWithoutNullStreams | null = null;
  #end: PageEnd | null = null;
  /** Decided before the process was gone: this is the reason, whatever its exit looks like. */
  #because: PageEnd | null = null;
  #settle!: (end: PageEnd) => void;
  #opened = false;
  readonly #waiting: string[] = [];
  readonly #pongs = new Set<(who: 'viewer' | 'page') => void>();
  readonly #options: PageOptions;

  constructor(options: PageOptions) {
    this.#options = options;
    this.ended = new Promise((resolve) => (this.#settle = resolve));
    const box = sizeProblem(options.page.html) ?? boxOrProblem(options.viewer, options.env ?? process.env);
    if (typeof box === 'string') {
      this.unit = null;
      this.#finish({ why: 'no-page', problem: box });
      return;
    }
    count += 1;
    this.unit = `lotsman-page-${process.pid}-${Date.now().toString(36)}-${count}.scope`;
    this.#start(box, {
      unit: this.unit,
      owner: ownUnit(),
      ...(options.slice === undefined ? {} : { slice: options.slice }),
      memoryMax: Math.min(options.memoryMax ?? Infinity, memoryMaxHere()),
    });
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  /** Hand the page a message, any JSON up to 64 KB. `false`: too long, no JSON, or the page is gone. */
  send(message: unknown): boolean {
    const line = messageLine(message);
    return line !== null && this.#write(line);
  }

  setTheme(theme: Theme): void {
    this.#write(`${JSON.stringify({ theme })}\n`);
  }

  /** Whether the viewer, or the page in it, answers within `withinMs`. */
  answers(who: 'viewer' | 'page', withinMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (answer: boolean): void => {
        clearTimeout(timer);
        this.#pongs.delete(heard);
        resolve(answer);
      };
      const heard = (from: 'viewer' | 'page'): void => {
        if (from === who) done(true);
      };
      const timer = setTimeout(() => done(false), withinMs);
      this.#pongs.add(heard);
      if (!this.#write(`${JSON.stringify({ ping: who })}\n`)) done(false);
    });
  }

  /** End the page now. */
  close(): void {
    this.#stop({ why: 'stopped' });
  }

  #start(box: Box, scope: LimitedScope): void {
    const env = this.#options.env ?? process.env;
    const [program, ...args] = viewerArgv(box, scope);
    const child = spawn(program!, args, { stdio: ['pipe', 'pipe', 'pipe'], env: outerEnv(env) });
    this.#child = child;
    const lines = new LineReader(LINE_MAX_CHARS);
    const allowedLines = new Allowance(LINES_AT_ONCE, LINES_PER_SECOND);
    const allowedChars = new Allowance(CHARS_AT_ONCE, CHARS_PER_SECOND);
    let isReady = false;
    let isLoaded = false;
    let isWebKitMissing = false;
    const late = setTimeout(() => this.#stop({ why: 'no-page', problem: 'viewer' }), START_MS);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.#because) return;
      if (!allowedChars.take(chunk.length, Date.now())) return this.#stop({ why: 'flood' });
      for (const line of lines.feed(chunk)) {
        if (!allowedLines.take(1, Date.now())) return this.#stop({ why: 'flood' });
        const said = parseFromViewer(line);
        if (!said) continue;
        if (said.event === 'unavailable') isWebKitMissing = true;
        else if (said.event !== 'ready') {
          if (said.event === 'loaded') {
            isLoaded = true;
            clearTimeout(late);
          }
          this.#hear(said);
        } else if (!isReady) {
          isReady = true;
          this.#handOver(scope);
        }
        if (this.#because) return;
      }
    });
    // Read, so that a full pipe holds nobody up, and not kept: it may be the page's words.
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {});

    let isOver = false;
    const over = (): void => {
      if (isOver) return;
      isOver = true;
      clearTimeout(late);
      void this.#reason(box, scope, { isReady, isLoaded, isWebKitMissing }).then((end) => this.#finish(end));
    };
    // Its last line says why it ended, and on GJS the exit can overtake it. So both have to be there; the pipe closes
    // with the last process in the box, and if it does not, it is not waited for long.
    let isGone = false;
    let isRead = false;
    const read = (): void => {
      isRead = true;
      if (isGone) over();
    };
    child.stdout.on('end', read);
    child.stdout.on('close', read);
    child.on('error', over);
    child.on('exit', () => {
      isGone = true;
      if (isRead) over();
      else setTimeout(over, LAST_LINE_MS);
    });
  }

  /** The viewer runs. Is it under the limit it was started with? Then it gets the page. */
  #handOver(scope: LimitedScope): void {
    const limit = limitOf(this.pid, scope.unit);
    if (limit === null || limit > scope.memoryMax) return this.#stop({ why: 'no-page', problem: 'scope' });
    this.#opened = true;
    // Cut here, not refused there: a viewer drops a line that is not in order, without a word.
    const { page } = this.#options;
    const open: OpenRequest = { ...page, title: barText(page.title), madeBy: barText(page.madeBy) };
    this.#write(`${JSON.stringify({ open })}\n`);
    for (const line of this.#waiting.splice(0)) this.#write(line);
  }

  #hear(said: Exclude<FromViewer, { event: 'ready' | 'unavailable' }>): void {
    const report = (one: PageReport): void => this.#options.onReport?.(one);
    switch (said.event) {
      case 'shown':
      case 'loaded':
        return report({ kind: said.event });
      case 'window':
        return report({ kind: 'window', handle: said.handle });
      case 'closed':
        // It ends by itself; if it does not, it is ended.
        return this.#stop({ why: 'closed' });
      case 'page-ended':
        return this.#stop({ why: said.why });
      case 'pong':
        for (const heard of this.#pongs) heard(said.who);
        return;
      case 'link':
        return report({ kind: 'link', address: said.address });
      case 'refused':
        return report({
          kind: 'refused',
          what: said.what,
          ...(said.address === undefined ? {} : { address: said.address }),
        });
      case 'message':
        return report(pageWish(said.data) ?? { kind: 'data', data: said.data });
    }
  }

  /** `false` when nobody is there any more. Before the page is handed over, the line waits. */
  #write(line: string): boolean {
    if (this.#end || this.#because || !this.#child) return false;
    if (!this.#opened) this.#waiting.push(line);
    else if (this.#child.stdin.writableLength > UNREAD_MAX_BYTES) return false;
    else this.#child.stdin.write(line);
    return true;
  }

  #stop(because: PageEnd): void {
    if (this.#end || this.#because || !this.#child) return;
    this.#because = because;
    this.#child.kill('SIGKILL');
  }

  /** Why the process is gone. What was missing is looked for only now: a page that opens pays nothing for it. */
  async #reason(
    box: Box,
    scope: PageScope,
    seen: { readonly isReady: boolean; readonly isLoaded: boolean; readonly isWebKitMissing: boolean },
  ): Promise<PageEnd> {
    const { isReady, isLoaded, isWebKitMissing } = seen;
    if (this.#because) return this.#because;
    if (isWebKitMissing) return { why: 'no-page', problem: 'webkit' };
    if (await outOfMemoryIn(scope.unit)) return { why: 'memory' };
    const problem = isLoaded
      ? null
      : await startProblem(box, scope, this.#options.env ?? process.env, isReady);
    return problem ? { why: 'no-page', problem } : { why: 'crashed' };
  }

  #finish(end: PageEnd): void {
    if (this.#end) return;
    this.#end = end;
    this.#settle(end);
  }
}

type LimitedScope = PageScope & { readonly memoryMax: number };

/** What one page may use on this device. Where the kernel does not say what it has, the least. */
function memoryMaxHere(): number {
  let total: number | null = null;
  try {
    total = memTotalFrom(readFileSync('/proc/meminfo', 'utf8'));
  } catch {
    // Not Linux, where no page opens anyway.
  }
  return pageMemoryMax(total ?? 0);
}

/** The memory limit of the scope `pid` runs in, as the kernel has it; `null` when it is not `unit`, or has none. */
function limitOf(pid: number | undefined, unit: string): number | null {
  try {
    const group = /^0::(.*)$/m.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8'))?.[1] ?? '';
    if (!group.endsWith(`/${unit}`)) return null;
    return memoryLimitFrom(readFileSync(`/sys/fs/cgroup${group}/memory.max`, 'utf8'));
  } catch {
    return null;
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

/**
 * Which part of the box did not work: the same command lines around a program that does nothing. `null`: all of it
 * works and the viewer had started, so it was the page.
 */
async function startProblem(
  box: Box,
  scope: PageScope,
  env: Readonly<Record<string, string | undefined>>,
  isReady: boolean,
): Promise<PageProblem | null> {
  const nothing = ['/usr/bin/true'];
  const around = (argv: readonly string[], end: string): Promise<boolean> =>
    works(
      pageScopeArgv(argv, { ...scope, unit: scope.unit.replace(/\.scope$/, `-${end}.scope`) }),
      outerEnv(env),
    );
  if (!(await around(nothing, 'scope'))) return 'scope';
  if (!(await around(bwrapArgv(box, nothing), 'box'))) return 'box';
  if (!isReady) return 'viewer';
  // WebKit shuts its own processes in once more, and ends when it cannot. Ubuntu's AppArmor profile for bubblewrap
  // allows a box but none inside it. WebKit has a switch for that; a page without this wall is what we do not open.
  const inner = ['/usr/bin/bwrap', '--unshare-all', '--ro-bind', '/', '/', ...nothing];
  return (await around(bwrapArgv(box, inner), 'inner')) ? null : 'box';
}
