/**
 * A message added to the running turn that the agent has not read yet (ADR 0037).
 *
 * **Why the person is told.** An agent takes such a message in between two steps. While a tool runs
 * there is no such moment: measured on `claude-agent-acp` 0.119.2, a message sent 4 s into a 25 s
 * script was read when the script had ended. Without a line on screen that is a message that vanished.
 *
 * **What counts as "not read yet"**: the tool calls that were open when the agent took the message. Once
 * they have ended, its next step has the message. Nothing on the wire says so more directly.
 *
 * Pure, no `gi://`.
 */

import { _, fmt } from './i18n.ts';

/** What a steered message still waits for; in the snapshot, so a paired device's chat says it too. */
export type SteerWait =
  | { readonly for: 'answer' }
  /** `tool` is the call's title as the agent sent it, `''` when it sent none. */
  | { readonly for: 'tool'; readonly tool: string };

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
  return tool === ''
    ? _('The agent reads your message when the running tool has finished.')
    : fmt(_('The agent reads your message when this has finished: {tool}'), { tool });
}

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
  readonly calls: Set<string>;
}

/** The steered messages of one turn that wait, and for which calls. */
export class SteerWaits {
  #waiting: Waiting[] = [];

  /** The agent took a message while `open` calls ran. */
  add(open: Iterable<string>): void {
    const calls = new Set(open);
    if (calls.size > 0) this.#waiting.push({ calls });
  }

  /** A call ended. True when a message stopped waiting. */
  ended(callId: string): boolean {
    const before = this.#waiting.length;
    for (const one of this.#waiting) one.calls.delete(callId);
    this.#waiting = this.#waiting.filter((one) => one.calls.size > 0);
    return this.#waiting.length !== before;
  }

  /** The turn is over. True when a message was still waiting. */
  clear(): boolean {
    const had = this.#waiting.length > 0;
    this.#waiting = [];
    return had;
  }

  /** The call the line names: the first one still open, or `null` when nothing waits. */
  get call(): string | null {
    const [first] = this.#waiting[0]?.calls ?? [];
    return first ?? null;
  }
}
