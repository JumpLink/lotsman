/**
 * Which version of an agent program is installed, cheaply: the `package.json` of the npm package it
 * links into, else its `--version`. The adapters come from npm, and `pi-acp --version` prints nothing.
 */
import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { parseVersionOutput } from './detect.ts';
import { currentSandboxFacts, toHostCommand } from './sandbox.ts';
import type { AgentCommand } from './stdio.ts';

const VERSION_TIMEOUT_MS = 5000;

/** The `version` of the npm package `path` resolves into, or `null` when it is in none or unreadable. */
export function packageVersionOf(path: string): string | null {
  try {
    const root = /^.*[/\\]node_modules[/\\](?:@[^/\\]+[/\\])?[^/\\]+/.exec(realpathSync(path))?.[0];
    if (!root) return null;
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/** `path`'s version without blocking; `null` when neither way tells. Inside a Flatpak it asks the host. */
export function agentVersion(
  command: AgentCommand,
  path: string,
  /** `false` asks the program itself in any case: does it start? */
  trustPackage = true,
): Promise<string | null> {
  const fromPackage = trustPackage ? packageVersionOf(path) : null;
  if (fromPackage !== null) return Promise.resolve(fromPackage);
  const run = toHostCommand({ ...command, program: path, args: ['--version'] }, currentSandboxFacts());
  return new Promise((resolve) => {
    try {
      const child = execFile(
        run.program,
        [...run.args],
        { encoding: 'utf8', timeout: VERSION_TIMEOUT_MS, env: { ...process.env, ...run.env } },
        (error, stdout) => resolve(error ? null : parseVersionOutput(String(stdout))),
      );
      child.stdin?.end();
    } catch {
      resolve(null);
    }
  });
}
