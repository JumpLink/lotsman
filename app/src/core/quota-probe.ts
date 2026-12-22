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
  if (stdout === null)
    return { why: 'opencode did not answer; versions before 2.6 may not know the question' };
  try {
    return quotaFromOpenCode(JSON.parse(stdout), observedAt);
  } catch {
    return { why: 'opencode answered in a shape Lotsman does not know' };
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

export async function probeOpenCodeLimits(paths: LotsmanPaths): Promise<OpenCodeLimits> {
  const command = openCode(paths);
  if (!command) return { why: 'opencode is not installed here' };
  const run = toHostCommand(limitsCommand(command), currentSandboxFacts());
  const stdout = await new Promise<string | null>((resolve) => {
    try {
      const child = execFile(
        run.program,
        [...run.args],
        {
          encoding: 'utf8',
          timeout: PROBE_TIMEOUT_MS,
          env: probeEnv(process.env, run.env),
          ...(run.cwd ? { cwd: run.cwd } : {}),
        },
        (error, out) => resolve(error ? null : String(out)),
      );
      child.stdin?.end();
    } catch {
      resolve(null);
    }
  });
  return readLimits(stdout, Date.now());
}
