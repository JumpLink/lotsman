/**
 * The Claude Code launcher.
 *
 * Lotsman starts the person's own `claude-agent-acp` (npm `@agentclientprotocol/claude-agent-acp`,
 * Apache-2.0), which drives the Claude Agent SDK and the person's own Claude Code login. It is never
 * bundled and never installed by lotsman: Anthropic's terms require the Commercial Terms for shipping
 * Claude Code inside a product ([docs/claude-code.md](../../../../docs/claude-code.md)).
 *
 * There is no login command here on purpose. Signing in to Claude is Anthropic's own flow, in `claude`,
 * in a terminal; lotsman never opens, proxies or stores it. `CLAUDE_SIGN_IN_HINT` is the sentence that
 * replaces a login.
 */

import { _ } from '../i18n.ts';
import type { AgentCommand } from './stdio.ts';

export const CLAUDE_COMMAND: AgentCommand = {
  id: 'claude',
  title: 'Claude Code (claude-agent-acp)',
  program: 'claude-agent-acp',
  args: [],
};

/** The program a person runs to sign in. Named in the hint, never run by lotsman. */
export const CLAUDE_SIGN_IN_PROGRAM = 'claude';

/** What `lotsman auth` and the login dialog say instead of running a Claude login. Built per call, so it translates. */
export function claudeSignInHint(): string {
  return _(
    'Claude Code signs in through its own flow: run `claude` in a terminal and sign in there, or set ' +
      'ANTHROPIC_API_KEY (the documented way for tools built on the Agent SDK). lotsman never handles a Claude login.',
  );
}

/** Where to get the adapter. Shown when it is not on PATH. */
export const CLAUDE_INSTALL_COMMAND = 'npm install --global @agentclientprotocol/claude-agent-acp';
