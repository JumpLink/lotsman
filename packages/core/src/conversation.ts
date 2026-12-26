/**
 * The record of a conversation that has just been opened with an agent.
 *
 * One function for `lotsman start` and the window, so the CLI and the GUI cannot drift about what a new
 * session looks like on disk: the title, which copy of the agent held it, where it ran, and how it is
 * put back in front of an agent (`reattach`, from what that agent advertised).
 */

import {
  newSession,
  withReported,
  withWanted,
  type AgentSource,
  type SessionRecord,
  type WantedSettings,
} from '@lotsman/session';
import { _, fmt } from './i18n.ts';

const TITLE_MAX = 72;

/** The first line of the prompt, trimmed and cut at 72 characters; `null` for an empty prompt. */
export function titleFromPrompt(prompt: string): string | null {
  const line = prompt
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '');
  if (!line) return null;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX)}…` : line;
}

export interface ConversationInput {
  readonly id: string;
  readonly agent: string;
  readonly agentSource: AgentSource;
  readonly agentAccount?: string | undefined;
  readonly cwd: string;
  /** What the person asked first; empty for `lotsman start` without a prompt. */
  readonly prompt: string;
  readonly at: string;
  readonly supportsLoadSession: boolean;
  readonly supportsResumeSession: boolean;
  /** The model and effort the person asked for on the new chat's card, or a start's spec (ADR 0049). */
  readonly wanted?: WantedSettings;
  /** What the agent said it runs on, for a caller that asks for nothing else (`lotsman start`). */
  readonly reported?: WantedSettings;
  readonly supervised?: true;
  /** Begun under a host's limits (ADR 0062). */
  readonly hostOnly?: true;
  /** The names of the MCP servers it starts with (ADR 0052). Absent: the caller gave the agent no list. */
  readonly mcp?: readonly string[];
}

export function conversationRecord(input: ConversationInput): SessionRecord {
  const record = newSession({
    id: input.id,
    agent: input.agent,
    agentSource: input.agentSource,
    ...(input.agentAccount === undefined ? {} : { agentAccount: input.agentAccount }),
    cwd: input.cwd,
    title: titleFromPrompt(input.prompt),
    at: input.at,
    // Recorded now, from the agent's own capabilities, so `resume` knows what this session was
    // reattached with — not what it *should* have been.
    reattach: input.supportsLoadSession ? 'load' : input.supportsResumeSession ? 'resume' : null,
    ...(input.supervised ? { supervised: true } : {}),
    ...(input.hostOnly ? { hostOnly: true } : {}),
    ...(input.mcp ? { mcp: input.mcp } : {}),
  });
  const chosen = input.wanted ? withWanted(record, input.wanted) : record;
  return input.reported ? withReported(chosen, input.reported) : chosen;
}

/**
 * What a person reads when `session/new` succeeded and the record could not be written.
 *
 * **The agent now holds a session lotsman has no record of**, so the sentence says that plainly rather
 * than leaving a generic failure: nothing of this conversation is in the list or the file, and what
 * they typed is on screen only. New chat is the way forward, and it is named because the composer is
 * disabled under this message until it is pressed.
 */
export function unsavedMessage(reason: string): string {
  return fmt(
    _(
      'This conversation was not saved ({reason}), so it will not appear in the list. Press New chat to start another.',
    ),
    { reason },
  );
}
