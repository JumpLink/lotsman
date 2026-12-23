/**
 * "Reset to here" in the transcript (ADR 0044): whether a row offers it, and what the person is asked.
 *
 * A row stands for the message of the person's at or before it: that message and everything after it go.
 * So the answer to a question resets to the question, which is the message one wants to write anew.
 *
 * Pure: no widget, no agent. `AgentSession.rewindTargets` says what is reachable.
 */

import { _, _n, fmt } from './i18n.ts';
import { parseOrigin } from './origin-line.ts';
import type { RewindPoint } from './rewind.ts';
import type { TranscriptItem, UserItem } from './transcript-items.ts';

/** What the agent can go back to, as far as is known without starting it. */
export interface RewindTargets {
  /** The agent runs with this session loaded. Without that nobody knows the points. */
  readonly loaded: boolean;
  /** The agent named positions in this session at all. One that never does cannot go back. */
  readonly offered: boolean;
  readonly points: readonly RewindPoint[];
}

/**
 * What the row offers. `load`: the agent has to be started first to know. `first`: nothing comes before the
 * message, so there is no place to go back to; the chat can be started over with it (ADR 0029).
 */
export type ResetChoice =
  | { readonly kind: 'ready'; readonly point: RewindPoint }
  | { readonly kind: 'load' }
  | { readonly kind: 'first'; readonly message: UserItem }
  | { readonly kind: 'disabled'; readonly reason: string };

/** The index of the person's message `items[index]` belongs to, or -1 before the first one. */
export function messageIndexOf(items: readonly TranscriptItem[], index: number): number {
  for (let at = Math.min(index, items.length - 1); at >= 0; at--) if (items[at]?.kind === 'user') return at;
  return -1;
}

/** Whether the row at `index` can be reset to, and why not. */
export function resetChoice(
  items: readonly TranscriptItem[],
  index: number,
  targets: RewindTargets,
  rewinding: boolean,
): ResetChoice {
  if (rewinding) return disabled(_('The chat is already being reset.'));
  const at = messageIndexOf(items, index);
  const message = items[at];
  if (message?.kind !== 'user') return disabled(_('No message of yours comes before this.'));
  // The agent's word goes first: an older transcript can begin in the middle of a conversation.
  const point = targets.points.find((candidate) => candidate.at === message.at);
  if (point) return { kind: 'ready', point };
  if (messageIndexOf(items, at - 1) < 0) return { kind: 'first', message };
  if (!targets.loaded) return { kind: 'load' };
  if (!targets.offered) return disabled(_('This agent cannot go back in a chat.'));
  if (message.steered)
    return disabled(_('This message was added to a running turn. Reset to the message that started it.'));
  return disabled(
    _('The agent no longer has this message as it was, for example after it summarized the chat.'),
  );
}

function disabled(reason: string): ResetChoice {
  return { kind: 'disabled', reason };
}

/** No answer is not a no: the press asks again, and says what went wrong. */
const UNKNOWN: RewindTargets = { loaded: false, offered: false, points: [] };

/** What `ask` knows; a question that failed (a host that is gone or older) leaves it open. */
export async function knownTargets(ask: () => Promise<RewindTargets>): Promise<RewindTargets> {
  try {
    return await ask();
  } catch (error) {
    console.warn(`lotsman: cannot ask what to reset to — ${String(error)}`);
    return UNKNOWN;
  }
}

/** Why the first message cannot be reset to where the chat cannot be started over. */
export const firstMessageReason = (): string => _('This is the first message. Start a new chat instead.');

/** What the menu row says: a reason when it cannot be used, a hint when it can. */
export interface ResetRow {
  readonly enabled: boolean;
  readonly subtitle: string;
}

/** The row for `choice`; `startsOver` when the host can start the chat over. */
export function resetRow(choice: ResetChoice, startsOver: boolean): ResetRow {
  switch (choice.kind) {
    case 'disabled':
      return { enabled: false, subtitle: choice.reason };
    case 'first':
      return startsOver
        ? { enabled: true, subtitle: _('Starts the chat over. The old one stays in the list.') }
        : { enabled: false, subtitle: firstMessageReason() };
    case 'load':
      return { enabled: true, subtitle: _('Starts the agent to find the place.') };
    case 'ready':
      return { enabled: true, subtitle: '' };
  }
}

/** How many messages go with a reset to `at`: the person's and the agent's, no tool lines or notices. */
export function messagesFrom(items: readonly TranscriptItem[], at: number): number {
  return items.slice(at).filter((item) => item.kind === 'user' || item.kind === 'agent').length;
}

/** What else the question names. */
export interface ResetSurroundings {
  /** A turn or a background job runs. */
  readonly working: boolean;
  /** Messages of the person's wait in the queue. */
  readonly queued: boolean;
  /** Names of the sessions this one started that still work. */
  readonly children: readonly string[];
}

export interface ResetQuestion {
  readonly heading: string;
  readonly body: string;
  readonly confirm: string;
}

const QUOTE_MAX = 60;
const CHILDREN_MAX = 3;

/** The first line of a message, short enough for a sentence. */
function quoted(message: UserItem): string {
  const line = message.text.trim().split('\n', 1)[0]!.trim();
  return line.length <= QUOTE_MAX ? line : `${line.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
}

/** The question before a reset to the person's message `items[at]`. */
export function resetQuestion(
  items: readonly TranscriptItem[],
  at: number,
  around: ResetSurroundings,
): ResetQuestion {
  const count = messagesFrom(items, at);
  const message = items[at];
  const line = message?.kind === 'user' ? quoted(message) : '';
  const parts = [
    line === ''
      ? fmt(
          _n(
            '{count} message is removed.',
            'This message and all after it are removed, {count} in total.',
            count,
          ),
          {
            count,
          },
        )
      : fmt(
          _n(
            '“{message}” is removed.',
            '“{message}” and everything after it are removed, {count} messages in total.',
            count,
          ),
          { message: line, count },
        ),
    _('Files that were changed stay as they are.'),
  ];
  if (around.working) parts.push(_('What the agent is doing now is stopped.'));
  if (around.children.length > 0) {
    const shown = around.children.slice(0, CHILDREN_MAX).join(', ');
    const more = around.children.length - CHILDREN_MAX;
    parts.push(
      more > 0
        ? fmt(_('Keep running: {names} and {count} more.'), { names: shown, count: more })
        : fmt(_n('Keeps running: {names}.', 'Keep running: {names}.', around.children.length), {
            names: shown,
          }),
    );
  }
  if (around.queued) parts.push(_('Your waiting messages stay here and are not sent.'));
  return { heading: _('Reset to here?'), body: parts.join('\n\n'), confirm: _('Reset') };
}

/** What a chat started over with `message` has in its entry. Its sender line is no part of a row's text. */
export function ownText(message: UserItem): string {
  return message.from === undefined ? message.text : '';
}

/** The text that goes back into the entry: the person's own words, never another session's. */
export function textToRestore(point: Pick<RewindPoint, 'text'>): string {
  return parseOrigin(point.text) === null ? point.text : '';
}
