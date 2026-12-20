/**
 * The messenger as a `QuestionChannel`: a question goes to the person as one chat message, through the
 * configured MCP server's send tool. The answers come back through `receive.ts`.
 *
 * The message carries the question id in its first line ("lotsman · task · #A3") and says how to reply,
 * because the person answers in the chat and the id is how the reply finds its question.
 */

import type { QuestionChannel, QuestionMessage } from '../questions/channel.ts';
import type { User } from '../users/users.ts';
import { formatQuestionId } from '../questions/question.ts';
import type { McpLink } from './link.ts';
import { memoryRefs, recordRefs, type RefStore } from './refs.ts';
import type { ChannelName, MessengerSettings } from './settings.ts';
import { STRINGS, msg } from './strings.ts';
import { localDeadline } from '../time.ts';

/** The text of `message` as one chat message. */
export function messengerText(message: QuestionMessage): string {
  const parts = [message.title, message.text ?? message.body];
  if (message.asks && message.questionId) {
    const id = formatQuestionId(message.questionId);
    parts.push(
      msg(
        message.asks === 'permission'
          ? STRINGS.replyHintPermission
          : message.asks === 'person'
            ? STRINGS.replyHintPerson
            : STRINGS.replyHintReply,
        { id },
      ),
    );
    if (message.expiresAt) parts.push(msg(STRINGS.validUntil, { time: localDeadline(message.expiresAt) }));
  }
  return parts.join('\n\n');
}

/** The ids a send result names: `originIds` when the server split the text, else `originId`. */
function originIdsOf(result: unknown): string[] {
  const record = (result ?? {}) as { originIds?: unknown; originId?: unknown };
  const ids = Array.isArray(record.originIds) ? record.originIds : [record.originId];
  return ids.filter((id): id is string => typeof id === 'string' && id !== '');
}

/**
 * Send `text` (Markdown) to the configured peer in one call. A server that meets the contract renders it
 * for its protocol, splits it and turns image lines into image messages (`format: "markdown"`); an older
 * one gets the same text as it is, unrendered (`contract.ts`). Lotsman cuts and styles nothing itself.
 * The result is every message id the server reports, for replies to any part of the text.
 */
export async function sendToPeerWithIds(
  link: McpLink,
  settings: MessengerSettings,
  text: string,
): Promise<string[]> {
  return link.use(async (tools) => {
    const contract = await link.contractOf(tools, settings);
    const result = await tools.call(settings.sendTool, {
      account: settings.account,
      to: settings.peer,
      text,
      ...(contract.format === 'markdown' ? { format: 'markdown' } : {}),
    });
    return originIdsOf(result);
  });
}

export async function sendToPeer(link: McpLink, settings: MessengerSettings, text: string): Promise<void> {
  await sendToPeerWithIds(link, settings, text);
}

/** A question message that did not reach the chat, kept in memory until it does or stops being open. */
interface Unsent {
  readonly user: User;
  readonly message: QuestionMessage;
  attempts: number;
  due: number;
}

export interface MessengerChannelOptions {
  /** The clock for the retry delays. Default `Date.now`. */
  readonly now?: () => number;
  /** Delay before retry n (0-based); there are as many retries as entries. Default 30 s … 10 min. */
  readonly retryDelaysMs?: readonly number[];
  /** Where the ids of the sent question messages are kept, for replies to them. Default: in memory. */
  readonly refs?: RefStore;
}

export const RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 300_000, 600_000];

export interface MessengerChannel extends QuestionChannel {
  /**
   * Send again the questions that failed before, if they are due and `isOpen` still says nobody has
   * answered them. A message that was delivered is never in the list, so nothing goes out twice.
   * `onFailure` hears each failed retry; `gaveUp` is true when it was the last one.
   */
  retryUnsent(
    isOpen: (user: string, questionId: string) => boolean,
    onFailure: (questionId: string, error: unknown, gaveUp: boolean) => void,
  ): Promise<string[]>;
}

export function messengerChannel(
  link: McpLink,
  settings: MessengerSettings,
  options: MessengerChannelOptions = {},
): MessengerChannel {
  const now = options.now ?? Date.now;
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const refs = options.refs ?? memoryRefs();
  const sendQuestion = async (user: User, message: QuestionMessage) => {
    const ids = await sendToPeerWithIds(link, settings, messengerText(message));
    if (message.asks && message.questionId) recordRefs(refs, user.id, message.questionId, ids);
  };
  const unsent = new Map<string, Unsent>();
  const keyOf = (user: string, questionId: string) => `${user}/${questionId}`;
  return {
    name: 'messenger',
    async send(user: User, message: QuestionMessage) {
      try {
        await sendQuestion(user, message);
      } catch (error) {
        // Only the message that asks is worth a retry; a report about a question is not.
        if (message.asks && message.questionId && delays.length > 0)
          unsent.set(keyOf(user.id, message.questionId), {
            user,
            message,
            attempts: 0,
            due: now() + delays[0]!,
          });
        throw error;
      }
    },
    async retryUnsent(isOpen, onFailure) {
      const delivered: string[] = [];
      // A snapshot: sends await, and an entry queued meanwhile waits for the next pass.
      for (const [key, entry] of Array.from(unsent)) {
        const questionId = entry.message.questionId!;
        if (!isOpen(entry.user.id, questionId)) {
          unsent.delete(key);
          continue;
        }
        if (entry.due > now()) continue;
        try {
          await sendQuestion(entry.user, entry.message);
          unsent.delete(key);
          delivered.push(questionId);
        } catch (error) {
          entry.attempts += 1;
          const gaveUp = entry.attempts >= delays.length;
          if (gaveUp) unsent.delete(key);
          else entry.due = now() + delays[entry.attempts]!;
          onFailure(questionId, error, gaveUp);
        }
      }
      return delivered;
    },
  };
}
