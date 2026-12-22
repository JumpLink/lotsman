/**
 * A message added to the running turn that the agent has not read yet (ADR 0037).
 *
 * **Why the person is told.** An agent takes such a message in between two steps. While a tool runs
 * there is no such moment: measured on `claude-agent-acp` 0.119.2, a message sent 4 s into a 25 s
 * script was read when the script had ended. Without a line on screen that is a message that vanished.
 *
 * **What counts as "not read yet"**: the tool calls that were open when the agent took the message, and
 * those the answer it was writing then goes on to start: that answer was begun without the message.
 * Once they have ended, the next step has it. A new `messageId` is a new answer, so it has been read.
 * An agent that sends no ids does not say which answer a later call belongs to; nothing is claimed.
 *
 * Pure, no `gi://`.
 */

import { _, fmt } from './i18n.ts';

/** What a steered message still waits for; in the snapshot, so a paired device's chat says it too. */
export type SteerWait = (
  | { readonly for: 'answer' }
  /** `tool` is the call's title as the agent sent it, `''` when it sent none. */
  | { readonly for: 'tool'; readonly tool: string }
  /** The tool is on its way to the background; the message follows at once. */
  | { readonly for: 'background'; readonly tool: string }
) & {
  /** How many of the last messages added to the turn are unread: a later one is never read first. */
  readonly unread: number;
};

/** How much of a tool's title the line shows: a shell command can be pages long. */
const TOOL_TITLE_MAX = 48;

function short(title: string): string {
  const line = title.trim().split('\n')[0] ?? '';
  return line.length > TOOL_TITLE_MAX ? `${line.slice(0, TOOL_TITLE_MAX - 1).trimEnd()}…` : line;
}

/** The line over the composer, or `null` when nothing waits. */
export function steerWaitLine(wait: SteerWait | null | undefined): string | null {
  if (!wait) return null;
  if (wait.for === 'answer') return _('The agent reads your message after you have answered its question.');
  const tool = short(wait.tool);
  if (wait.for === 'background') return fmt(_('Moving to the background: {tool}'), { tool });
  return tool === ''
    ? _('The agent reads your message when the running tool has finished.')
    : fmt(_('The agent reads your message when this has finished: {tool}'), { tool });
}

/**
 * How long a command may take to go to the background before the ordinary line and its "Stop and send"
 * come back. Measured: 2 s.
 */
export const MOVE_TO_BACKGROUND_MS = 10_000;

/** The second choice beside that line: end the turn, and send the message as a new one. */
export const stopAndSendLabel = (): string => _('Stop and send');
export const stopAndSendHint = (): string =>
  _('Ends the running turn and the tool in it, and sends your message at once');

/** The transcript's caption on a message that was added to a running turn. */
export const steeredCaption = (): string => _('Added to the running turn');

/** The transcript lines around a message the agent never read. Records are English, like every system line. */
export const STEER_UNREAD_LINE = 'the turn was stopped before the agent read the message added to it';
export const SENT_AGAIN_LINE = 'the message was sent again, as a new turn';

/** Those lines in the person's language, for the pane; `null` for any other line. */
export function steerNote(line: string): string | null {
  if (line === STEER_UNREAD_LINE)
    return _('The turn was stopped before the agent read the message added to it.');
  if (line === SENT_AGAIN_LINE) return _('The message was sent again, as a new turn.');
  return null;
}

interface Waiting {
  /** Which message it is, by the caller's own key. */
  readonly message: string;
  readonly calls: Set<string>;
  /** The answer that was being written when the message was taken; `null` when that is not known. */
  readonly answer: string | null;
}

/** The steered messages of one turn that wait, and for which calls. */
export class SteerWaits {
  #waiting: Waiting[] = [];
  #answer: string | null = null;

  /** The agent took a message while `open` calls ran. */
  add(message: string, open: Iterable<string>): void {
    const calls = new Set(open);
    if (calls.size > 0 || this.#answer !== null) this.#waiting.push({ message, calls, answer: this.#answer });
  }

  /** A piece of the agent's text or thinking arrived, belonging to `messageId`. */
  wrote(messageId: string | null): void {
    this.#answer = messageId;
    this.#waiting = this.#waiting.filter((one) => one.calls.size > 0 || one.answer === messageId);
  }

  /** A call started. True when a message now waits for it. */
  started(callId: string): boolean {
    const holding = this.#waiting.filter((one) => one.answer !== null && !one.calls.has(callId));
    for (const one of holding) one.calls.add(callId);
    return holding.length > 0;
  }

  /** A call ended. True when a message stopped waiting. */
  ended(callId: string): boolean {
    // What comes next is a new answer, and its id is not known yet.
    this.#answer = null;
    const before = this.#waiting.length;
    this.#waiting = this.#waiting.filter((one) => !one.calls.delete(callId) || one.calls.size > 0);
    return this.#waiting.length !== before;
  }

  /** The turn is over. The messages that were still waiting. */
  clear(): string[] {
    const unread = this.#waiting.map((one) => one.message);
    this.#waiting = [];
    this.#answer = null;
    return unread;
  }

  /** How many messages wait. */
  get size(): number {
    return this.#waiting.length;
  }

  /** The call the line names: the first one still open, or `null` when no message waits for a tool. */
  get call(): string | null {
    for (const { calls } of this.#waiting) for (const call of calls) return call;
    return null;
  }
}
