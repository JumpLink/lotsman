/**
 * Set up the ACP adapter of an agent that is installed without it (ADR 0038 point 2): Claude Code with
 * `claude` on PATH but no `claude-agent-acp`, Pi with `pi` but no `pi-acp`. Such an agent is shown, not
 * hidden, and its adapter is installed **only after the person said yes** — this module never asks, the
 * surface does, then calls {@link installAdapter}.
 */

import { adapterSetupFor } from './host-agents.ts';
import { agentLabel } from './new-chat.ts';
import type { AgentDetection } from './detect.ts';

export interface AdapterOffer {
  readonly id: string;
  readonly label: string;
  /** The command as a person would type it, for the question and for copying when npm is missing. */
  readonly command: string;
}

/** The agents that are installed but lack their adapter, in detection order. */
export function adaptersToInstall(detections: readonly AgentDetection[]): AdapterOffer[] {
  const out: AdapterOffer[] = [];
  for (const detection of detections) {
    const setup = detection.needsAdapter ? adapterSetupFor(detection.id) : null;
    if (setup === null) continue;
    out.push({
      id: detection.id,
      label: agentLabel(detection.id),
      command: npmArgv(setup.packages).join(' '),
    });
  }
  return out;
}

function npmArgv(packages: readonly string[]): string[] {
  return ['npm', 'install', '--global', ...packages];
}

export type AdapterInstallResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: 'failed' | 'no-npm' | 'unknown'; readonly code: number | null };

export interface AdapterInstallOptions {
  /**
   * Runs the final argv and resolves with its exit code; rejects when it cannot start. The caller wraps
   * the npm argv in the person's shell (`shellRunArgv`) — this module stays free of child processes.
   */
  readonly run: (argv: readonly string[]) => Promise<number>;
  readonly sandboxed: boolean;
  /** `shellRunArgv`, injected so a test sees the argv; defaults to running npm as it is / via flatpak-spawn. */
  readonly wrap?: (argv: readonly string[]) => string[];
}

/** 127 is the shell's "command not found": the person's shell has no npm. */
const NOT_FOUND = 127;

/** Install the adapter of `agentId`. Classified by exit code and spawn error code, never by output. */
export async function installAdapter(
  agentId: string,
  options: AdapterInstallOptions,
): Promise<AdapterInstallResult> {
  const setup = adapterSetupFor(agentId);
  if (setup === null) return { ok: false, kind: 'unknown', code: null };
  const npm = npmArgv(setup.packages);
  const argv = options.wrap
    ? options.wrap(npm)
    : options.sandboxed
      ? ['flatpak-spawn', '--host', ...npm]
      : npm;
  let code: number;
  try {
    code = await options.run(argv);
  } catch (error) {
    const missing = (error as { code?: unknown }).code === 'ENOENT';
    return { ok: false, kind: missing ? 'no-npm' : 'failed', code: null };
  }
  if (code === 0) return { ok: true };
  return { ok: false, kind: code === NOT_FOUND ? 'no-npm' : 'failed', code };
}
