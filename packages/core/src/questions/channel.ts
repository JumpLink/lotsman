/**
 * How `listen` reaches its person — the seam ADR 0002 §9 asks for.
 *
 * A task names a profile, the profile a user, and `listen` hands every message for that user to the
 * `QuestionChannel` it was started with — one, or several combined (`combineChannels`). A profile
 * may narrow that to some channels (`channels`); `routeChannels` applies it, by the `task` a message
 * carries. The channel is a desktop notification (the app's `desktop-notifier.ts`) and the paired
 * devices (`device-node.ts`).
 *
 * The interface is `send` only. An answer comes back by whatever the channel offers — a button on the
 * desktop notification, a button on a paired device, or `lotsman answer` — and every one
 * of them ends in the same `answerQuestion`, so the first answer wins and the others hear "answered".
 */

import type { Delivery } from '../profile/delivery.ts';
import type { User } from '../users/users.ts';
import type { QuestionKind } from './question.ts';

/** The ways `listen` can reach a person. */
export type ChannelName = 'desktop';

export const CHANNEL_NAMES: readonly ChannelName[] = ['desktop'];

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
  /** For the log: `desktop`, `stderr`, `device`. */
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

/** An opened channel and the name a task's `channels` list uses for it (the stderr fallback is `desktop`). */
export interface ChannelRoute {
  readonly name: ChannelName;
  readonly channel: QuestionChannel;
}

/**
 * The opened channels, each message sent only to those its task's profile allows (`delivery`). A
 * message without a task — listen's own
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
      await combineChannels(
        allowed.map((route) => route.channel),
        onFailure,
      ).send(user, message);
    },
  };
}
