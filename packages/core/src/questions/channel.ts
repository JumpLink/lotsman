/**
 * How `listen` reaches its person — the seam ADR 0002 §9 asks for.
 *
 * A task names a profile, the profile a user, and `listen` hands every message for that user to the
 * `QuestionChannel` it was started with — one, or several combined (`combineChannels`). A profile
 * may narrow that to some channels and keep the question text off the messenger (`channels`,
 * `messengerDetail`); `routeChannels` applies it, by the `task` a message carries. The first channel is a
 * desktop notification (the app's `desktop-notifier.ts`); the messenger channel (`messenger/`) is a second implementation and changes no task.
 *
 * The interface is `send` only. An answer comes back by whatever the channel offers — a button on the
 * desktop notification, a reply the messenger's receive loop reads, or `lotsman answer` — and every one
 * of them ends in the same `answerQuestion`, so the first answer wins and the others hear "answered".
 */

import type { Delivery } from '../profile/delivery.ts';
import type { User } from '../users/users.ts';
import type { QuestionKind } from './question.ts';
import { QUESTION_STRINGS, msg } from './strings.ts';

/** The ways `listen` can reach a person. */
export type ChannelName = 'desktop' | 'messenger';

export const CHANNEL_NAMES: readonly ChannelName[] = ['desktop', 'messenger'];

export interface QuestionMessage {
  readonly title: string;
  readonly body: string;
  /** The question this message asks, so a channel with replies can thread the answer to it. */
  readonly questionId: string | null;
  /** The task the message is about, so a router can apply its `channels`. Absent: listen's own news. */
  readonly task?: string;
  /**
   * Set only on the message that asks the question, not on one that reports about it (expired), so a
   * channel with buttons offers them where an answer is still possible.
   */
  readonly asks?: QuestionKind;
  /**
   * The question's text without the `lotsman answer …` hint that `body` ends with — for a channel whose
   * person answers in the channel itself and wants its own hint. Set on the message that asks.
   */
  readonly text?: string;
  /** When the question stops taking answers (ISO). Set on the message that asks. */
  readonly expiresAt?: string;
}

export interface QuestionChannel {
  /** For the log: `desktop`, `stderr`, `messenger`. */
  readonly name: string;
  send(user: User, message: QuestionMessage): Promise<void> | void;
}

/** A failed channel, as `combineChannels` reports it. */
export type ChannelFailure = (channel: string, error: unknown) => void;

/**
 * Several channels as one: a message goes to all of them. It fails only when every channel failed —
 * one that is down must not hide the question from the other. But a channel that failed is never
 * silent: `onFailure` hears each one, even when another channel got the message through.
 */
export function combineChannels(
  channels: readonly QuestionChannel[],
  onFailure?: ChannelFailure,
): QuestionChannel {
  if (channels.length === 1) return channels[0]!;
  return {
    name: channels.map((channel) => channel.name).join(' + '),
    async send(user, message) {
      const results = await Promise.allSettled(channels.map(async (channel) => channel.send(user, message)));
      let failures = 0;
      let first: unknown;
      results.forEach((result, index) => {
        if (result.status !== 'rejected') return;
        if (failures++ === 0) first = result.reason;
        try {
          onFailure?.(channels[index]!.name, result.reason);
        } catch {
          // Reporting must not turn a delivered message into a failure.
        }
      });
      if (failures === results.length && failures > 0) throw first;
    },
  };
}

/**
 * `message` with no question text and no run output: the title (task and id) stays, the body says a
 * message waits and where to read it. What the messenger gets for a profile with `messengerDetail: "notice"`.
 */
export function noticeOf(message: QuestionMessage): QuestionMessage {
  const task = message.task ?? 'lotsman';
  const body = message.asks
    ? msg(QUESTION_STRINGS.noticeQuestion, { task })
    : msg(QUESTION_STRINGS.noticeMessage, { task });
  return {
    title: message.title,
    body,
    questionId: message.questionId,
    ...(message.task !== undefined ? { task: message.task } : {}),
    ...(message.asks !== undefined ? { asks: message.asks, text: body } : {}),
    ...(message.expiresAt !== undefined ? { expiresAt: message.expiresAt } : {}),
  };
}

/** An opened channel and the name a task's `channels` list uses for it (the stderr fallback is `desktop`). */
export interface ChannelRoute {
  readonly name: ChannelName;
  readonly channel: QuestionChannel;
}

/**
 * The opened channels, each message sent only to those its task's profile allows (`delivery`), and
 * to the messenger as a notice when the profile asks for one. A message without a task — listen's own
 * news — goes to all of them. A task none of whose channels is open sends nothing: its question waits
 * in the store.
 */
export function routeChannels(
  routes: readonly ChannelRoute[],
  delivery: (task: string) => Delivery,
  onFailure?: ChannelFailure,
): QuestionChannel {
  return {
    name: routes.map((route) => route.channel.name).join(' + '),
    async send(user, message) {
      const where = message.task ? delivery(message.task) : null;
      const allowed = routes.filter((route) => !where?.channels || where.channels.includes(route.name));
      if (allowed.length === 0) return;
      const notice = where?.messengerDetail === 'notice' ? noticeOf(message) : null;
      const channels = allowed.map((route): QuestionChannel => {
        if (route.name !== 'messenger' || !notice) return route.channel;
        return { name: route.channel.name, send: (to) => route.channel.send(to, notice) };
      });
      await combineChannels(channels, onFailure).send(user, message);
    },
  };
}
