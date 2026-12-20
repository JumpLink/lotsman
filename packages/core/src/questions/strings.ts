/**
 * The sentences `listen` says to its person that no channel owns — what a question asks of them and
 * what a notice says in its place — and `msg`, the one `{placeholder}` substitution every sentence
 * goes through. Each is marked `N_` for extraction and translated by `msg` (the `lotsman` gettext
 * domain); the English text is the msgid and the placeholder names are part of it.
 */

import { _, N_ } from '../i18n.ts';

/** The msgid is the English text, translated when a translator is registered; `values` fill its `{placeholders}`. */
export function msg(msgid: string, values: Readonly<Record<string, string>> = {}): string {
  return _(msgid).replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

export const QUESTION_STRINGS = {
  personAsk: N_('I need you: {origin} wants {kind}.'),
  personLink: N_('Open or scan this: {link}'),
  personReplyCode: N_(
    'Reply "done" when you have done it yourself, or reply with the code and I will enter it.',
  ),
  personReplyDone: N_('Reply "done" when you are through.'),
  personCodeRefused: N_('{id} is no longer waiting for a code; reply "done" once you have done it yourself.'),
  personNeedsAnswer: N_('{id} needs "done"{orCode}.'),
  noticeQuestion: N_(
    'A question is waiting in {task}. Its text is not sent to this chat: read it with `lotsman questions` or on the desktop.',
  ),
  noticeMessage: N_('{task} has a message for you. Its text is not sent to this chat.'),
} as const;
