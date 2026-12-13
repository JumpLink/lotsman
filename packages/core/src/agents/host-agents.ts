/**
 * What to tell a person about an agent lotsman only ever starts from their own install.
 *
 * Keyed by launcher id and kept out of `AgentCommand`, so `launcher.ts` stays a table of programs. An
 * agent listed here signs in through its own tool, outside lotsman: lotsman starts no login for it and
 * says what to run instead. opencode is not listed, because lotsman can arrange its login.
 */

import { CLAUDE_COMMAND, CLAUDE_INSTALL_COMMAND, claudeSignInHint } from './claude.ts';
import { PI_COMMAND, PI_INSTALL_COMMAND, piSignInHint } from './pi.ts';

interface HostAgentGuide {
  readonly installCommand: string;
  readonly signInHint: () => string;
}

const GUIDES: Readonly<Record<string, HostAgentGuide>> = {
  [CLAUDE_COMMAND.id]: { installCommand: CLAUDE_INSTALL_COMMAND, signInHint: claudeSignInHint },
  [PI_COMMAND.id]: { installCommand: PI_INSTALL_COMMAND, signInHint: piSignInHint },
};

/** The sentence that replaces a login for this agent, or `null` when lotsman can arrange its login. */
export function signInHintFor(agentId: string): string | null {
  return GUIDES[agentId]?.signInHint() ?? null;
}

/** The command that installs this agent's adapter, or `null` when lotsman has none to name. */
export function installCommandFor(agentId: string): string | null {
  return GUIDES[agentId]?.installCommand ?? null;
}

/** Adapters that are Node scripts (`#!/usr/bin/env node`): a missing or old Node breaks them before they speak. */
export function needsNode(agentId: string): boolean {
  return agentId === CLAUDE_COMMAND.id || agentId === PI_COMMAND.id;
}
