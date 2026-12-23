/**
 * Which agent a command starts — the shared step of `start`, `resume`, `cancel` and `auth`.
 *
 * An explicit `--agent` is the launcher as written, as before. With none, `resolveDefaultWithNote` picks the
 * available setting, else the bundled copy, else the person's own install. A session that recorded its agent gets that agent back
 * (`resolveRecorded`), never a fresh resolution. Each function prints its reason and sets the exit code
 * when it has nothing to return, so a handler only has to stop.
 */

import { _, fmt } from '../../i18n.ts';
import {
  FIRST_ACCOUNT,
  NO_AGENT_MESSAGE,
  describeResolved,
  requireLauncher,
  resolveDefaultWithNote,
  resolveRecorded,
  withContextLimit,
  type LotsmanPaths,
  type ResolvedAgent,
  type ResolvedSource,
} from '@lotsman/core';
import { resolveContext } from '../../core/agent-accounts.ts';
import { contextLimitSetting, readSettings } from '../../core/settings.ts';

import { err } from './output.ts';

/**
 * Announce the agent, and give its launcher the person's context limit (ADR 0020), the same one the
 * window passes: `start` and `resume` then compact where a chat in the window would.
 */
function announce(paths: LotsmanPaths, agent: ResolvedAgent): ResolvedAgent {
  const line = describeResolved(agent);
  if (line) err(fmt(_('  {line}'), { line }));
  const limit = contextLimitSetting(readSettings(paths.settingsFile).settings, agent.command.id);
  return { ...agent, command: withContextLimit(agent.command, limit) };
}

/**
 * An agent for a new session, or for `auth`: the explicit launcher, else the default resolution. `account`
 * is one of its further accounts (ADR 0056), and goes with an explicit launcher.
 */
export function agentForNew(
  paths: LotsmanPaths,
  explicit: string | undefined,
  account?: string,
): ResolvedAgent | null {
  if (account !== undefined && account !== FIRST_ACCOUNT) {
    if (explicit) return agentForRecorded(paths, explicit, 'host', account);
    err(_('--account goes with --agent: name the agent it belongs to'));
    process.exitCode = 1;
    return null;
  }
  if (explicit) {
    const command = requireLauncher(explicit);
    const limit = contextLimitSetting(readSettings(paths.settingsFile).settings, command.id);
    return { command: withContextLimit(command, limit), source: 'host', version: null, isolation: null };
  }
  const { settings, problem } = readSettings(paths.settingsFile);
  if (problem) err(fmt(_('  {problem}'), { problem }));
  const { agent: found, note } = resolveDefaultWithNote(
    { ...resolveContext(paths), remedy: `choose again with \`lotsman agents --use\`` },
    settings.agent,
  );
  if (note) err(fmt(_('  {note}'), { note }));
  if (!found) {
    err(NO_AGENT_MESSAGE);
    process.exitCode = 1;
    return null;
  }
  return announce(paths, found);
}

/**
 * The agent a recorded session names, on the copy that started it. `requireLauncher` first, so an unknown
 * id gets its menu; a copy that is gone prints why and sets the exit code.
 */
export function agentForRecorded(
  paths: LotsmanPaths,
  id: string,
  source: ResolvedSource | undefined,
  account?: string,
): ResolvedAgent | null {
  requireLauncher(id);
  const found = resolveRecorded(id, source, resolveContext(paths), account);
  if ('problem' in found) {
    err(found.problem);
    process.exitCode = 1;
    return null;
  }
  return announce(paths, found.agent);
}
