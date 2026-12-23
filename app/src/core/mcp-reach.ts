/**
 * Which MCP servers a session started by an agent gets, and how a running one asks for another (ADR 0052).
 *
 * **A session never gets a server its starter does not have, unless the person says yes.** A start says what
 * it wants by name; what goes beyond the starter's own servers is asked on the settings card. Otherwise a
 * session the person gave no mail server could start a child that has one and read it through that child.
 *
 * Pure, names only. The answers are for a model, in English and not translated; the question is the person's.
 */

import { markedAgent, mcpTitle, type AskAnswer, type McpOffer, type PersonAsk } from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import { OWN_MCP_NAME } from './own-mcp.ts';

export interface StartServers {
  /** What the new session starts with. */
  readonly names: readonly string[];
  /** Those among them its starter does not have: the person is asked first. */
  readonly asksFor: readonly string[];
}

/**
 * `wanted` is the start's `mcp` (name → on), already checked against `offers`; `starter` the names the
 * asking session has on. A server that is on by default and that the starter lacks is left out without a
 * question: nobody asked for it by name.
 */
export function startServers(
  offers: readonly McpOffer[],
  wanted: Readonly<Record<string, unknown>>,
  starter: readonly string[],
): StartServers {
  // The starter reached us through Lotsman's own server, so it has that one.
  const has = new Set([...starter, OWN_MCP_NAME]);
  const names: string[] = [];
  const asksFor: string[] = [];
  for (const { name, on } of offers) {
    const wish = wanted[name];
    if (wish === false || (wish !== true && !(on && has.has(name)))) continue;
    names.push(name);
    if (!has.has(name)) asksFor.push(name);
  }
  return { names, asksFor };
}

/** The servers as `lotsman_sessions_list` shows them, one line each. */
export function offerLines(offers: readonly McpOffer[], own: readonly string[]): string[] {
  const has = new Set([...own, OWN_MCP_NAME]);
  const what = (name: string): string => {
    const agent = markedAgent(name);
    return agent === null ? name : `${name} (the servers ${agent} starts from its own files; for it only)`;
  };
  return offers.map(
    ({ name, on }) =>
      `${what(name)}: ${on ? 'on' : 'off'} by default` +
      (has.has(name) ? '; you have it' : '; you do not have it, so a start with it asks the person first'),
  );
}

export const MAX_SERVER_REASON = 500;

/** The card in the asking chat: which server, and why in the agent's own words. */
export function serverAsk(name: string, why: string): PersonAsk {
  return {
    question:
      markedAgent(name) === null
        ? fmt(_('This session asks for the MCP server “{name}”.'), { name })
        : fmt(_('This session asks for the MCP servers from its agent’s own files ({name}).'), {
            name: mcpTitle(name),
          }),
    choices: [_('Switch It On'), _('No')],
    context: fmt(_('The agent says: {why}'), { why }),
  };
}

/** Only the first choice itself is a yes: words typed instead of it are not. */
export function serverAllowed(ask: PersonAsk, answer: AskAnswer): boolean {
  return answer.choice && answer.text === ask.choices[0];
}

/** What became of a yes: on from the next message, held back by background work, or not possible here. */
export type SwitchedOn = 'on' | 'waits' | 'impossible';

/** What the asking session is sent once the person has decided. No answer sends nothing: nobody decided. */
export function serverDecision(name: string, switched: SwitchedOn | null, answer: AskAnswer): string {
  switch (switched) {
    case 'on':
      return `[Lotsman] The person switched on the MCP server "${name}" for this session. Its tools are there from this message on. Go on with what you needed it for.`;
    case 'waits':
      return `[Lotsman] The person switched on the MCP server "${name}" for this session. It starts with the first message after your background work has ended, because starting it now would end that work.`;
    case 'impossible':
      return `[Lotsman] The person said yes to "${name}", but this agent cannot take a server into a running conversation. Tell them that a new session can have it.`;
    case null: {
      const words = answer.choice ? '' : ` They wrote: ${answer.text}`;
      return `[Lotsman] The MCP server "${name}" stays off: the person did not switch it on.${words} Do not ask for it again; go on without it, or say what you cannot do.`;
    }
  }
}
