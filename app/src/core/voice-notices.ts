/**
 * What becomes of the sessions a conversation started, told by Lotsman itself (ADR 0061, point 2): "Tests is
 * done." While the person talks with the session that holds them, in the next pause. Afterwards once, for what
 * still worked when the conversation ended: that is what "I will tell you" promises, whoever said it.
 *
 * The agent gets its own notice as ever (`session-desk.ts`); this one is for the person, who need not wait for
 * the agent's turn. Fixed sentences: of a session only its title goes in, and only one a voice may say.
 *
 * Pure: the window says when a conversation begins and ends and does the speaking.
 */

import { fmt, sayableTitle } from '@lotsman/core';

import { _, _n } from '../i18n.ts';

export type VoiceNoticeKind = 'finished' | 'failed' | 'waiting';

export interface VoiceNotice {
  readonly id: string;
  readonly title: string;
  readonly kind: VoiceNoticeKind;
}

/** More than this are counted, not named. */
const NAMED_MAX = 3;

/** `notices` as one text: what failed and what waits before what is merely done. `null` for none. */
export function noticeText(
  notices: readonly VoiceNotice[],
  name: (title: string) => string | null = sayableTitle,
): string | null {
  const parts = (['failed', 'waiting', 'finished'] as const).flatMap((kind) => {
    const some = notices.filter((one) => one.kind === kind);
    return some.length === 0 ? [] : [sentence(kind, some, name)];
  });
  return parts.length === 0 ? null : parts.join(' ');
}

function sentence(
  kind: VoiceNoticeKind,
  some: readonly VoiceNotice[],
  name: (title: string) => string | null,
): string {
  const names = some.flatMap(({ title }) => name(title) ?? []);
  const count = some.length;
  if (names.length < count || count > NAMED_MAX) {
    switch (kind) {
      case 'finished':
        return fmt(_n('One session is done.', '{count} sessions are done.', count), { count });
      case 'failed':
        return fmt(_n('One session has failed.', '{count} sessions have failed.', count), { count });
      case 'waiting':
        return fmt(_n('One session is waiting for you.', '{count} sessions are waiting for you.', count), {
          count,
        });
    }
  }
  const titles = names.join(', ');
  switch (kind) {
    case 'finished':
      return fmt(count === 1 ? _('{titles} is done.') : _('{titles} are done.'), { titles });
    case 'failed':
      return fmt(count === 1 ? _('{titles} has failed.') : _('{titles} have failed.'), { titles });
    case 'waiting':
      return fmt(count === 1 ? _('{titles} is waiting for you.') : _('{titles} are waiting for you.'), {
        titles,
      });
  }
}

export class VoiceNotices {
  /** The session of the conversation that is on; `undefined`: none is, `null`: it has no session yet. */
  #talking: string | null | undefined;
  /** For the conversation: the latest per session. */
  readonly #now = new Map<string, VoiceNotice>();
  /** What the last conversations left working. */
  readonly #promised = new Set<string>();
  readonly #late = new Map<string, VoiceNotice>();

  /**
   * Which session the person talks to now. `working`: what still works for one, asked when its conversation
   * ends.
   */
  talking(id: string | null | undefined, working: (id: string) => readonly string[]): void {
    const before = this.#talking;
    if (before === id) return;
    this.#talking = id;
    // A main session gets its id with its first message: the same conversation.
    if (before === null && id !== undefined) return;
    this.#now.clear();
    if (typeof before === 'string') for (const one of working(before)) this.#promised.add(one);
    if (typeof id === 'string') for (const one of working(id)) this.#promised.delete(one);
  }

  /** Something happened to a session `holder` started or asked about; `null`: the main session without an id. */
  note(holder: string | null, notice: VoiceNotice): void {
    if (this.#talking !== undefined && this.#talking === holder) {
      this.#now.delete(notice.id);
      this.#now.set(notice.id, notice);
      return;
    }
    if (!this.#promised.has(notice.id)) return;
    if (notice.kind !== 'waiting') this.#promised.delete(notice.id);
    this.#late.set(notice.id, notice);
  }

  /** Whether the conversation has something to be told. */
  get pending(): boolean {
    return this.#now.size > 0;
  }

  /** For the conversation, as one text. `waits`: that session still waits, and nobody says its question. */
  take(waits: (id: string) => boolean): string | null {
    const notices = [...this.#now.values()].filter((one) => one.kind !== 'waiting' || waits(one.id));
    this.#now.clear();
    return noticeText(notices);
  }

  /** What was promised and has come, once. */
  takePromised(waits: (id: string) => boolean): readonly VoiceNotice[] {
    const notices = [...this.#late.values()].filter((one) => one.kind !== 'waiting' || waits(one.id));
    this.#late.clear();
    return notices;
  }
}

/** The hours in which nothing is said unasked, as whole hours of the day; the same twice: none. */
export interface QuietHours {
  readonly from: number;
  readonly to: number;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { from: 22, to: 7 };

export function isQuietHours(value: unknown): value is QuietHours {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2) return false;
  const { from, to } = value as Record<string, unknown>;
  return [from, to].every((hour) => Number.isInteger(hour) && Number(hour) >= 0 && Number(hour) <= 23);
}

export function isQuietHour(hour: number, { from, to }: QuietHours): boolean {
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Whether a promised notice may be said aloud now. It is a notification otherwise. */
export function maySpeakUp(now: {
  /** The person switched it on. */
  readonly wanted: boolean;
  readonly hour: number;
  readonly quiet: QuietHours;
  /** `null`: nobody can tell, which is no. */
  readonly doNotDisturb: boolean | null;
  /** Also with a headset: whether one is there is not known yet. */
  readonly locked: boolean;
}): boolean {
  return now.wanted && !now.locked && now.doNotDisturb === false && !isQuietHour(now.hour, now.quiet);
}

/** For the agent of a conversation, in front of its turn: who tells the person what. */
export const VOICE_NOTICES_CONTEXT =
  'Lotsman itself tells the person aloud when a session you started is done, has failed or waits, and once ' +
  'more after the conversation for what still runs when it ends. Do not repeat that; say what came of it.';

/**
 * For the agent of a conversation on a quick model (ADR 0061, point 1.2), in front of its turn. "If you have it":
 * the person may have switched Lotsman's own tools off.
 */
export const QUICK_TALK_CONTEXT =
  'You are a fast model, there to keep this conversation fluent. Answer yourself what you know or can look up in ' +
  'a step or two. What needs careful thought, code or more steps you hand to a session of its own with ' +
  'lotsman_session_start, if you have that tool, and name a stronger model for it (lotsman_sessions_list shows ' +
  'them). Say in one sentence what you handed on and go on talking; do not wait for it.';
