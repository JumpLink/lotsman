/**
 * Run one update and look whether it worked (ADR 0054).
 *
 * **An exit code is not believed.** Measured: `claude install <version>` of the older binary said
 * "successfully installed", ended with 0 and left the newer one in place; npm happily updates a prefix
 * nobody starts from. So the version is read again, and the agent has to answer `initialize` in a throwaway
 * process. Only then is it "updated".
 */

import { isNewerVersion } from './adapter-update.ts';
import type { UpdateCommand, UpdatePlan } from './program-update.ts';

/**
 * The one place an update command runs. Today it is the person's shell; installing without npm (#433
 * stage 2) replaces what is behind this and nothing else.
 */
export interface CommandRunner {
  /** Resolves with the exit code; rejects when it cannot start. `signal` ends it. */
  run(argv: readonly string[], signal: AbortSignal): Promise<number>;
}

export type UpdateResult =
  | { readonly kind: 'updated'; readonly from: string; readonly to: string }
  /** The command ended well and the program is still the old one. */
  | { readonly kind: 'unchanged'; readonly from: string }
  /** The new version is there and does not work; `to` is `null` when it does not even say its version. */
  | { readonly kind: 'broken'; readonly from: string; readonly to: string | null; readonly reason: string }
  | { readonly kind: 'failed'; readonly from: string; readonly code: number | null }
  /** The updater's program is not there (the shell's 127, or `ENOENT`). */
  | { readonly kind: 'no-program'; readonly from: string; readonly program: string }
  | { readonly kind: 'cancelled'; readonly from: string };

export interface UpdateDeps {
  readonly runner: CommandRunner;
  /** The program's version now, read afresh; `null` when it does not say. */
  readonly version: () => Promise<string | null>;
  /** Rejects when the agent does not answer. Absent where no chat starts the program. */
  readonly check?: () => Promise<void>;
  readonly signal: AbortSignal;
}

/** 127 is the shell's "command not found". */
const NOT_FOUND = 127;

type Ran = 'ran' | { readonly code: number | null; readonly missing: boolean };

async function runCommand(command: UpdateCommand, deps: UpdateDeps): Promise<Ran> {
  try {
    const code = await deps.runner.run(command.argv, deps.signal);
    return code === 0 ? 'ran' : { code, missing: code === NOT_FOUND };
  } catch (error) {
    return { code: null, missing: (error as { code?: unknown }).code === 'ENOENT' };
  }
}

/** `null` when it works. */
async function problem(deps: UpdateDeps, version: string | null): Promise<string | null> {
  if (version === null) return 'it does not say its version';
  try {
    await deps.check?.();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Never rejects. */
export async function runUpdate(plan: UpdatePlan, deps: UpdateDeps): Promise<UpdateResult> {
  const { from } = plan;
  const ran = await runCommand(plan.command, deps);
  const now = await deps.version().catch(() => null);
  // Looked at after a failure and a cancel too: an updater cut off half-way may have left nothing that runs.
  if (now === from) {
    if (deps.signal.aborted) return { kind: 'cancelled', from };
    if (ran === 'ran') return { kind: 'unchanged', from };
    return ran.missing
      ? { kind: 'no-program', from, program: plan.command.argv[0]! }
      : { kind: 'failed', from, code: ran.code };
  }
  const reason =
    (await problem(deps, now)) ??
    (isNewerVersion(now!, from) ? null : `it is ${now} now, not a newer version`);
  if (reason !== null) return { kind: 'broken', from, to: now, reason };
  return { kind: 'updated', from, to: now! };
}

export type BackResult = { readonly ok: true } | { readonly ok: false; readonly version: string | null };

/** Bring the earlier version back, and look whether it is there and answers. Never rejects. */
export async function runBack(plan: UpdatePlan, deps: UpdateDeps): Promise<BackResult> {
  if (plan.back !== null) await runCommand(plan.back, deps);
  const now = await deps.version().catch(() => null);
  if (now === plan.from && (await problem(deps, now)) === null) return { ok: true };
  return { ok: false, version: now };
}

/** How an update nobody watched went, and the way back where one was needed. */
export interface AloneResult {
  readonly result: UpdateResult;
  readonly back: BackResult | null;
}

/** Update, and take a version that does not work back at once. Never rejects. */
export async function runAlone(plan: UpdatePlan, deps: UpdateDeps): Promise<AloneResult> {
  const result = await runUpdate(plan, deps);
  if (result.kind !== 'broken') return { result, back: null };
  // The way back is not cut short by what ended the update: it is what makes the agent work again.
  return { result, back: await runBack(plan, { ...deps, signal: new AbortController().signal }) };
}

/** Whether the program says its version and answers. Never rejects. */
export async function worksNow(deps: UpdateDeps): Promise<boolean> {
  return (await problem(deps, await deps.version().catch(() => null))) === null;
}
