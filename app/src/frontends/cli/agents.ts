/**
 * `lotsman agents` — the launchers, and whether their binary is there.
 *
 * A small command with one job: make "not installed" and "broken" different sentences. Both look
 * identical from the outside until you know whether the binary exists, and the fix for each is
 * nothing alike. The SOURCE column says where a usable one came from — the person's own install
 * (`host`) or the copy shipped inside this build (`bundled`) — and the last line names the one lotsman
 * would start now. An agent whose own program is there but whose ACP adapter is not says so, with the
 * command that installs the adapter.
 */

import { createInterface } from 'node:readline/promises';

import { _, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import {
  AgentInstallError,
  BUNDLED_AGENTS,
  DEFAULT_AGENT,
  LAUNCHERS,
  adapterPackageFor,
  adaptersToInstall,
  NO_AGENT_REMEDY,
  describeChoice,
  detectAgents,
  distFor,
  effectiveCatalog,
  gatherAdapterUpdates,
  gatherAgentFacts,
  installAgent,
  isInstalled,
  launcherIds,
  resolveAgent,
  runAdapterUpdate,
  type AdapterUpdate,
  type AgentCommand,
  type AgentDetection,
  type LotsmanPaths,
} from '@lotsman/core';
import {
  parseChoiceSpec,
  readSettings,
  saveSettings,
  withAgent,
  type Settings,
} from '../../core/settings.ts';

import { err, out, pickArgv } from './output.ts';
import { adapterVersionsFile } from '../../core/paths.ts';

const SOURCE_LABEL = { host: 'host', bundled: 'bundled', none: 'not found' } as const;

/** The table and the closing line, as text. Pure: the detections are an argument. */
export function agentsReport(
  launchers: readonly AgentCommand[],
  detections: readonly AgentDetection[],
  chosen: AgentDetection | null,
  updates: readonly AdapterUpdate[] = [],
): string[] {
  const rows = [['AGENT', 'PROGRAM', 'SOURCE', 'STATE', 'COMMAND']];
  // Installed without its ACP adapter (ADR 0038 point 2): a third case next to "there" and "not found",
  // with the command that sets it up, so the fix is on the screen.
  const adapters = adaptersToInstall(detections);
  for (const launcher of launchers) {
    const found = detections.find((entry) => entry.id === launcher.id);
    const adapter = adapters.find((offer) => offer.id === launcher.id);
    rows.push([
      `${launcher.id === DEFAULT_AGENT ? '*' : ' '}${launcher.id}`,
      launcher.program,
      adapter ? 'needs adapter' : SOURCE_LABEL[found?.source ?? 'none'],
      adapter ? `NEEDS ADAPTER: ${adapter.command}` : (found?.path ?? 'NOT FOUND'),
      launcher.args.join(' '),
    ]);
  }
  // Header and rows share one width per column, taken from the data: STATE holds a full path whose
  // length nothing bounds. The marker rides inside the AGENT cell, so the header's cell is indented to match.
  rows[0]![0] = ` ${rows[0]![0]}`;
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join(' ')
      .trimEnd(),
  );
  // An adapter behind the registry hides the agent's newer models (issue #433): said, with both ways out.
  for (const update of updates) {
    lines.push(
      `update available: ${update.id} adapter ${update.installed} → ${update.latest} ` +
        `(lotsman agents --update ${update.id}, or: ${update.command})`,
    );
  }
  lines.push('');
  lines.push(
    chosen
      ? `lotsman would use: ${chosen.id} (${SOURCE_LABEL[chosen.source]}, ${chosen.path}${chosen.version ? `, ${chosen.version}` : ''})`
      : `lotsman would use: none — no agent is available — ${NO_AGENT_REMEDY}`,
  );
  return lines;
}

/** Where the setting lives and what it says, as text. Pure: the file's content is an argument. */
export function settingsReport(file: string, settings: Settings, problem: string | null): string[] {
  const lines = [`setting: ${settings.agent ? describeChoice(settings.agent) : 'none (host, else bundled)'}`];
  lines.push(`settings file: ${file}`);
  if (problem) lines.push(`settings problem: ${problem}`);
  return lines;
}

/** Ask on the terminal; anything but an explicit yes is a no, and so is a closed stdin. */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^(y|yes|j|ja)$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/**
 * `--install [id]`: fetch the pinned copy of a catalog agent into the data directory. The download is a
 * program, so the person is asked first with its size; `--yes` is the explicit way to skip the question.
 * Returns the exit code.
 */
async function installFromCatalog(paths: LotsmanPaths, id: string, yes: boolean): Promise<number> {
  const entry = BUNDLED_AGENTS.find((candidate) => candidate.id === id);
  if (!entry) {
    err(fmt(_('no agent called {id} in the catalog'), { id }));
    return 1;
  }
  if (isInstalled(entry, paths.dataDir)) {
    out(fmt(_('{title} {version} is already installed'), { title: entry.title, version: entry.version }));
    return 0;
  }
  const dist = distFor(entry);
  if (dist === null) {
    err(fmt(_('{title} has no download for this platform'), { title: entry.title }));
    return 1;
  }
  const megabytes = Math.round(dist.size / 1_000_000);
  const question = fmt(_('Download {title} {version} ({megabytes} MB) from {url}?'), {
    title: entry.title,
    version: entry.version,
    megabytes: String(megabytes),
    url: dist.url,
  });
  if (!yes && !(await confirm(question))) {
    err(_('nothing was downloaded; pass --yes to confirm without asking'));
    return 1;
  }
  try {
    const program = await installAgent(entry, paths.dataDir);
    out(fmt(_('installed {program}'), { program }));
    return 0;
  } catch (error) {
    err(
      error instanceof AgentInstallError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error),
    );
    return 1;
  }
}

/**
 * `--update <id>`: bring that agent's adapter to the registry's latest version (issue #433). npm changes
 * the person's own packages, so they are asked first with the exact command; `--yes` skips the question.
 * Returns the exit code.
 */
async function updateFromRegistry(
  updates: readonly AdapterUpdate[],
  id: string,
  yes: boolean,
): Promise<number> {
  if (adapterPackageFor(id) === null) {
    err(fmt(_('{id} has no npm adapter to update'), { id }));
    return 1;
  }
  const update = updates.find((candidate) => candidate.id === id);
  if (!update) {
    out(fmt(_('no newer adapter for {id} is known'), { id }));
    return 0;
  }
  const question = fmt(_('Update the {id} adapter from {installed} to {latest} with "{command}"?'), {
    id,
    installed: update.installed,
    latest: update.latest,
    command: update.command,
  });
  if (!yes && !(await confirm(question))) {
    err(_('nothing was updated; pass --yes to confirm without asking'));
    return 1;
  }
  const result = await runAdapterUpdate(update).done;
  if (result?.ok) {
    out(fmt(_('updated the {id} adapter to {latest}'), { id, latest: update.latest }));
    return 0;
  }
  if (result?.ok === false && result.kind === 'elsewhere') {
    err(
      fmt(_('npm finished, but lotsman starts the {id} adapter from {path}, which npm did not change'), {
        id,
        path: update.path,
      }),
    );
    return 1;
  }
  err(
    result?.ok === false && result.kind === 'no-npm'
      ? fmt(_('npm was not found; run this yourself: {command}'), { command: update.command })
      : fmt(_('the update did not finish; run this yourself: {command}'), { command: update.command }),
  );
  return 1;
}

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'agents',
  describe: _('list the agent launchers lotsman knows how to start'),
  builder: (yargs) =>
    yargs
      .option('use', {
        type: 'string',
        describe: _('remember which agent to start: <id>, <id>:host, <id>:bundled, or none to clear'),
      })
      .option('install', {
        type: 'string',
        describe: _('download the pinned copy of a catalog agent for this user (default: opencode)'),
      })
      .option('update', {
        type: 'string',
        describe: _('update the npm adapter of an agent to its latest version (claude, pi)'),
      })
      .option('yes', {
        type: 'boolean',
        describe: _('do not ask before downloading or updating'),
      })
      .strict(),
  handler: async (argv) => {
    const file = paths.settingsFile;
    const install = pickArgv<string>(argv as Record<string, unknown>, 'install');
    if (install !== undefined) {
      const code = await installFromCatalog(
        paths,
        install === '' ? DEFAULT_AGENT : install,
        pickArgv<boolean>(argv as Record<string, unknown>, 'yes') === true,
      );
      if (code !== 0) {
        process.exitCode = code;
        return;
      }
    }
    const use = pickArgv<string>(argv as Record<string, unknown>, 'use');
    if (use !== undefined) {
      const parsed = parseChoiceSpec(use, launcherIds());
      if ('problem' in parsed) {
        err(parsed.problem);
        process.exitCode = 1;
        return;
      }
      try {
        const { backup } = saveSettings(file, withAgent(readSettings(file).settings, parsed.choice));
        if (backup) err(fmt(_('the earlier settings file was moved to {backup}'), { backup }));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        err(
          code ? `could not write ${file}: ${code}` : error instanceof Error ? error.message : String(error),
        );
        process.exitCode = 1;
        return;
      }
    }
    const { settings, problem } = readSettings(file);
    const catalog = effectiveCatalog(paths.dataDir);
    const facts = gatherAgentFacts(LAUNCHERS, undefined, undefined, catalog);
    const detections = detectAgents(facts, catalog);
    const { detection: chosen, note } = resolveAgent({
      setting: settings.agent,
      detections,
      catalog,
      bundledAvailable: (id) => facts.find((fact) => fact.id === id)?.bundledExists === true,
    });
    let updates = await gatherAdapterUpdates(detections, adapterVersionsFile());
    const update = pickArgv<string>(argv as Record<string, unknown>, 'update');
    if (update !== undefined) {
      const code = await updateFromRegistry(
        updates,
        update,
        pickArgv<boolean>(argv as Record<string, unknown>, 'yes') === true,
      );
      if (code !== 0) {
        process.exitCode = code;
        return;
      }
      updates = updates.filter((entry) => entry.id !== update);
    }
    for (const line of agentsReport(LAUNCHERS, detections, chosen, updates)) out(line);
    for (const line of settingsReport(file, settings, problem)) out(line);
    if (note) err(note);
    err(_('* the default for --agent'));
  },
});

export const agentsCommand = command;
