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
 * A call that starts while the agent is still being asked counts as well; when no id says which answer
 * it belongs to, the line says "may". Later calls of an agent without ids are not guessed about.
 *
 * **With a question open, the message waits for more than the answer**: `claude-agent-acp` gives it to
 * Claude only when everything it is doing has ended (its priority `later`), and nothing on the wire says
 * when that is. Such a message counts as unread until the turn has ended.
 *
 * Pure, no `gi://`.
 */

import { _, fmt } from './i18n.ts';

/** What steered messages still wait for; in the snapshot, so a paired device's chat says it too. */
export type SteerWait = (
  | {
      readonly for: 'tool';
      /** The call's title as the agent sent it, `''` when it sent none. */
      readonly tool: string;
      /** The agent did not say whether the message really has to wait for it. */
      readonly maybe?: true;
    }
  /** For everything the agent is doing now: it was given the message while a question was open. */
  | { readonly for: 'turn' }
  /** For nothing any more: their turn ended without them. They can be sent again. */
  | { readonly for: 'lost' }
  /** The tool is on its way to the background; the message follows at once. */
  | { readonly for: 'background'; readonly tool: string }
) & {
  /** The unread messages by the id they were added with, oldest first. */
  readonly unread: readonly string[];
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
  if (wait.for === 'lost') return _('The agent has not read your message.');
  if (wait.for === 'turn')
    return _('The agent reads your message when it has finished everything it is doing now.');
  const tool = short(wait.tool);
  if (wait.for === 'background') return fmt(_('Moving to the background: {tool}'), { tool });
  if (wait.maybe)
    return tool === ''
      ? _('The agent may read your message only when the running tool has finished.')
      : fmt(_('The agent may read your message only when this has finished: {tool}'), { tool });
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

/** The same button once the turn is over. */
export const sendAgainLabel = (): string => _('Send again');
export const sendAgainHint = (): string => _('Sends your message as a new turn');

/** The transcript's caption on a message that was added to a running turn. */
export const steeredCaption = (): string => _('Added to the running turn');

/** The transcript lines around a message the agent never read. Records are English, like every system line. */
export const STEER_UNREAD_LINE = 'the turn ended before the agent read the message added to it';
export const STEER_MAYBE_UNREAD_LINE =
  'the turn ended, and the agent may not have read the message added to it';
export const SENT_AGAIN_LINE = 'the message was sent again, as a new turn';

/** Those lines in the person's language, for the pane; `null` for any other line. */
export function steerNote(line: string): string | null {
  if (line === STEER_UNREAD_LINE) return _('The turn ended before the agent read the message added to it.');
  if (line === STEER_MAYBE_UNREAD_LINE)
    return _('The turn ended, and the agent may not have read the message added to it.');
  if (line === SENT_AGAIN_LINE) return _('The message was sent again, as a new turn.');
  return null;
}

interface Waiting {
  /** Which message it is, by the caller's own id. */
  readonly message: string;
  /** The open calls it waits for; `false` for one that may belong to an answer that has the message. */
  readonly calls: Map<string, boolean>;
  /** The answer that was being written when the message was taken; `null` when that is not known. */
  answer: string | null;
  /** Read only once everything that runs has ended, so for this record: once the turn has. */
  untilEnd: boolean;
  /** The agent has not said yet whether it takes it. */
  asking: boolean;
}

/** The steered messages of one turn that wait, and for which calls. */
export class SteerWaits {
  #waiting: Waiting[] = [];
  #answer: string | null = null;

  /** The agent is being given a message while `open` calls run. `taken` or `refused` follows. */
  ask(message: string, open: Iterable<string>): void {
    const calls = new Map([...open].map((call) => [call, true] as const));
    this.#waiting.push({ message, calls, answer: this.#answer, untilEnd: false, asking: true });
  }

  /** The agent took it. `question`: one was open meanwhile, so the message waits for the end. */
  taken(message: string, question = false): void {
    const one = this.#waiting.find((each) => each.message === message);
    if (!one) return;
    one.asking = false;
    one.answer = this.#answer;
    one.untilEnd = question;
    if (!question && one.calls.size === 0 && one.answer === null) this.refused(message);
  }

  /** Whether a message of that id is waiting or being asked about. */
  has(message: string): boolean {
    return this.#waiting.some((one) => one.message === message);
  }

  /** It is not the agent's; it waits for nothing here. */
  refused(message: string): void {
    this.#waiting = this.#waiting.filter((one) => one.message !== message);
  }

  /** A piece of the agent's text or thinking arrived, belonging to `messageId`. */
  wrote(messageId: string | null): void {
    this.#answer = messageId;
    this.#waiting = this.#waiting.filter(
      (one) => one.asking || one.untilEnd || one.calls.size > 0 || one.answer === messageId,
    );
  }

  /** A call started. True when a message now waits for it. */
  started(callId: string): boolean {
    let shown = false;
    for (const one of this.#waiting) {
      if (one.calls.has(callId) || (!one.asking && one.answer === null)) continue;
      one.calls.set(callId, one.asking ? this.#answer !== null : true);
      if (!one.asking) shown = true;
    }
    return shown;
  }

  /** A call ended. True when what a message waits for has changed. */
  ended(callId: string): boolean {
    // What comes next is a new answer, and its id is not known yet.
    this.#answer = null;
    let changed = false;
    this.#waiting = this.#waiting.filter((one) => {
      if (!one.calls.delete(callId)) return true;
      if (!one.asking) changed = true;
      return one.asking || one.untilEnd || one.calls.size > 0;
    });
    return changed;
  }

  /** The turn is over. The messages that were still waiting, and whether each is unread for certain. */
  clear(): { readonly message: string; readonly sure: boolean }[] {
    const unread = this.#taken.map((one) => ({
      message: one.message,
      sure: !one.untilEnd && (one.answer !== null || [...one.calls.values()].includes(true)),
    }));
    this.#waiting = [];
    this.#answer = null;
    return unread;
  }

  get #taken(): Waiting[] {
    return this.#waiting.filter((one) => !one.asking);
  }

  /** The messages the agent has taken and not read, oldest first. */
  get unread(): string[] {
    return this.#taken.map((one) => one.message);
  }

  /**
   * What the newest of them waits for, which is the one the person looks for: a call (one it surely
   * waits for first), or the end of everything. `null` when none waits.
   */
  get wait(): { readonly call: string; readonly sure: boolean } | 'turn' | null {
    const newest = this.#taken.filter((one) => one.untilEnd || one.calls.size > 0).at(-1);
    if (!newest) return null;
    if (newest.untilEnd) return 'turn';
    const calls = [...newest.calls];
    const [call, sure] = calls.find(([, certain]) => certain) ?? calls[0]!;
    return { call, sure };
  }
}
