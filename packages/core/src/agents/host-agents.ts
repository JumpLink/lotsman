/**
 * What to tell a person about an agent lotsman only ever starts from their own install.
 *
 * Keyed by launcher id and kept out of `AgentCommand`, so `launcher.ts` stays a table of programs. An
 * agent listed here signs in through its own tool, outside lotsman: lotsman starts no login for it and
 * says what to run instead. opencode is not listed, because lotsman can arrange its login.
 */

import {
  CLAUDE_COMMAND,
  CLAUDE_INSTALL_COMMAND,
  CLAUDE_SIGN_IN_PROGRAM,
  claudeSignInHint,
} from './claude.ts';
import { OPENCODE_COMMAND } from './opencode.ts';
import { PI_COMMAND, PI_INSTALL_COMMAND, piSignInHint } from './pi.ts';

interface HostAgentGuide {
  readonly installCommand: string;
  readonly signInHint: () => string;
  readonly setup: AdapterSetup;
}

/**
 * How to add the ACP adapter for an agent whose own program is installed (ADR 0038 point 2). The adapter
 * is never bundled: Claude's pulls in the Claude Agent SDK and with it Claude Code, which a product may
 * not ship without Anthropic's Commercial Terms. Installing it into the person's own npm prefix, on their
 * yes, is them installing it.
 */
export interface AdapterSetup {
  /** The agent's own program; found on PATH while the adapter is not, the adapter is what is missing. */
  readonly companion: string;
  /** npm packages for `npm install --global`: the adapter only, the companion is already there. */
  readonly packages: readonly string[];
}

const GUIDES: Readonly<Record<string, HostAgentGuide>> = {
  [CLAUDE_COMMAND.id]: {
    installCommand: CLAUDE_INSTALL_COMMAND,
    signInHint: claudeSignInHint,
    setup: { companion: 'claude', packages: ['@agentclientprotocol/claude-agent-acp'] },
  },
  [PI_COMMAND.id]: {
    installCommand: PI_INSTALL_COMMAND,
    signInHint: piSignInHint,
    setup: { companion: 'pi', packages: ['pi-acp'] },
  },
};

/** The adapter setup for this agent, or `null` when it has none (opencode speaks ACP itself). */
export function adapterSetupFor(agentId: string): AdapterSetup | null {
  return GUIDES[agentId]?.setup ?? null;
}

/** The sentence that replaces a login for this agent, or `null` when lotsman can arrange its login. */
export function signInHintFor(agentId: string): string | null {
  return GUIDES[agentId]?.signInHint() ?? null;
}

/** The agent's own login as a person types it, for a dialog that has no button for it; `null` for an unknown agent. */
export function signInTextFor(agentId: string): string | null {
  if (agentId === CLAUDE_COMMAND.id) return [CLAUDE_SIGN_IN_PROGRAM, 'auth', 'login'].join(' ');
  if (agentId === PI_COMMAND.id) return 'pi auth login <id>';
  return agentId === OPENCODE_COMMAND.id ? 'opencode auth login' : null;
}

/** The command that installs this agent's adapter, or `null` when lotsman has none to name. */
export function installCommandFor(agentId: string): string | null {
  return GUIDES[agentId]?.installCommand ?? null;
}

/** Adapters that are Node scripts (`#!/usr/bin/env node`): a missing or old Node breaks them before they speak. */
export function needsNode(agentId: string): boolean {
  return agentId === CLAUDE_COMMAND.id || agentId === PI_COMMAND.id;
}
