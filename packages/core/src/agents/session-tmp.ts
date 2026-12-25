/**
 * A temporary folder of its own for every session, handed to its agent as `TMPDIR` (ADR 0057 point 18), so that
 * what agents leave behind has an owner and can go when the session does.
 *
 * This is the part any host needs: what the agent's environment says, and the port that makes a folder. Which
 * folder it is and which session has it is written down by the app (`app/src/core/session-tmp.ts`).
 */

import { OPENCODE_COMMAND } from './opencode.ts';
import type { AgentCommand } from './stdio.ts';

/**
 * The same path as `TMPDIR`, beside it. It tells a `TMPDIR` that Lotsman gave from one a person set, and it
 * stays when a program below the agent takes another `TMPDIR`, so that the program is still found.
 */
export const SESSION_TMP_ENV = 'LOTSMAN_TMPDIR';

/** The folder of one agent process. */
export interface SessionTmpFolder {
  readonly path: string;
  /**
   * `session` runs in this process, so the folder is its own from now on, over every later start. Until then
   * it belongs to nobody. `task`: a task's run, which is over when it has no question open.
   */
  keepFor(session: string, kind?: 'chat' | 'task'): void;
}

export interface SessionTmp {
  /**
   * The folder for an agent that is about to start: the one `session` has, or a new one. `scope` is the unit it
   * will run in. `null` when there is none, and then the agent starts without. Never throws.
   */
  folderFor(session: string | null, scope: string | null): SessionTmpFolder | null;
  /** Somebody opened `session`: whoever ended it, it goes on. Never throws. */
  opened?(session: string): void;
}

let tmp: SessionTmp | null = null;

/** Set once by the app at start; a host that sets nothing leaves its agents in the system's folder. */
export function setSessionTmp(next: SessionTmp | null): void {
  tmp = next;
}

/** For whoever opens a session. A start or a message says it by itself, through the folder it needs. */
export function sessionOpened(session: string): void {
  tmp?.opened?.(session);
}

type Env = Readonly<Record<string, string | undefined>>;

/** Whether somebody chose a `TMPDIR` for this agent. One that another Lotsman gave this process is no choice. */
export function hasOwnTmp(command: Pick<AgentCommand, 'env'>, inherited: Env): boolean {
  if (command.env?.['TMPDIR']) return true;
  return Boolean(inherited['TMPDIR']) && inherited['TMPDIR'] !== inherited[SESSION_TMP_ENV];
}

/** The folder for an agent that is about to start, or `null` when it gets none. */
export function sessionTmpFolder(
  command: AgentCommand,
  about: { readonly session: string | null; readonly scope: string | null },
  inherited: Env = process.env,
): SessionTmpFolder | null {
  return tmp === null || hasOwnTmp(command, inherited) ? null : tmp.folderFor(about.session, about.scope);
}

/**
 * `command` with `path` as its `TMPDIR`. On the host side of a Flatpak only `SESSION_TMP_ENV` is passed: what
 * the person set there is not known here, so the script that starts the agent decides (`sandbox.ts`).
 */
export function withSessionTmp(
  command: AgentCommand,
  path: string,
  onHost: boolean,
  inherited: Env = process.env,
): AgentCommand {
  // opencode is a Bun program, and Bun unpacks 22 MB of its own libraries into the temporary folder, under names
  // that stay the same. One copy for all of them, where it was before.
  const shared: Record<string, string> =
    command.id === OPENCODE_COMMAND.id && !command.env?.['BUN_TMPDIR'] && !inherited['BUN_TMPDIR']
      ? { BUN_TMPDIR: '/tmp' }
      : {};
  return {
    ...command,
    env: { ...command.env, ...shared, ...(onHost ? {} : { TMPDIR: path }), [SESSION_TMP_ENV]: path },
  };
}

/** Whether `env` holds a `TMPDIR` that Lotsman gave: what an agent may be told about (`SESSION_TMP_RULE`). */
export const inSessionTmp = (env: Env): boolean =>
  Boolean(env['TMPDIR']) && env['TMPDIR'] === env[SESSION_TMP_ENV];

/** What an agent is told about its folder. */
export const SESSION_TMP_RULE =
  "$TMPDIR is this session's own folder: use it instead of /tmp. It is removed a day after the session has " +
  'ended, so keep what matters somewhere else.';
