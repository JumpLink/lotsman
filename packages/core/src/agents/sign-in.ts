/**
 * Signing in through the agent's own login ([ADR 0031](../../../../docs/adr/0031-sign-in-through-the-agents-own-login.md)).
 *
 * Lotsman starts the person's **unmodified** `claude auth login` (or `pi auth login <provider>`) and lets
 * them finish it in the browser the agent opens itself. Nothing is passed in and nothing is read out: the
 * child's stdio is `ignore` here (the CLI inherits its own instead), so a token, a code or a URL the agent
 * prints never passes through Lotsman. The only result is the exit code.
 */

import { spawn, type ChildProcess } from 'node:child_process';

import { accountEnv } from './accounts.ts';
import { CLAUDE_COMMAND, CLAUDE_SIGN_IN_PROGRAM } from './claude.ts';
import { PI_COMMAND } from './pi.ts';
import { currentSandboxFacts, toHostCommand } from './sandbox.ts';
import type { AgentCommand } from './stdio.ts';

/** A provider id as `pi auth login` takes it. Anything else is refused rather than put on a command line. */
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface SignInOptions {
  /** Pi only: which provider `pi auth login` signs in to. */
  readonly provider?: string;
}

/**
 * The agent's own login command, or `null` when it has none Lotsman can start (opencode has its HTTP
 * login API; Pi without a provider has only a hint).
 */
export function signInCommandFor(agent: AgentCommand, options: SignInOptions = {}): AgentCommand | null {
  if (agent.id === CLAUDE_COMMAND.id) {
    return {
      id: 'claude-login',
      title: 'Claude Code',
      program: CLAUDE_SIGN_IN_PROGRAM,
      args: ['auth', 'login'],
      // A login for the chat's own account: without it, it would replace the agent's own one.
      ...(agent.account === undefined ? {} : { env: accountEnv(agent) }),
    };
  }
  if (agent.id === PI_COMMAND.id) {
    const provider = options.provider;
    if (provider === undefined || !PROVIDER_ID.test(provider)) return null;
    return { id: 'pi-login', title: 'Pi', program: 'pi', args: ['auth', 'login', provider] };
  }
  return null;
}

/** How long the agent may take to say whether it is signed in. */
const STATUS_WAIT_MS = 20_000;

/**
 * Whether the agent is signed in on its account, `null` when it could not say. `claude auth status` answers with
 * its exit code; what it prints has the account's address in it, and nobody reads it. Never rejects.
 */
export function signedIn(
  agent: AgentCommand,
  deps: RunSignInDeps & { readonly timeoutMs?: number } = {},
): Promise<boolean | null> {
  const login = signInCommandFor(agent);
  if (login === null || agent.id !== CLAUDE_COMMAND.id) return Promise.resolve(null);
  const run = runSignIn({ ...login, args: ['auth', 'status'] }, deps);
  const timer = setTimeout(() => run.cancel(), deps.timeoutMs ?? STATUS_WAIT_MS);
  return run.done.then((result) => {
    clearTimeout(timer);
    if (result.kind === 'signed-in') return true;
    return result.kind === 'failed' && result.code === 1 ? false : null;
  });
}

/** Whether a window can offer a Sign in button for this agent without asking for anything first. */
export function windowCanSignIn(agent: AgentCommand): boolean {
  return agent.id === CLAUDE_COMMAND.id;
}

export type SignInResult =
  | { readonly kind: 'signed-in' }
  | { readonly kind: 'failed'; readonly code: number }
  | { readonly kind: 'missing'; readonly program: string }
  | { readonly kind: 'cancelled' };

export interface SignInRun {
  /** Settles once, with the exit code read as a type. Never rejects. */
  readonly done: Promise<SignInResult>;
  /** End the login process. `done` then settles as `cancelled`. */
  cancel(): void;
}

export interface RunSignInDeps {
  readonly spawn?: typeof spawn;
}

/**
 * Run the login as a subprocess with no stdio at all. A missing program is `missing` by its spawn error
 * code (`ENOENT`), never by wording.
 */
export function runSignIn(command: AgentCommand, deps: RunSignInDeps = {}): SignInRun {
  const launch = deps.spawn ?? spawn;
  const actual = toHostCommand(command, currentSandboxFacts());
  let cancelled = false;
  let child: ChildProcess | null = null;
  const done = new Promise<SignInResult>((resolve) => {
    try {
      child = launch(actual.program, actual.args, {
        stdio: 'ignore',
        ...(actual.cwd ? { cwd: actual.cwd } : {}),
        ...(actual.env ? { env: { ...process.env, ...actual.env } } : {}),
      });
    } catch {
      resolve({ kind: 'missing', program: command.program });
      return;
    }
    child.on('error', (error: NodeJS.ErrnoException) => {
      resolve(
        error.code === 'ENOENT'
          ? { kind: 'missing', program: command.program }
          : { kind: 'failed', code: 126 },
      );
    });
    child.on('exit', (code) => {
      if (cancelled) resolve({ kind: 'cancelled' });
      else resolve(code === 0 ? { kind: 'signed-in' } : { kind: 'failed', code: code ?? 126 });
    });
  });
  return {
    done,
    cancel: () => {
      cancelled = true;
      (child as ChildProcess | null)?.kill('SIGTERM');
    },
  };
}
