/**
 * The person's setup command in a new worktree (ADR 0060, point 17). It runs like an agent does: in a group of its
 * own with a session's memory limit, watched by the same watchdog, and ended whole.
 *
 * **The command is the caller's**, from the person's settings file. Nothing here reads one from the repository.
 */

import { open, stat, truncate } from 'node:fs/promises';

import {
  AgentOutOfMemoryError,
  nextAgentScope,
  plainOutput,
  SETUP_LIMIT_MS,
  StdioChannel,
  trackAgent,
  type SetupEnd,
} from '@lotsman/core';

/** More output than this and the log begins again: what went wrong is at the end. */
const LOG_BYTES = 20_000_000;
const LOG_LOOK_MS = 2000;
const TAIL_BYTES = 6000;

/** The output goes to the file as it comes, so that the person and the agent can look while it runs. */
const RUN_SCRIPT = `
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
(umask 077; : >"$2") || exit 1
sh -c "$1" </dev/null >>"$2" 2>&1
echo "ended $?"`;

async function tailOf(path: string): Promise<string> {
  try {
    const file = await open(path, 'r');
    try {
      const { size } = await file.stat();
      const start = Math.max(0, size - TAIL_BYTES);
      const bytes = Buffer.alloc(size - start);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
      const text = plainOutput(bytes.subarray(0, bytesRead).toString('utf8'));
      return start === 0 ? text : `…\n${text.replace(/^[^\n]*\n/, '')}`;
    } finally {
      await file.close();
    }
  } catch {
    return '';
  }
}

async function shorten(path: string): Promise<void> {
  try {
    if ((await stat(path)).size > LOG_BYTES) await truncate(path, 0);
  } catch {
    // Not there yet.
  }
}

export interface FolderSetup {
  readonly command: string;
  readonly cwd: string;
  /** Where its output goes, outside the worktree. */
  readonly log: string;
  readonly limitMs?: number;
}

/** Run it to its end, or until `signal`. Never rejects; when it settles, nothing it started runs any more. */
export async function runFolderSetup(setup: FolderSetup, signal: AbortSignal): Promise<SetupEnd> {
  const { command, cwd, log, limitMs = SETUP_LIMIT_MS } = setup;
  const begun = Date.now();
  const end = async (how: SetupEnd['how'], code: number | null = null): Promise<SetupEnd> => ({
    how,
    code,
    ms: Date.now() - begun,
    tail: await tailOf(log),
  });
  if (signal.aborted) return { how: 'stopped', code: null, ms: 0, tail: '' };
  let channel: StdioChannel;
  try {
    channel = new StdioChannel({
      command: {
        id: 'setup',
        title: 'setup',
        program: 'sh',
        args: ['-c', RUN_SCRIPT, 'sh', command, log],
        cwd,
      },
      scope: nextAgentScope(),
    });
  } catch {
    return end('failed');
  }
  const group = trackAgent(channel);
  let said = '';
  const over = await new Promise<{ how: SetupEnd['how']; code: number | null }>((resolve) => {
    const late = setTimeout(() => settle('late'), limitMs);
    const size = setInterval(() => void shorten(log), LOG_LOOK_MS);
    const stop = (): void => settle('stopped');
    const settle = (how: SetupEnd['how'], code: number | null = null): void => {
      clearTimeout(late);
      clearInterval(size);
      signal.removeEventListener('abort', stop);
      resolve({ how, code });
    };
    signal.addEventListener('abort', stop);
    channel.onData((data) => {
      said += data;
      const code = /^ended (\d+)$/m.exec(said)?.[1];
      if (code !== undefined) settle('ended', Number(code));
    });
    channel.onEnd((reason) => settle(reason instanceof AgentOutOfMemoryError ? 'memory' : 'failed'));
  });
  await group.end();
  return end(over.how, over.code);
}
