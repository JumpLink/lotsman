/**
 * Starts one update for real (ADR 0054): `runUpdate` with the person's shell, no stdio, a check that the
 * agent still answers, and a way to stop it. Called only after a yes.
 *
 * No stdio at all, as with `runSignIn`: nothing an installer prints can reach a widget.
 */

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import { isAuthRequired } from '@lotsman/acp';

import { withThrowawayAgent } from '../options-probe.ts';
import { findLauncher } from './launcher.ts';
import { programVersion } from './program-probe.ts';
import type { KnownProgram } from './program-install.ts';
import type { ProgramState, UpdatePlan } from './program-update.ts';
import { currentSandboxFacts, shellRunArgv, type SandboxFacts } from './sandbox.ts';
import {
  runBack,
  runUpdate,
  type BackResult,
  type CommandRunner,
  type UpdateDeps,
  type UpdateResult,
} from './update-run.ts';

/** The person's shell, so its PATH finds npm, pnpm and Volta; through the host from a Flatpak. */
export function shellRunner(
  launch: typeof spawn = spawn,
  facts: SandboxFacts = currentSandboxFacts(),
): CommandRunner {
  return {
    run: (argv, signal) =>
      new Promise<number>((resolve, reject) => {
        if (signal.aborted) return resolve(1);
        const [program, ...args] = shellRunArgv(argv, facts);
        const child = launch(program!, args, { stdio: 'ignore' });
        const stop = (): void => void child.kill('SIGTERM');
        signal.addEventListener('abort', stop, { once: true });
        const settled = (): void => signal.removeEventListener('abort', stop);
        child.on('error', (error) => (settled(), reject(error)));
        child.on('exit', (code) => (settled(), resolve(code ?? 1)));
      }),
  };
}

/** An agent that has to be woken cold after an update gets this long to answer. */
const CHECK_TIMEOUT_MS = 45_000;

/**
 * Whether the agent answers: `initialize` in a process that ends at once. `pi-acp` answers that without
 * ever starting `pi`, so Pi is also asked for an empty session, in Lotsman's own folder. "Log in first" is
 * an answer. No prompt is sent.
 */
export async function checkAnswers(known: KnownProgram, cwd: string): Promise<void> {
  const command = findLauncher(known.agentId);
  if (!command) return;
  await withThrowawayAgent({ command, cwd, timeoutMs: CHECK_TIMEOUT_MS }, async (client, meta) => {
    if (known.agentId !== 'pi') return;
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    try {
      const { sessionId } = await client.newSession({ cwd, mcpServers: [], ...meta });
      if (client.supportsCloseSession) await client.closeSession({ sessionId }).catch(() => undefined);
    } catch (error) {
      if (!isAuthRequired(error)) throw error;
    }
  });
}

export interface UpdaterOptions {
  /** The folder of the empty session Pi is asked for; `optionsProbeDir`. */
  readonly cwd: string;
  readonly runner?: CommandRunner;
  readonly version?: (known: KnownProgram) => Promise<string | null>;
  readonly check?: (known: KnownProgram, cwd: string) => Promise<void>;
}

/** One run in progress. `done` never rejects. */
export interface UpdateRun<T> {
  readonly done: Promise<T>;
  cancel(): void;
}

export interface ProgramUpdater {
  update(state: ProgramState, plan: UpdatePlan): UpdateRun<UpdateResult>;
  /** Bring the version before the update back. */
  back(state: ProgramState, plan: UpdatePlan): UpdateRun<BackResult>;
}

export function programUpdater(options: UpdaterOptions): ProgramUpdater {
  const start = <T>(state: ProgramState, run: (deps: UpdateDeps) => Promise<T>): UpdateRun<T> => {
    const stop = new AbortController();
    const { known } = state;
    const done = run({
      runner: options.runner ?? shellRunner(),
      version: () => (options.version ?? programVersion)(known),
      // No chat starts `claude` itself: that it says its version is all there is to check.
      ...(known.inChats ? { check: () => (options.check ?? checkAnswers)(known, options.cwd) } : {}),
      signal: stop.signal,
    });
    return { done, cancel: () => stop.abort() };
  };
  return {
    update: (state, plan) => start(state, (deps) => runUpdate(plan, deps)),
    back: (state, plan) => start(state, (deps) => runBack(plan, deps)),
  };
}
