/**
 * A child process as an ACP `Transport`.
 *
 * **The specifier in the imports below is the whole point of this file's existence.**
 *
 * In a gjsify project you import `node:child_process` — *not* `@gjsify/child_process`. Measured
 * twice, and both failures were the same error wearing two costumes: under Node,
 * `ERR_UNSUPPORTED_ESM_URL_SCHEME: gi:`, because the gjsify package resolves to a `gi://` module;
 * under GJS, `Module not found`, because the package is not there at all. The bundler is the
 * resolution path — `gjsify build` then `gjsify run` — and a **module** specifier is what it
 * resolves.
 *
 * This is *not* a gjsify bug. `@gjsify/child_process` carries `runtimes.node: "none"`, because
 * there is nothing to port under Node; and its `test.node.mjs` (48 KB) is a parity suite against
 * the real `node:child_process`, not a Node port. Writing `@gjsify/child_process` here would
 * *look* like using the project's own runtime library and would break the Node half of the test run.
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants } from 'node:fs';

import { channelTransport, type RawChannel, type Transport } from '@lotsman/acp/transport';

import { AGENT_GROUP_ENV, newAgentGroupId } from './agent-group.ts';
import { prepareIsolation } from './isolation.ts';
import { outOfMemoryIn, scopedCommand, type AgentScope } from './scope.ts';
import { memoryText } from './session-limits.ts';
import {
  currentSandboxFacts,
  FLATPAK_SPAWN,
  hostProbeArgv,
  toHostCommand,
  type SandboxFacts,
} from './sandbox.ts';

/** How an agent process is started. A launcher is a *program*, not a permission. */
export interface AgentCommand {
  /** The adapter id, e.g. `opencode`. What a session record stores as `agent`. */
  readonly id: string;
  /** Which of the agent's further accounts it runs on (`onAccount`). Absent: the agent's own login. */
  readonly account?: string;
  /** What a human sees in `lotsman agents`. */
  readonly title: string;
  /** The binary, resolved on PATH. */
  readonly program: string;
  readonly args: string[];
  /**
   * The working directory the *process* starts in. This is not the session's scope: that goes in
   * `session/new`'s `cwd` and is stored in the session record. Kept separate because the two mean
   * different things and conflating them is how an agent ends up able to read a directory nobody
   * meant to offer it.
   */
  readonly cwd?: string;
  /**
   * Extra environment for the agent. Never credentials — lotsman has nowhere safe to put them in
   * Scheibe 1, and a token in here would land in a session record's process listing.
   */
  readonly env?: Record<string, string>;
  /**
   * This is the copy shipped inside the build, under `/app/extra`. It runs where lotsman runs — the
   * sandbox — so `toHostCommand` leaves it alone: the host cannot see that path.
   */
  readonly bundled?: true;
}

export interface StdioChannelOptions {
  command: AgentCommand;
  /** Lines the agent writes to stderr. ACP says stderr is for logs; lotsman never parses it. */
  /** One line at a time, from the agent's stderr. Delivered, never interpreted. */
  onStderr?: (line: string) => void;
  /** How long the process gets between `SIGTERM` and `SIGKILL`. */
  killGraceMs?: number;
  /**
   * The sandbox facts to decide with. Defaults to the real ones; a test injects them so the
   * sandboxed path can be exercised on a machine that is not a Flatpak. It is a seam for exactly
   * one decision — `toHostCommand` — and it cannot make the spawn itself succeed, because
   * `flatpak-spawn` only exists inside a Flatpak.
   */
  sandboxFacts?: SandboxFacts;
  /** Start it in a group of its own with a memory limit (`scope.ts`). Absent: beside lotsman, as ever. */
  scope?: AgentScope | null;
}

const DEFAULT_KILL_GRACE_MS = 2000;

/**
 * The largest piece handed to stdin in one `write`, and it is one pipe page on purpose.
 *
 * `stdin.write` already queues: what the pipe cannot take yet waits in the stream's buffer, in
 * order, so nothing is dropped and the review's "await `drain`" would only move that queue here.
 * The real failure was on GJS, where the stream's async write is a poll-then-`write()` on a
 * *blocking* fd: poll says "writable" when one page is free, and a larger write then blocks the
 * main loop until the agent reads it all. An agent that answers while it reads (every ACP agent)
 * fills our stdout pipe meanwhile, which nobody can drain from a blocked loop — measured as a frozen
 * gjs at 256 KB through `cat`. A write of at most a page always fits once poll said yes.
 */
const STDIN_CHUNK_BYTES = 4096;

/**
 * How long the "is it installed" host probe may take. Short, because the probe sits on the path of
 * `lotsman agents` and of any window that reports launcher state: a slow answer reads as a broken
 * app, and nothing about resolving one program's location is worth more than this.
 */
const HOST_PROBE_TIMEOUT_MS = 5000;

/**
 * The command to hand to `spawn`, which is NOT always the command that was asked for.
 *
 * This exists as its own function because the one thing that is easy to get wrong here is
 * invisible from the outside: **`cwd` and `env` must be read off the REWRITTEN command.** The rewrite
 * folds them into the `flatpak-spawn` argv as `--directory=`/`--env=` — they are properties of the
 * HOST process — and drops them from the result. So on a desktop install they are the same values as
 * before, and on a Flatpak they are absent, and that is exactly the point. Reading them off the
 * ORIGINAL command instead puts `flatpak-spawn` itself into a directory that only exists on the host,
 * and the spawn dies with ENOENT before it ever crosses.
 *
 * A separate export so a test can assert that decision without a Flatpak: `flatpak-spawn` exists only
 * inside one, so the spawn itself cannot be made to succeed on a build host.
 */
export function resolveSpawnCommand(
  command: AgentCommand,
  facts: SandboxFacts = currentSandboxFacts(),
): AgentCommand {
  return toHostCommand(command, facts);
}

/**
 * The agent's process ended with a non-zero code. The code is a field so a classifier reads it as a type
 * (`127` is a shell's "command not found", what a `#!/usr/bin/env node` adapter gives without Node), and
 * the message keeps its old wording for the log.
 */
export class AgentExitError extends Error {
  readonly program: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  constructor(program: string, exitCode: number | null, signal: string | null) {
    super(`${program} exited with code ${exitCode ?? 'none'}${signal ? ` (${signal})` : ''}`);
    this.name = 'AgentExitError';
    this.program = program;
    this.exitCode = exitCode;
    this.signal = signal;
  }
}

/**
 * Keeps an agent and everything it starts (its MCP servers, a project's tests) away from gvfs.
 *
 * With gvfs, every `Gio.File` move or delete also tells `gvfsd-metadata`, one daemon for the whole desktop
 * that rewrites its database each time a small journal is full. A few agents running GJS test suites made
 * it hold 10 GB and a full core, and every other program waited. Local files need none of it; a value the
 * person set themselves stays.
 */
export function plainFilesEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return env.GIO_USE_VFS === undefined ? { GIO_USE_VFS: 'local' } : {};
}

/**
 * What an agent inherits: this environment without `GJSIFY_UNIT_HEARTBEAT`. `gjsify run` names a file there and ends
 * its program when the deadline in it has passed. It is meant for a test bundle, but everything below inherits it: on
 * 2026-12-25 a test that hung in one agent's session got Lotsman killed, with all twenty sessions.
 */
export function inheritedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const passed = { ...env };
  delete passed.GJSIFY_UNIT_HEARTBEAT;
  return passed;
}

/**
 * The agent's whole group was ended because memory ran out: its own limit, the limit of all sessions, or the
 * device. Told by the scope's result, never by the exit, which is a bare SIGKILL like any other.
 */
export class AgentOutOfMemoryError extends AgentExitError {
  /** The most memory the group used, when known. */
  readonly peakBytes: number | null;
  constructor(program: string, peakBytes: number | null) {
    super(program, null, 'SIGKILL');
    this.name = 'AgentOutOfMemoryError';
    this.message = `${program} was stopped because memory ran out${peakBytes === null ? '' : ` (${memoryText(peakBytes)})`}`;
    this.peakBytes = peakBytes;
  }
}

export class StdioChannel implements RawChannel {
  readonly command: AgentCommand;
  /** In the environment of the agent and of all it starts, to find them again without a scope. */
  readonly groupId = newAgentGroupId();
  /** The scope it was started for; whether it really runs in it is for `/proc` to say. */
  readonly scopeUnit: string | null;
  #child: ChildProcessWithoutNullStreams;
  #dataListeners = new Set<(data: string) => void>();
  #endListeners = new Set<(reason: Error | undefined) => void>();
  #stderrBuffer = '';
  #closed = false;
  #killTimer: ReturnType<typeof setTimeout> | undefined;
  #killGraceMs: number;
  /** Lotsman ended it, so a signal needs no other reason. */
  #terminated = false;
  /** The watchdog ended it (ADR 0050), at this many bytes: the reason, whatever the exit looks like. */
  #memoryStopBytes: number | null = null;
  /** The child has been reaped and `#exitReason` is the answer. */
  #hasExited = false;
  #exitReason: Error | undefined = undefined;
  /** stdout has reached EOF (or been torn down), so no further chunk can arrive. */
  #isStdoutDone = false;
  /** stderr has reached EOF (or been torn down), so no further log line can arrive. */
  #isStderrDone = false;
  /** Why stdin can no longer carry a line — set once, and every later `send` throws it. */
  #stdinError: Error | undefined = undefined;

  constructor(options: StdioChannelOptions) {
    const { program } = options.command;
    // The AGENT's command, not the one that will be spawned: an error message has to name
    // `opencode`, never the `flatpak-spawn` that happens to be carrying it. See sandbox.ts.
    this.command = options.command;
    this.#killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    // At launch rather than when the command is built: building one stays free of side effects.
    if (options.command.bundled) prepareIsolation(options.command.env);
    const tagged = {
      ...options.command,
      env: { ...plainFilesEnv(process.env), ...options.command.env, [AGENT_GROUP_ENV]: this.groupId },
    };
    const resolved = resolveSpawnCommand(tagged, options.sandboxFacts ?? currentSandboxFacts());
    const scope = options.scope && canWrap(resolved) ? options.scope : null;
    this.scopeUnit = scope?.unit ?? null;
    const actual = scope ? scopedCommand(resolved, scope) : resolved;
    const { cwd, env } = actual;
    this.#child = spawn(actual.program, actual.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own session, so the agent and everything it starts share one process group that
      // `terminate` can signal at once. See `#signal`.
      detached: true,
      ...(cwd ? { cwd } : {}),
      env: { ...inheritedEnv(process.env), ...env },
      // Only a `.bat`/`.cmd` carrier gets a shell — never every program. See `needsWindowsShell`.
      ...(needsWindowsShell(actual.program) ? { shell: true } : {}),
    });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk: string) => {
      // A chunk boundary is not a message boundary. The `MessageReader` in @lotsman/acp owns that
      // decision; this layer only moves bytes and never looks inside a line.
      for (const listener of this.#dataListeners) listener(chunk);
    });
    // The channel's end is gated on stdout EOF, not on the process's exit — see `#maybeEnd`.
    // `end` is the complete answer; `close` also covers the other teardown (`destroy()` with an
    // error emits `close` and never `end`), and it is idempotent, so both may fire.
    const onStdoutDone = (): void => {
      this.#isStdoutDone = true;
      this.#maybeEnd();
    };
    this.#child.stdout.on('end', onStdoutDone);
    this.#child.stdout.on('close', onStdoutDone);
    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (chunk: string) => {
      if (!options.onStderr) return;
      this.#stderrBuffer += chunk;
      this.#flushStderr(options.onStderr);
    });
    // stderr gates the end exactly like stdout does, and for the same reason — it is where the
    // agent says what went wrong, so the channel must not end while a line is still on its way.
    // Flushing here is what delivers a last line that arrives without a newline after `exit`
    // already flushed what it had; without it that line is dropped on the floor.
    const onStderrDone = (): void => {
      this.#isStderrDone = true;
      this.#flushStderr(options.onStderr);
      this.#maybeEnd();
    };
    this.#child.stderr.on('end', onStderrDone);
    this.#child.stderr.on('close', onStderrDone);
    this.#child.stdin.on('error', (error: Error) => {
      this.#stdinError = new Error(`${program} stopped reading its stdin: ${error.message}`);
    });
    this.#child.on('error', (error: Error) => this.#end(error));
    this.#child.on('exit', (code, signal) => {
      // An agent killed mid-write leaves a partial line in the stderr buffer, and that line is
      // usually the most interesting thing it ever said — "failed to load config X" arrives
      // without a newline when the process is told to stop. Flushing it here is why `onStderr` sees
      // it; without this the buffer is dropped on the floor exactly when it matters.
      this.#flushStderr(options.onStderr);
      // exit(code 0) is a clean end; anything else carries a reason the client should surface
      // rather than swallow — a crashed agent and a cancelled one look the same otherwise.
      // `program`, not `actual.program`: a message has to name the agent a person recognises.
      const exited = (reason: Error | undefined): void => {
        this.#hasExited = true;
        this.#exitReason = reason;
        // NOT `#end` here: the process being gone is only half of "the agent has finished talking".
        this.#maybeEnd();
      };
      if (this.#memoryStopBytes !== null) {
        exited(new AgentOutOfMemoryError(program, this.#memoryStopBytes));
        return;
      }
      const plain = code === 0 ? undefined : new AgentExitError(program, code, signal);
      // Any signal, not SIGKILL alone: GJS's `child_process` names every one SIGTERM (measured).
      if (!scope || !signal || this.#terminated) {
        exited(plain);
        return;
      }
      void outOfMemoryIn(scope.unit).then((found) =>
        exited(found ? new AgentOutOfMemoryError(program, found.peakBytes) : plain),
      );
    });
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  get isClosed(): boolean {
    return this.#closed;
  }

  send(data: string): void {
    if (this.#closed) throw new Error(`${this.command.program} is gone — cannot send`);
    if (this.#stdinError) throw this.#stdinError;
    const bytes = Buffer.from(`${data}\n`, 'utf8');
    for (let offset = 0; offset < bytes.length; offset += STDIN_CHUNK_BYTES) {
      this.#child.stdin.write(bytes.subarray(offset, offset + STDIN_CHUNK_BYTES));
    }
  }

  onData(listener: (data: string) => void): void {
    this.#dataListeners.add(listener);
  }

  onEnd(listener: (reason: Error | undefined) => void): void {
    this.#endListeners.add(listener);
  }

  /**
   * End the agent, politely first.
   *
   * `SIGTERM`, then `SIGKILL` after a grace period: an agent mid-turn holds open state, and a bare
   * `SIGKILL` leaves a lock behind in its own data directory that fails the *next* `lotsman start`
   * with a message about a lock nobody remembers. The timer is unref'd so it can never be the
   * reason the CLI hangs on exit.
   */
  terminate(): void {
    if (this.#closed) return;
    this.#terminated = true;
    this.#signal('SIGTERM');
    this.#killTimer = setTimeout(() => {
      if (!this.#closed) this.#signal('SIGKILL');
    }, this.#killGraceMs);
    (this.#killTimer as { unref?: () => void }).unref?.();
    this.#child.stdin.end();
  }

  /**
   * Whether something the agent started still runs in its process group. The channel can end before that: Claude
   * Code is a child of its adapter, and writes to the session's file after the adapter has gone. In a Flatpak an
   * agent of the host is out of sight, and the answer is no.
   */
  get leavesProcesses(): boolean {
    const pid = this.#child.pid;
    if (!pid) return false;
    try {
      return process.kill(-pid, 0);
    } catch {
      return false;
    }
  }

  /** Say why the agent is about to end. A stop the person asked for before keeps its own reason. */
  endedForMemory(bytes: number): void {
    if (!this.#terminated) this.#memoryStopBytes = bytes;
  }

  /**
   * Signal the agent's whole process group, not just the agent.
   *
   * A signal to the direct child leaves any process it started holding stdout and stderr, and the
   * end gate waits for both pipes — so `terminate` never ended the channel (measured `NEVER-ENDED`
   * on gjs and node). `detached: true` makes the agent a session and group leader, so `-pid` reaches
   * everything it spawned. Without `setsid` (GJS needs the binary) there is no such group and the
   * kill throws `ESRCH`; then the direct child is all that can be reached.
   *
   * Its own session also means the terminal's signals stop reaching the agent. For Ctrl-C that is
   * the point: `interrupt.ts` decides between `session/cancel` and a close, and a SIGINT that also
   * hit the agent's group killed it mid-turn before the cancel could land. A closed terminal's
   * SIGHUP no longer reaches it either; lotsman dies of it, the agent's stdin hits EOF, and an ACP
   * agent ends on that.
   */
  #signal(signal: NodeJS.Signals): void {
    const pid = this.#child.pid;
    if (pid) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        // No group of its own — fall through to the child alone.
      }
    }
    this.#child.kill(signal);
  }

  /**
   * Hand out every complete line in the stderr buffer, keeping the rest.
   *
   * Split on newlines rather than on a fixed stride: an agent's stderr carries paths, JSON diffs
   * and quoted model output, so a reader that guessed at boundaries would eventually split a line
   * that happened to contain one. This layer moves bytes and never looks inside a line — that
   * decision belongs to whoever reads them, not to the process that produced them.
   */
  #flushStderr(onStderr: ((line: string) => void) | undefined): void {
    if (!onStderr) return;
    let newline: number;
    while ((newline = this.#stderrBuffer.indexOf('\n')) >= 0) {
      const line = this.#stderrBuffer.slice(0, newline);
      this.#stderrBuffer = this.#stderrBuffer.slice(newline + 1);
      if (line.trim()) onStderr(line);
    }
  }

  /**
   * End the channel — but only once BOTH halves of "the agent has finished talking" are in.
   *
   * **Ending on `exit` loses the agent's last words, and the two runtimes lose them differently.**
   * `exit` says the *process* is gone; it says nothing about whether the bytes it already wrote
   * have been read. On GJS `node:child_process` is polyfilled over `Gio.Subprocess`, so stdout
   * arrives through `read_bytes_async` — a GLib main-context source — and the child's `exit`
   * source can be dispatched first. Ending here dropped the final JSON-RPC message, which for a
   * one-turn `lotsman start` is the agent's actual answer. On Node `exit` merely *tends* to arrive
   * before the stdio streams are drained, so the same code was a latent bug there too.
   *
   * Node's own answer is the event called `close` — emitted once the process has ended *and* the
   * stdio streams are closed. This gate is that rule written out of the two streams' own events,
   * so it does not depend on `close` being emitted correctly by whatever runtime is underneath.
   *
   * **Both pipes, and stderr is not optional.** Gating on stdout alone ended the channel while
   * the agent's last log line was still in flight. Measured on both runtimes: a child that writes
   * to stderr and leaves a grandchild holding that pipe is `data, end, stderr` — the end arrives
   * before the line, and the diagnostics a person needs are exactly the ones that go missing.
   *
   * The comment that used to stand here claimed `@gjsify/child_process` emits `close` back to back
   * with `exit`, and that was true through 0.53.x and false from 0.54.0: `spawn`'s
   * `_watchStdioForClose` now holds `close` until stdout *and* stderr have ended
   * (`lib/esm/index.js`). The stale claim is what made this look unfixable, so the fix went the
   * runtime-agnostic way instead of subscribing to an event that was only just made truthful.
   *
   * A child that leaves a grandchild holding a pipe therefore never ends the channel, and Node's
   * `close` behaves the same way — but that is compatibility, not a defence, and calling it "not a
   * hang" here is how it stayed invisible. It is the defect filed as *terminate() cannot end the
   * channel*: `SIGTERM` and `SIGKILL` reach the direct child, the grandchild keeps the pipe, and
   * `onEnd` never fires. Waiting for stderr widens the set of children that can do it — one holding
   * stderr alone used to get through — though the realistic case, a grandchild inheriting both
   * pipes, already hung before this change. Measured `NEVER-ENDED` on gjs and on node either way.
   * `terminate` now signals the whole process group, see `#signal`; a grandchild that leaves the
   * group on its own (`setsid` of its own) can still hold the channel open.
   */
  #maybeEnd(): void {
    if (!this.#hasExited || !this.#isStdoutDone || !this.#isStderrDone) return;
    this.#end(this.#exitReason);
  }

  #end(reason: Error | undefined): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#killTimer) clearTimeout(this.#killTimer);
    for (const listener of this.#endListeners) listener(reason);
    this.#dataListeners.clear();
    this.#endListeners.clear();
  }
}

export function stdioTransport(options: StdioChannelOptions): Transport {
  return channelTransport(new StdioChannel(options));
}

/**
 * Whether the program can be started through a wrapper. One that is not there is spawned directly, so its
 * `ENOENT` still arrives as the spawn error `failureKind` reads as "not installed".
 */
function canWrap(command: AgentCommand): boolean {
  return which(command.program, { ...process.env, ...command.env }, { flatpakInfoExists: false }) !== null;
}

/**
 * Whether `spawn` needs `shell: true` to run this program.
 *
 * **Only `.bat`/`.cmd`, and only on `win32`.** Windows cannot exec a batch file directly — it is
 * text for `cmd.exe` to interpret, not a PE binary — so `spawn` fails with `ENOENT` even though
 * `where`/`whichOnPath` found it (documented at
 * https://nodejs.org/api/child_process.html#spawning-bat-and-cmd-files-on-windows). A global
 * `shell: true` would fix that one case and weaken every other. Under `shell: true` Node does NOT
 * quote: it joins `args` with spaces and hands the line to `cmd.exe` (deprecated as DEP0190). That
 * is safe here only because every agent's `args` are fixed literals (`acp`, `auth login`, …) —
 * never let a person- or agent-supplied value reach `args` of a `.cmd`/`.bat` carrier.
 *
 * A separate export so the decision is a unit test, not a win32 box: the predicate is pure and
 * takes `platform` as an argument precisely so this runs on the CI the repo actually has.
 */
export function needsWindowsShell(program: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(program);
}

/**
 * Whether a program is on PATH, and where.
 *
 * **Three answers, in order, and the order is the point.** A program named by path is the person's
 * own answer and is only ever checked here. Failing that, the sandbox's own PATH is walked (pure,
 * fast, and right for a desktop install). Only if that finds nothing AND lotsman is inside a Flatpak
 * is the host asked, because then the sandbox's PATH is the wrong PATH: the agent is a host program
 * and the host's shell is the only thing that can say where it is. See `sandbox.ts`.
 *
 * The first two steps stay pure in their `env` argument, so a test can still say "/usr/bin has
 * opencode in it" without a subprocess; the third is the one impure step, and it sits behind the
 * injected `facts` argument so a test that does not want it can say so.
 *
 * This is the difference between `lotsman agents` reporting "not installed" and reporting "broken",
 * which are two very different messages to somebody reading them at 23:00.
 */
export function which(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  facts = currentSandboxFacts(),
): string | null {
  if (program.includes('/')) return isExecutable(program, env) ? program : null;
  const local = whichOnPath(program, env);
  if (local) return local;
  const probe = hostProbeArgv(program, facts);
  return probe ? probeOnHost(probe) : null;
}

/**
 * `which` without blocking the caller: the same three answers, but the host question is a child process
 * awaited, not `spawnSync`. For a surface that must keep drawing while the host answers (the preferences
 * dialog inside a Flatpak). Outside a Flatpak there is no host question and this resolves at once.
 */
export async function whichAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  facts = currentSandboxFacts(),
): Promise<string | null> {
  if (program.includes('/')) return isExecutable(program, env) ? program : null;
  const local = whichOnPath(program, env);
  if (local) return local;
  const probe = hostProbeArgv(program, facts);
  return probe ? probeOnHostAsync(probe) : null;
}

/** The async twin of `probeOnHost`: same argv, same cap, same acceptance rule; stdin and stderr ignored. */
function probeOnHostAsync(argv: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const finish = (answer: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(answer);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(FLATPAK_SPAWN, argv, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, HOST_PROBE_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code === 0 ? parseHostProbeOutput(stdout) : null));
  });
}

/** The pure PATH walk, now PATHEXT-aware. */
function whichOnPath(program: string, env: NodeJS.ProcessEnv): string | null {
  const path = env['PATH'] ?? '';
  // A Windows PATH uses `;`. Checking for it rather than assuming `:` keeps `lotsman agents`
  // honest on the platform the app is eventually meant to run on.
  const separator = path.includes(';') ? ';' : ':';
  const extensions = pathextCandidates(env);
  for (const dir of path.split(separator)) {
    if (!dir) continue;
    const base = dir.endsWith('/') || dir.endsWith('\\') ? `${dir}${program}` : `${dir}/${program}`;
    for (const extension of extensions) {
      const candidate = `${base}${extension}`;
      if (isExecutable(candidate, env)) return candidate;
    }
  }
  return null;
}

/**
 * The suffixes a bare program name may need before `isExecutable` can find it.
 *
 * Windows resolves a bare `opencode` to `opencode.cmd` through `PATHEXT` — a step `cmd.exe` and
 * `where` both apply and a plain file-exists check does not, which is why an npm-global shim
 * (`opencode.cmd`) was invisible to this walk even though `where opencode` found it. The empty
 * suffix is always first, so a file matching the bare name wins over a same-named `.exe` sitting
 * next to it, and whenever `PATHEXT` is unset the list is exactly `['']` — today's behaviour on
 * macOS and Linux, which never set it, unchanged.
 */
function pathextCandidates(env: NodeJS.ProcessEnv): string[] {
  const pathext = env['PATHEXT'];
  if (!pathext) return [''];
  return ['', ...pathext.split(';').filter(Boolean)];
}

/**
 * The host's answer, or `null`.
 *
 * `null` for anything but a clean exit: a `flatpak-spawn` that could not reach the bus, a shell that
 * could not read the rc, a program the host does not have. All of them are "not installed" as far
 * as the person reading the table is concerned, and the difference is not worth a subprocess failure
 * on the screen. stdout is trimmed and the LAST line taken, because a login shell that printed a
 * MOTD would otherwise hand back a sentence instead of a path.
 */
function probeOnHost(argv: string[]): string | null {
  // `stdin: 'ignore'` and a bounded `timeout` because this runs on a path a person waits on: a host
  // whose shell hangs — an rc that blocks on a terminal read, a `gpg-agent` prompt, a network mount
  // in a login script — would otherwise hang `lotsman agents` and, through it, the window that asks.
  // `stdio` rather than `stdin`: this is `spawnSync`, and there the option that covers all three
  // descriptors is `stdio` — `stdin` is an `spawn` option and the type says so. The probe must not
  // read stdin (a host rc could block on one) and does not write stderr, so 'ignore' on both is the
  // honest answer rather than a leftover. Measured on GJS: `stdio: ['ignore','pipe','pipe']` closes
  // fd 0, and a numeric `timeout` aborts with `ETIMEDOUT` and `status === null`.
  const result = spawnSync(FLATPAK_SPAWN, argv, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: HOST_PROBE_TIMEOUT_MS,
  });
  if (result.status !== 0) return null;
  return parseHostProbeOutput(result.stdout ?? '');
}

/**
 * The path in a host probe's stdout, or `null`. Shared by the blocking probe and the async one, so the two
 * cannot disagree about what counts as an answer.
 */
export function parseHostProbeOutput(stdout: string): string | null {
  const found = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
  // **Only an absolute path counts.** `command -v` also answers for an alias, a function, a keyword
  // and a builtin — and those print their own name, e.g. bare `opencode` for an alias, which is
  // emphatically not something `spawn` can execute. lotsman spawns a program, so anything that is not
  // a path is "not installed" as far as this table is concerned.
  return found !== undefined && probeAccepts(found) ? found : null;
}

/**
 * Is this what a probe may report as "installed"?
 *
 * **Only an absolute path.** `command -v` also answers for an alias, a function, a keyword and a
 * builtin, and each of those prints its own NAME — bare `opencode` for an alias, which is not
 * something `spawn` can execute. lotsman spawns a *program*, so anything that is not a path is "not
 * installed" as far as this table is concerned; reporting it otherwise would put a name in a
 * `lotsman agents` STATE column that would fail the moment somebody acted on it.
 *
 * Exported because it is the whole of the rule, and a rule with no test is a comment.
 */
export function probeAccepts(answer: string): boolean {
  return answer.startsWith('/');
}

function isExecutable(candidate: string, env: NodeJS.ProcessEnv): boolean {
  // `LOTSMAN_TEST_ASSUME_EXECUTABLE=1` skips the mode check so a Windows checkout without Unix
  // execute bits still exercises the PATH walk. It is a test seam, not a way to weaken the real
  // answer: nothing in the CLI sets it.
  const mode = env['LOTSMAN_TEST_ASSUME_EXECUTABLE'] === '1' ? constants.F_OK : constants.X_OK;
  try {
    accessSync(candidate, mode);
    return true;
  } catch {
    return false;
  }
}
