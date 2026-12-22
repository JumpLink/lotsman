/**
 * Ask the person's opencode for its OpenCode Go figures (ADR 0046).
 *
 * `opencode api --standalone experimental.usage.limits` calls an operation of opencode's own local API,
 * which it describes in its OpenAPI document. opencode uses its own login; Lotsman sees percentages and
 * times, never a credential. `--standalone` starts a private server for this one call (about 2.5 s), so
 * no background service is left running.
 */

import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

import {
  currentSandboxFacts,
  gatherResolveContext,
  quotaFromOpenCode,
  resolveRecorded,
  toHostCommand,
  type AgentCommand,
  type LotsmanPaths,
  type OpenCodeLimits,
} from '@lotsman/core';

import { SESSION_TOKEN_ENV, MAIN_TOKEN_ENV } from './control-inbox.ts';

const PROBE_TIMEOUT_MS = 15_000;
/** How long a child may take to end on SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 1_000;

/** `command` starts an opencode for ACP; the same program, config and login, for one API call. */
export function limitsCommand(command: AgentCommand): AgentCommand {
  return { ...command, cwd: homedir(), args: ['api', '--standalone', 'experimental.usage.limits'] };
}

/** The environment without the tokens that stand for the asking session: opencode has no use for them. */
export function probeEnv(env: NodeJS.ProcessEnv, own: AgentCommand['env']): NodeJS.ProcessEnv {
  const { [SESSION_TOKEN_ENV]: _session, [MAIN_TOKEN_ENV]: _main, ...rest } = env;
  return { ...rest, ...own };
}

/** What opencode printed, read. Anything but its JSON answer is "no figures", with the reason. */
export function readLimits(stdout: string | null, observedAt: number): OpenCodeLimits {
  if (stdout === null) return { why: 'no-answer' };
  try {
    return quotaFromOpenCode(JSON.parse(stdout), observedAt);
  } catch {
    return { why: 'shape' };
  }
}

function openCode(paths: LotsmanPaths): AgentCommand | null {
  const context = gatherResolveContext(paths, false);
  for (const source of ['host', 'bundled'] as const) {
    const found = resolveRecorded('opencode', source, context);
    if ('agent' in found) return found.agent.command;
  }
  return null;
}

/**
 * What `program` printed, or `null` when it failed or `timeoutMs` ran out. The answer comes on this timer,
 * not on the child's end: `execFile`'s own timeout only sends a signal and waits. SIGTERM goes first
 * because it is the one `flatpak-spawn` forwards to the host; a child that ignores it gets SIGKILL.
 */
export function outputWithin(
  program: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly cwd?: string; readonly timeoutMs: number },
): Promise<string | null> {
  const { env, cwd, timeoutMs } = options;
  return new Promise((resolve) => {
    try {
      const child = execFile(
        program,
        [...args],
        { encoding: 'utf8', env, ...(cwd ? { cwd } : {}) },
        (error, out) => {
          clearTimeout(timer);
          resolve(error ? null : String(out));
        },
      );
      let exited = false;
      child.once('exit', () => (exited = true));
      const timer = setTimeout(() => {
        resolve(null);
        if (exited) return;
        child.kill('SIGTERM');
        setTimeout(() => {
          if (!exited) child.kill('SIGKILL');
        }, KILL_GRACE_MS);
      }, timeoutMs);
      child.stdin?.end();
    } catch {
      resolve(null);
    }
  });
}

export async function probeOpenCodeLimits(paths: LotsmanPaths): Promise<OpenCodeLimits> {
  const command = openCode(paths);
  if (!command) return { why: 'not-installed' };
  const run = toHostCommand(limitsCommand(command), currentSandboxFacts());
  const stdout = await outputWithin(run.program, run.args, {
    env: probeEnv(process.env, run.env),
    ...(run.cwd ? { cwd: run.cwd } : {}),
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  return readLimits(stdout, Date.now());
}
