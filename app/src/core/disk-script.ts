/** Run a program on the person's system beside the main loop, with an end to it: a time, or the page closing. */

import { spawn } from 'node:child_process';

import { currentSandboxFacts, isSandboxed } from '@lotsman/core';

export interface RunOptions {
  /** What it reads. Paths go here and not into arguments, where the look for programs would find them. */
  readonly input?: string;
  readonly signal?: AbortSignal;
  /** `null`: it is let finish. For what must not stop halfway. */
  readonly limitMs: number | null;
}

/** No question, no lock file, no download: a look must not get in the way of whoever works there. */
const QUIET = ['LC_ALL=C', 'GIT_OPTIONAL_LOCKS=0', 'GIT_TERMINAL_PROMPT=0', 'GIT_NO_LAZY_FETCH=1'];
/** Set where Lotsman was started from a git hook, and then git would look at that repository instead. */
const FOREIGN = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'];

export interface RunResult {
  /** `null`: ended early, or never started. */
  readonly code: number | null;
  readonly stdout: string;
  /** With `code` null: the signal that ended it, or why it could not start. For a log, not for the person. */
  readonly reason?: string;
}

/** One pipe page: a larger write blocks GJS's main loop until the reader took it (`agents/stdio.ts`). */
const STDIN_CHUNK = 4096;

/** More than this is no answer: what is missing could be what matters. */
const MOST = 8_000_000;

/** In a Flatpak on the host, whose disks and repositories these are. Never rejects. */
export function runQuietly(argv: readonly string[], options: RunOptions): Promise<RunResult> {
  const { input = '', signal, limitMs } = options;
  const nothing: RunResult = { code: null, stdout: '' };
  if (signal?.aborted) return Promise.resolve(nothing);
  // `timeout` ends all it started; a signal to a shell alone would leave its `git` or `du` running.
  const seconds = limitMs === null ? '0' : String(Math.ceil(limitMs / 1000));
  const program = ['timeout', seconds, 'env', ...FOREIGN.flatMap((name) => ['-u', name]), ...QUIET, ...argv];
  const [first, ...rest] = isSandboxed(currentSandboxFacts())
    ? ['flatpak-spawn', '--host', '--watch-bus', ...program]
    : program;
  return new Promise((resolve) => {
    let stdout = '';
    // Not where Lotsman was started: git refuses everything in a folder that was deleted or whose repository is broken.
    const child = spawn(first!, rest, { cwd: '/', stdio: ['pipe', 'pipe', 'ignore'] });
    const stop = (): void => void child.kill();
    const finish = (result: RunResult): void => {
      signal?.removeEventListener('abort', stop);
      resolve(result);
    };
    signal?.addEventListener('abort', stop);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MOST) stop();
    });
    child.stdin?.on('error', () => undefined);
    child.on('error', (error) => finish({ ...nothing, reason: String(error) }));
    child.on('close', (code: number | null, by: string | null) =>
      finish({ code, stdout, ...(code === null && by ? { reason: by } : {}) }),
    );
    const bytes = Buffer.from(input);
    for (let at = 0; at < bytes.length; at += STDIN_CHUNK)
      child.stdin?.write(bytes.subarray(at, at + STDIN_CHUNK));
    child.stdin?.end();
  });
}
