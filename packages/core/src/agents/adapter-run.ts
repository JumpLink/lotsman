/**
 * Runs an adapter install for real (ADR 0038 point 2): `installAdapter` with the person's shell PATH, no
 * stdio, and a way to stop it. Called by the surface only after the person said yes.
 *
 * No stdio at all, as with `runSignIn`: nothing npm prints can reach a widget, and the outcome is read
 * from the exit code alone.
 */

import { spawn, type ChildProcess } from 'node:child_process';

import { installAdapter, type AdapterInstallOptions, type AdapterInstallResult } from './adapter-setup.ts';
import { updateAdapter, type AdapterUpdate } from './adapter-update.ts';
import { readAdapterVersion } from './adapter-versions.ts';
import { currentSandboxFacts, isSandboxed, shellRunArgv, type SandboxFacts } from './sandbox.ts';

export interface AdapterInstallRun {
  /** Settles once; `null` when it was cancelled. Never rejects. */
  readonly done: Promise<AdapterInstallResult | null>;
  /** End npm. `done` then settles as `null`. */
  cancel(): void;
}

export interface AdapterInstallDeps {
  readonly spawn?: typeof spawn;
  readonly facts?: SandboxFacts;
}

export function runAdapterInstall(agentId: string, deps: AdapterInstallDeps = {}): AdapterInstallRun {
  return runNpm((options) => installAdapter(agentId, options), deps);
}

/** The update of one adapter (issue #433), run the same way as the install. */
export function runAdapterUpdate(update: AdapterUpdate, deps: AdapterInstallDeps = {}): AdapterInstallRun {
  return runNpm(
    (options) =>
      updateAdapter(update, {
        ...options,
        installedNow: () => readAdapterVersion(update.path, update.packageName),
      }),
    deps,
  );
}

function runNpm(
  invoke: (options: AdapterInstallOptions) => Promise<AdapterInstallResult>,
  deps: AdapterInstallDeps,
): AdapterInstallRun {
  const launch = deps.spawn ?? spawn;
  const facts = deps.facts ?? currentSandboxFacts();
  let child: ChildProcess | null = null;
  let cancelled = false;
  const run = (argv: readonly string[]): Promise<number> =>
    new Promise<number>((resolve, reject) => {
      const [program, ...args] = argv;
      try {
        child = launch(program!, args, { stdio: 'ignore' });
      } catch (error) {
        reject(error);
        return;
      }
      child.on('error', reject);
      child.on('exit', (code) => resolve(code ?? 1));
    });
  const done = invoke({
    run,
    sandboxed: isSandboxed(facts),
    wrap: (argv) => shellRunArgv(argv, facts),
  }).then((result) => (cancelled ? null : result));
  return {
    done,
    cancel: () => {
      cancelled = true;
      (child as ChildProcess | null)?.kill('SIGTERM');
    },
  };
}
