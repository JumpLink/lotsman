/**
 * The person's shell PATH, for a process that was not started from that shell.
 *
 * `lotsman listen` runs as a systemd user service, and since it hosts the window's sessions it is the
 * process that starts every agent. systemd hands it the user manager's PATH — `/usr/bin` and little else
 * — while the agents live where the person's rc put them: `pi-acp` under `~/.nvm`, opencode in
 * `~/.opencode/bin`. Measured: after a restart every recorded session failed with "not found here",
 * although `which pi-acp` in a terminal found it. So the service asks the person's shell once, at start,
 * the same way a Flatpak asks the host (`sandbox.ts`).
 */

import { spawnSync } from 'node:child_process';

import { currentSandboxFacts, isSandboxed, shellPathArgv, type SandboxFacts } from './sandbox.ts';

/** A shell whose rc blocks gets this long; then the PATH stays as it was. */
const SHELL_PATH_TIMEOUT_MS = 5000;

/**
 * The shell's entries first, then every entry of `current` the shell does not have. The shell wins the
 * order because a terminal is where the person checked that `pi` works; the current entries stay, because
 * the process may have been given something on purpose (the gjsify shim directory). Empty entries are
 * dropped: in a POSIX PATH an empty entry means the working directory, which nobody asked for here.
 */
export function mergePath(shell: string, current: string): string {
  const entries: string[] = [];
  for (const entry of [...shell.split(':'), ...current.split(':')]) {
    if (entry !== '' && !entries.includes(entry)) entries.push(entry);
  }
  return entries.join(':');
}

/**
 * The PATH the person's shell prints, or `null` when it could not be read: no clean exit, a timeout, or
 * output without a single path-shaped entry. The last line counts, because an rc may print.
 */
export function readShellPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const result = spawnSync('/bin/sh', shellPathArgv(), {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: SHELL_PATH_TIMEOUT_MS,
  });
  if (result.status !== 0) return null;
  const last = (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
  return last !== undefined && last.includes('/') ? last : null;
}

/**
 * Put the person's shell PATH in front of `env.PATH`. Returns whether anything changed. Nothing happens in
 * a Flatpak, where every agent already starts through the host's shell, nor on Windows, which has no
 * `/bin/sh` to ask.
 */
export function adoptShellPath(
  env: NodeJS.ProcessEnv = process.env,
  facts: SandboxFacts = currentSandboxFacts(),
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (isSandboxed(facts) || platform === 'win32') return false;
  const shell = readShellPath(env);
  if (shell === null) return false;
  const current = env['PATH'] ?? '';
  const merged = mergePath(shell, current);
  if (merged === current) return false;
  env['PATH'] = merged;
  return true;
}
