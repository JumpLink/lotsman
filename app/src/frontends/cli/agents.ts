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

import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

import { _, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import {
  AGENT_UPDATE_MODES,
  AgentInstallError,
  BUNDLED_AGENTS,
  DEFAULT_AGENT,
  LAUNCHERS,
  adaptersToInstall,
  NO_AGENT_REMEDY,
  describeChoice,
  detectAgents,
  distFor,
  effectiveCatalog,
  gatherAgentFacts,
  gatherPrograms,
  installAgent,
  isInstalled,
  launcherIds,
  KNOWN_PROGRAMS,
  ownerLine,
  knownProgramName,
  recordLine,
  resolveAgent,
  resolveDefaultWithNote,
  resolveRecorded,
  selectPrograms,
  updateRecord,
  withThrowawayAgent,
  type AgentCommand,
  type AgentDetection,
  type AgentUpdateMode,
  type LotsmanPaths,
  type ProgramState,
  type ProgramUpdater,
  type ResolveContext,
  type ThrowawayAgent,
  type UpdateRecord,
} from '@lotsman/core';
import {
  agentUpdatesSetting,
  parseChoiceSpec,
  readSettings,
  saveSettings,
  withAgent,
  withAgentUpdates,
  type Settings,
} from '../../core/settings.ts';

import { err, out, pickArgv } from './output.ts';
import { resolveContext } from '../../core/agent-accounts.ts';
import { adapterVersionsFile, listenPaths, optionsProbeDir } from '../../core/paths.ts';
import { sharedUpdater } from '../../core/update-service.ts';
import {
  readUpdateRecords,
  saveUpdateRecord,
  updateRecordsFile,
  type UpdateRecords,
} from '../../core/update-records.ts';

const SOURCE_LABEL = { host: 'host', bundled: 'bundled', none: 'not found' } as const;

/** The table and the closing line, as text. Pure: the detections are an argument. */
export function agentsReport(
  launchers: readonly AgentCommand[],
  detections: readonly AgentDetection[],
  chosen: AgentDetection | null,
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
  lines.push('');
  lines.push(
    chosen
      ? `lotsman would use: ${chosen.id} (${SOURCE_LABEL[chosen.source]}, ${chosen.path}${chosen.version ? `, ${chosen.version}` : ''})`
      : `lotsman would use: none — no agent is available — ${NO_AGENT_REMEDY}`,
  );
  return lines;
}

/**
 * The agents' own programs and their adapters (ADR 0054): version, what is newer and who updates it, one
 * line each. Pure.
 */
export function versionsReport(states: readonly ProgramState[], records: UpdateRecords = {}): string[] {
  if (states.length === 0) return [];
  const rows = states.map((state) => {
    const { known, plan, version, latest } = state;
    const facts = [
      plan
        ? `update available: ${plan.from} → ${plan.to} (lotsman agents --update ${known.key}, or: ${plan.command.display})`
        : latest === null
          ? null
          : 'up to date',
      ownerLine(state),
      state.updatesItself ? 'updates itself, unless you turned that off' : null,
      state.carries === null ? null : `runs Claude Code ${state.carries}, the one inside it, in every chat`,
      records[known.key] ? recordLine(records[known.key]!) : null,
    ];
    return [known.key, version ?? 'unknown', facts.filter((fact) => fact !== null).join('; ')];
  });
  const widths = [0, 1].map((column) => Math.max(...rows.map((row) => row[column]!.length)));
  return [
    'versions:',
    ...rows.map(
      ([key, version, facts]) => `  ${key!.padEnd(widths[0]!)}  ${version!.padEnd(widths[1]!)}  ${facts}`,
    ),
    '',
  ];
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
 * `--check [id]`: does this agent start? The way a chat starts it, up to an open session, and then it ends. No
 * message is sent, so it costs nothing. CI does this with the shipped opencode (`scripts/check-shipped-agent`):
 * 0.6 to 0.8.0 shipped one that did not start, and nothing had tried. Returns the exit code.
 */
export async function checkAgent(
  spec: string,
  context: ResolveContext,
  setting: Settings['agent'],
  cwd: string,
  open?: ThrowawayAgent['open'],
): Promise<number> {
  const parsed = spec === '' ? { choice: null } : parseChoiceSpec(spec, launcherIds());
  if ('problem' in parsed) {
    err(parsed.problem);
    return 1;
  }
  const { choice } = parsed;
  const found = choice
    ? resolveRecorded(choice.id, choice.source, context)
    : { agent: resolveDefaultWithNote(context, setting).agent };
  if ('problem' in found || found.agent === null) {
    err('problem' in found ? found.problem : NO_AGENT_REMEDY);
    return 1;
  }
  const { command: agent, source, version } = found.agent;
  const name = `${agent.id} (${[SOURCE_LABEL[source], version].filter(Boolean).join(', ')})`;
  try {
    await withThrowawayAgent({ command: agent, cwd, ...(open ? { open } : {}) }, async (client, meta) => {
      const { sessionId } = await client.newSession({ cwd, mcpServers: [], ...meta });
      if (client.supportsCloseSession) await client.closeSession({ sessionId }).catch(() => undefined);
    });
  } catch (error) {
    err(
      fmt(_('{agent} did not start: {reason}'), {
        agent: name,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    return 1;
  }
  out(fmt(_('{agent} starts and opens a session'), { agent: name }));
  return 0;
}

export interface UpdateTerminal {
  readonly updater: ProgramUpdater;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly record: (key: string, record: UpdateRecord) => void;
}

/**
 * `--update <id>`: bring that agent and its adapter to their newest versions (ADR 0054), or only one of
 * them with `<id>:adapter`. It changes the person's own programs, so they are asked first with the exact
 * command, once per program; `--yes` skips that question. The way back is always asked: a yes to an update
 * is not one to a downgrade. Returns the exit code.
 */
export async function updatePrograms(
  states: readonly ProgramState[],
  selector: string,
  yes: boolean,
  terminal: UpdateTerminal,
): Promise<number> {
  const known = KNOWN_PROGRAMS.some((entry) => entry.key === selector || entry.agentId === selector);
  if (!known) {
    err(
      fmt(_('no agent called {id}; try one of: {ids}'), {
        id: selector,
        ids: KNOWN_PROGRAMS.map((entry) => entry.key).join(', '),
      }),
    );
    return 1;
  }
  const selected = selectPrograms(states, selector);
  if (selected.length === 0) {
    err(fmt(_('{id} is not installed'), { id: selector }));
    return 1;
  }
  let code = 0;
  for (const state of selected) code = Math.max(code, await updateOne(state, yes, terminal));
  return code;
}

async function updateOne(state: ProgramState, yes: boolean, terminal: UpdateTerminal): Promise<number> {
  const { plan, known } = state;
  const name = knownProgramName(known);
  if (plan === null) {
    out(
      state.latest === null
        ? `${name} ${state.version ?? ''}: ${ownerLine(state)}`
        : fmt(_('{name} {version} is up to date'), { name, version: state.version ?? '' }),
    );
    return 0;
  }
  const question = fmt(_('Update {name} from {from} to {to} with "{command}"?'), {
    name,
    from: plan.from,
    to: plan.to,
    command: plan.command.display,
  });
  if (!yes && !(await terminal.confirm(question))) {
    err(fmt(_('{name} was not updated; pass --yes to confirm without asking'), { name }));
    return 1;
  }
  const result = await terminal.updater.update(state, plan).done;
  const record = updateRecord(result, new Date().toISOString());
  if (record) terminal.record(known.key, record);
  switch (result.kind) {
    case 'updated':
      out(fmt(_('updated {name} from {from} to {to}'), { name, from: result.from, to: result.to }));
      return 0;
    case 'unchanged':
      err(
        fmt(_('the updater finished, but {path} is still {version}'), {
          path: state.path,
          version: result.from,
        }),
      );
      return 1;
    case 'no-program':
      err(
        fmt(_('{program} was not found; run this yourself: {command}'), {
          program: result.program,
          command: plan.command.display,
        }),
      );
      return 1;
    case 'failed':
    case 'cancelled':
      err(
        fmt(_('the update did not finish; run this yourself: {command}'), { command: plan.command.display }),
      );
      return 1;
    case 'broken':
      err(
        fmt(_('{name} does not work after the update: {reason}'), {
          name,
          reason: result.reason,
        }),
      );
  }
  if (plan.back === null) return 1;
  const back = fmt(_('Go back to {version} with "{command}"?'), {
    version: plan.from,
    command: plan.back.display,
  });
  if (!(await terminal.confirm(back))) {
    err(fmt(_('to go back yourself: {command}'), { command: plan.back.display }));
    return 1;
  }
  const returned = await terminal.updater.back(state, plan).done;
  const at = new Date().toISOString();
  if (returned.ok) {
    terminal.record(known.key, { at, outcome: 'reverted', from: result.to ?? plan.to, to: plan.from });
    out(fmt(_('{name} is back at {version}'), { name, version: plan.from }));
  } else {
    err(fmt(_('going back did not work; run this yourself: {command}'), { command: plan.back.display }));
  }
  return 1;
}

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'agents',
  describe: _('list the agent launchers Lotsman knows how to start'),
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
      .option('check', {
        type: 'string',
        describe: _('start an agent and end it again, without a message: <id>, <id>:host or <id>:bundled'),
      })
      .option('update', {
        type: 'string',
        describe: _('update an agent and its adapter: <id>, or only <id>:adapter (opencode, claude, pi)'),
      })
      .option('updates', {
        type: 'string',
        choices: AGENT_UPDATE_MODES,
        describe: _('what to do about newer versions: off, tell, or auto (install them by itself)'),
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
    const check = pickArgv<string>(argv as Record<string, unknown>, 'check');
    if (check !== undefined) {
      const cwd = optionsProbeDir();
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      process.exitCode = await checkAgent(
        check,
        // In a Flatpak the host is asked only where the answer matters.
        resolveContext(paths, true, !check.endsWith(':bundled')),
        readSettings(file).settings.agent,
        cwd,
      );
      return;
    }
    const updates = pickArgv<AgentUpdateMode>(argv as Record<string, unknown>, 'updates');
    if (updates !== undefined) {
      const { backup } = saveSettings(file, withAgentUpdates(readSettings(file).settings, updates));
      if (backup) err(fmt(_('the earlier settings file was moved to {backup}'), { backup }));
    }
    const { settings, problem } = readSettings(file);
    const catalog = effectiveCatalog(paths.dataDir);
    const records = updateRecordsFile(listenPaths().stateDir);
    const look = { cacheFile: adapterVersionsFile(), bundled: catalog };
    let states = await gatherPrograms(look);
    const update = pickArgv<string>(argv as Record<string, unknown>, 'update');
    if (update !== undefined) {
      const code = await updatePrograms(
        states,
        update,
        pickArgv<boolean>(argv as Record<string, unknown>, 'yes') === true,
        {
          updater: sharedUpdater(),
          confirm,
          record: (key, record) => saveUpdateRecord(records, key, record),
        },
      );
      if (code !== 0) {
        process.exitCode = code;
        return;
      }
      states = await gatherPrograms(look);
    }
    // After an update: it may have changed what is found below.
    const facts = gatherAgentFacts(LAUNCHERS, undefined, undefined, catalog);
    const detections = detectAgents(facts, catalog);
    const { detection: chosen, note } = resolveAgent({
      setting: settings.agent,
      detections,
      catalog,
      bundledAvailable: (id) => facts.find((fact) => fact.id === id)?.bundledExists === true,
    });
    for (const line of versionsReport(states, readUpdateRecords(records))) out(line);
    out(fmt(_('updates of agents: {mode}'), { mode: agentUpdatesSetting(settings) }));
    for (const line of agentsReport(LAUNCHERS, detections, chosen)) out(line);
    for (const line of settingsReport(file, settings, problem)) out(line);
    if (note) err(note);
    err(_('* the default for --agent'));
  },
});

export const agentsCommand = command;
