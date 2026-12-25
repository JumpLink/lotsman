/**
 * `lotsman auth` — trap 1 of the plan, given a command.
 *
 * Without this command `lotsman start` dies on `-32000 auth_required` with a stack trace instead of a
 * sentence. What it does about that is decided in `@lotsman/core`'s `auth.ts`: which of the two paths an
 * agent's `authMethods` allow, what the login command is, and the order the two handshakes run in. What
 * is here is the terminal: the flags, the lines, the exit codes, and the one thing a window would have
 * to do differently — running the login with **inherited stdio**, because a login that opens a browser
 * cannot open one from a process whose stdio is a pipe.
 */

import { _, fmt } from '../../i18n.ts';
import { spawn } from 'node:child_process';

import type { CommandModule } from 'yargs';

import {
  agentKey,
  arrangeAuth,
  currentSandboxFacts,
  describeAuthMethod,
  installCommandFor,
  toHostCommand,
  which,
  type AgentCommand,
  type LotsmanPaths,
} from '@lotsman/core';

import { forgetQuota } from '../../core/quota.ts';
import { agentForNew } from './choose.ts';
import { silentGate } from './gate.ts';
import { err, out, pickArgv } from './output.ts';

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'auth',
  describe: _('arrange the login an agent asked for, so a session does not die on -32000'),
  builder: (yargs) =>
    yargs
      .option('agent', {
        type: 'string',
        describe: _('which agent to log in (default: the bundled copy, else your own install)'),
      })
      .option('provider', {
        type: 'string',
        describe: _('Pi: the provider to sign in to (pi auth login <provider>)'),
      })
      .option('account', {
        type: 'string',
        describe: _('which of the agent’s accounts, by its id in the settings'),
      })
      .option('quiet', { type: 'boolean', describe: _("do not echo the agent's log lines") })
      .strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const quiet = pickArgv<boolean>(raw, 'quiet') === true;
    const resolved = agentForNew(paths, pickArgv<string>(raw, 'agent'), pickArgv<string>(raw, 'account'));
    if (!resolved) return;
    const launcher = resolved.command;
    if (resolved.isolation) {
      err(
        fmt(_('  a login here is kept in {data} and is not your own opencode login'), {
          data: resolved.isolation.data,
        }),
      );
    }
    if (!which(launcher.program)) {
      const install = installCommandFor(launcher.id);
      if (install !== null) {
        err(
          fmt(_('{program} is not on PATH — install it with `{install}`, then try again'), {
            program: launcher.program,
            install,
          }),
        );
        process.exitCode = 1;
        return;
      }
      err(
        fmt(_('{program} is not on PATH — install it, or point PATH at it, then try again'), {
          program: launcher.program,
        }),
      );
      process.exitCode = 1;
      return;
    }

    const result = await arrangeAuth({
      command: launcher,
      gate: silentGate(),
      runLogin: runInteractively,
      ...(pickArgv<string>(raw, 'provider') ? { provider: pickArgv<string>(raw, 'provider') } : {}),
      onLog: (line) => {
        if (!quiet) err(fmt(_('  [agent] {line}'), { line }));
      },
      onMethod: (method) => err(`  ${describeAuthMethod(method)}`),
      onStep: (message) => err(fmt(_('\n{message}'), { message })),
    });

    // `refused` too: the login ran and exited 0, so whose account it is now is not known.
    if (['authenticated', 'signed-in', 'refused'].includes(result.kind))
      forgetQuota(agentKey(launcher.id, launcher.account));

    switch (result.kind) {
      case 'none':
        out(fmt(_('{title} needs no authentication.'), { title: launcher.title }));
        return;
      case 'authenticated':
        out(
          result.viaLogin
            ? `logged in — ${launcher.title} accepted "${result.methodId}"`
            : `logged in — ${launcher.title} authenticated with "${result.methodId}"`,
        );
        return;
      case 'signed-in':
        out(fmt(_('signed in — {title} finished its own login'), { title: launcher.title }));
        return;
      case 'sign-in-elsewhere':
        out(result.hint);
        return;
      case 'unusable':
        err(_('the agent advertised an auth method without an id — nothing Lotsman can do with it'));
        process.exitCode = 1;
        return;
      case 'login-missing':
        err(
          `${result.command.program} is not on PATH — run \`${result.command.program} ${result.command.args.join(' ')}\` yourself`,
        );
        process.exitCode = 1;
        return;
      case 'login-failed':
        err(fmt(_('login command exited with {code} — not authenticated'), { code: result.code }));
        process.exitCode = result.code;
        return;
      case 'refused':
        err(fmt(_('the agent did not accept the login: {message}'), { message: result.message }));
        process.exitCode = 1;
        return;
    }
  },
});

/**
 * Run a command with stdio inherited from this process, and resolve with its exit code.
 *
 * Routed through the same host rewrite as the ACP channel (`agents/sandbox.ts`), because a login is a
 * host program for exactly the reason the agent is: it opens a browser and keeps its credentials under
 * the person's own home. A `lotsman auth` that only worked on a desktop install would be a second
 * version of the same bug.
 */
function runInteractively(command: AgentCommand): Promise<number> {
  return new Promise((resolve, reject) => {
    // `cwd`/`env` are read off the rewritten command for the same reason as in StdioChannel: on a
    // Flatpak they are the host's, carried in the argv, and re-applying them to `flatpak-spawn` would
    // place it in a directory that does not exist in the sandbox.
    const actual = toHostCommand(command, currentSandboxFacts());
    const child = spawn(actual.program, actual.args, {
      stdio: 'inherit',
      ...(actual.cwd ? { cwd: actual.cwd } : {}),
      ...(actual.env ? { env: { ...process.env, ...actual.env } } : {}),
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

export const authCommand = command;
