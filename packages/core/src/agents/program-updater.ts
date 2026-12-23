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
  runAlone,
  runBack,
  runUpdate,
  worksNow,
  type AloneResult,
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
  const agent = { command, cwd, timeoutMs: CHECK_TIMEOUT_MS, whileUpdating: true };
  await withThrowawayAgent(agent, async (client, meta) => {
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
  /**
   * Waits until no other Lotsman updates anything, and returns what lets the next one in; `null` when
   * `signal` ended the wait. Absent: nobody else can be updating.
   */
  readonly lock?: (agentId: string, signal: AbortSignal) => Promise<(() => void) | null>;
  /** A run begins and ends; what a process that dies in between leaves behind. */
  readonly began?: (state: ProgramState, plan: UpdatePlan) => () => void;
}

/** One run in progress. `done` never rejects. */
export interface UpdateRun<T> {
  readonly done: Promise<T>;
  cancel(): void;
}

/**
 * Nothing was changed. `unwell`: the installed version does not work already, so whether the new one is to
 * blame could not be told afterwards.
 */
export type NotBegun = 'not-now' | 'unwell';

export interface ProgramUpdater {
  update(state: ProgramState, plan: UpdatePlan): UpdateRun<UpdateResult>;
  /** Bring the version before the update back. */
  back(state: ProgramState, plan: UpdatePlan): UpdateRun<BackResult>;
  /**
   * Update with nobody watching (ADR 0054): a version that does not work is taken back at once. `still` is
   * asked once nobody else updates: what held before the wait may not hold after it.
   */
  alone(state: ProgramState, plan: UpdatePlan, still: () => boolean): UpdateRun<AloneResult | NotBegun>;
  /** Whether what is installed now works, without changing anything. */
  works(state: ProgramState): Promise<boolean>;
}

export function programUpdater(options: UpdaterOptions): ProgramUpdater {
  const deps = ({ known }: ProgramState, signal: AbortSignal): UpdateDeps => ({
    runner: options.runner ?? shellRunner(),
    version: () => (options.version ?? programVersion)(known),
    // No chat starts `claude` itself: that it says its version is all there is to check.
    ...(known.inChats ? { check: () => (options.check ?? checkAnswers)(known, options.cwd) } : {}),
    signal,
  });
  const start = <T>(
    state: ProgramState,
    plan: UpdatePlan,
    run: (deps: UpdateDeps) => Promise<T>,
    stopped: T,
    refused: (deps: UpdateDeps) => Promise<T | null> = async () => null,
  ): UpdateRun<T> => {
    const stop = new AbortController();
    const go = async (): Promise<T> => {
      const release = options.lock ? await options.lock(state.known.agentId, stop.signal) : () => {};
      if (release === null) return stopped;
      let ended: (() => void) | undefined;
      try {
        const it = deps(state, stop.signal);
        const no = await refused(it);
        if (no !== null) return no;
        ended = options.began?.(state, plan);
        return await run(it);
      } finally {
        ended?.();
        release();
      }
    };
    return { done: go(), cancel: () => stop.abort() };
  };
  return {
    update: (state, plan) =>
      start(state, plan, (it) => runUpdate(plan, it), { kind: 'cancelled', from: plan.from }),
    back: (state, plan) => start(state, plan, (it) => runBack(plan, it), { ok: false, version: plan.to }),
    alone: (state, plan, still) =>
      start<AloneResult | NotBegun>(
        state,
        plan,
        (it) => runAlone(plan, it),
        'not-now',
        async (it) => (!still() ? 'not-now' : (await worksNow(it)) ? null : 'unwell'),
      ),
    works: (state) => worksNow(deps(state, new AbortController().signal)),
  };
}
