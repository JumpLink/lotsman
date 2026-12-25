/**
 * The `lotsman` binary.
 *
 * The yargs chrome is copied from curlew's entrypoint, including the three comments that explain
 * the non-obvious options — they are not decoration, each one fixes a failure that a plain yargs
 * setup produces *on GJS specifically*:
 *
 * - `strictCommands()`, because an unmatched command on GJS leaves the main loop running forever
 *   (a hang), where on Node it would exit 0. Two different bugs for one typo.
 * - `locale('en')`, because yargs otherwise translates its own chrome from `$LANG` while every
 *   `describe` string stays English, so a German shell got a half-German help screen.
 * - `fail(false)` plus the `try`/`catch` around `parse()`, because yargs can throw
 *   synchronously for a nested `demandCommand` failure; on GJS that surfaces as an opaque "Module
 *   threw an exception" and the hint would be printed twice.
 */

import './i18n-gettext.ts';

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';

import {
  agentsCommand,
  answerCommand,
  runCommand,
  statusCommand,
  tasksCommand,
  authCommand,
  cancelCommand,
  devicesCommand,
  loginCommand,
  mcpCommand,
  providerCommand,
  questionsCommand,
  resumeCommand,
  rewindCommand,
  listenCommand,
  sessionsCommand,
  startCommand,
} from './frontends/cli/index.ts';
import { _ } from './i18n.ts';
import { builtVersion, dirNameFor, profileForRun, useRunProfile } from './core/build-profile.ts';
import { gjsMainLoop, runMain } from './core/main.ts';
import { migratedPaths } from './core/migrate.ts';
import { listenPaths } from './core/paths.ts';
import { shareAgentUse } from './core/agent-use.ts';
import { installAcpTrace } from './core/acp-trace.ts';
import { installSessionScopes } from './core/session-scopes.ts';
import { installSessionTmp } from './core/session-tmp.ts';

// The one place the process environment becomes paths; everything below is handed them. The
// one-time move from the directories lotsman wrote happens here too (`core/migrate.ts`), and its
// notes go to stderr: a directory that moved — or could not be moved — is something *about* the
// answer, never the answer a pipe is reading.
// `--profile development` (or LOTSMAN_PROFILE) points a default-profile bundle at the development window's
// directories, so `lotsman listen --profile development` serves the window of `build:app:dev` (ADR 0030).
const profile = profileForRun(process.argv.slice(2));
useRunProfile(profile);
const { paths, notes } = migratedPaths(process.env, profile);
const listen = listenPaths(process.env, dirNameFor(profile));
installAcpTrace(listen.stateDir);
installSessionScopes();
installSessionTmp(listen.stateDir, (line) => console.error(`lotsman: ${line}`));
shareAgentUse();
for (const note of notes) console.error(`lotsman: ${note}`);

function reportError(err: unknown): void {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}

const parseArgs = () => {
  const cli = yargs(hideBin(process.argv))
    .option('profile', {
      type: 'string',
      choices: ['default', 'development'],
      describe: _('use the directories of this build profile (development: the window of build:app:dev)'),
      global: true,
    })
    .command(startCommand(paths))
    .command(sessionsCommand(paths))
    .command(resumeCommand(paths))
    .command(rewindCommand(paths))
    .command(cancelCommand(paths))
    .command(authCommand(paths))
    .command(loginCommand(paths))
    .command(providerCommand(paths))
    .command(agentsCommand(paths))
    .command(listenCommand(paths, listen))
    .command(questionsCommand(paths, listen))
    .command(answerCommand(paths, listen))
    .command(runCommand(paths, listen))
    .command(tasksCommand(paths, listen))
    .command(statusCommand(paths, listen))
    .command(mcpCommand(paths, listen))
    .command(devicesCommand(listen))
    .demandCommand(1, 'Please provide a command — `lotsman --help` lists them all.')
    .strictCommands()
    .scriptName('lotsman')
    .locale('en')
    .help()
    .fail(false)
    .exitProcess(false);
  // yargs reads `version` from a package.json found by walking up from the bundle; an installed package
  // has none there, so `--version` printed "unknown". A shipped build bakes the version in; a checkout
  // build has none and keeps yargs' own lookup, which finds the checkout's package.json.
  return (builtVersion === undefined ? cli : cli.version(builtVersion)).parseAsync();
};

let parsed: ReturnType<typeof parseArgs>;
try {
  parsed = parseArgs();
} catch (err) {
  // yargs threw instead of rejecting — see the note in the file header.
  reportError(err);
  process.exit(1);
}

// No top-level `await`: on GJS it makes the entry module spin a core while a command only waits.
runMain(parsed, {
  loop: gjsMainLoop(),
  exit: (code) => process.exit(code),
  report: reportError,
  exitCode: () => (typeof process.exitCode === 'number' ? process.exitCode : undefined),
});
