/**
 * The talk view (ADR 0061, points 7 and 8.2): what its one control says and does, and which words stand large
 * over it. As data; `@lotsman/widget` draws it.
 *
 * **The control says in words what a tap does**, and the state beside it is never only a colour or a motion.
 * **A tap does one thing**: talk, send what was heard, interrupt, end. Where there is nothing to talk with it leads
 * to the entry, so the view is of use without a microphone, a model or a voice.
 */

import { _, _n, fmt } from './i18n.ts';
import { downloadingLine } from './model-download.ts';
import type { HandsFreeState } from './hands-free.ts';
import { heardBy } from './mic-view.ts';
import type { PushToTalkState } from './push-to-talk.ts';
import { speakableText } from './speakable.ts';
import { spokenFragment } from './spoken-reply.ts';
import { formatBytes, type RecognitionAvailability } from './transcribe.ts';
import type { TranscriptItem } from './transcript-items.ts';
import { failureText } from './turn-failure.ts';

export type TalkAction =
  /** Start a conversation; `setup` asks for the download first. */
  | 'talk'
  | 'setup'
  /** In a conversation: end it, silence the voice, send what was heard so far. */
  | 'end'
  | 'interrupt'
  | 'send'
  /** Open the entry. */
  | 'write'
  /** Nothing: a hold is under way or its words are being worked out. */
  | 'none';

/** How the control's picture moves. `still` and `grey` do not. */
export type TalkMotion = 'still' | 'grey' | 'wait' | 'hear' | 'speak';

export interface TalkControl {
  /** Where things stand, in a few words. */
  readonly status: string;
  /** What a tap does: the control's name for a screen reader too. */
  readonly tap: string;
  readonly action: TalkAction;
  readonly motion: TalkMotion;
  /** `open`: the microphone is open. `warn`: something is missing. */
  readonly tone: 'calm' | 'open' | 'warn';
  /** The mark on the picture, so that colour is never the only sign; `''` for none, at rest. */
  readonly icon: string;
}

export interface TalkFacts {
  readonly conversation: HandsFreeState;
  readonly availability: RecognitionAvailability;
  /** Push to talk, where the control can be held; `null` without it. */
  readonly dictation: PushToTalkState | null;
  /** A turn runs. */
  readonly busy: boolean;
  /** How many questions wait for the person. */
  readonly questions: number;
  /** Why nothing can be sent here, or `null`. */
  readonly closed: string | null;
  /** Answers are written, not spoken. */
  readonly textOnly: boolean;
  /** The service that hears, the conversation or what is dictated; `null` or absent: this device. */
  readonly service?: string | null;
}

const OPEN = 'audio-input-microphone-symbolic';
const CLOSED = 'microphone-disabled-symbolic';
const VOICE = 'audio-speakers-symbolic';
const WORK = 'content-loading-symbolic';
const QUESTION = 'dialog-question-symbolic';
const DOWNLOAD = 'folder-download-symbolic';

export function talkControl(facts: TalkFacts): TalkControl {
  const control = controlOf(facts);
  const service = facts.conversation.kind === 'starting' ? null : (facts.service ?? null);
  return { ...control, status: heardBy(service, control.status) };
}

function controlOf(facts: TalkFacts): TalkControl {
  const { conversation, dictation } = facts;
  const service = facts.service ?? null;
  const listening = service === null ? _('I am listening') : fmt(_('{service} listens…'), { service });
  const asks = facts.questions > 0;
  const question = _n('A question for you', '{count} questions for you', facts.questions);
  if (facts.closed !== null)
    return {
      status: facts.closed,
      tap: _('Show the text'),
      action: 'write',
      motion: 'grey',
      tone: 'warn',
      icon: CLOSED,
    };
  if (dictation?.kind === 'recording' && dictation.held)
    return {
      status: _('I am listening'),
      tap: _('Release to send'),
      action: 'none',
      motion: 'hear',
      tone: 'open',
      icon: OPEN,
    };
  if (dictation?.kind === 'transcribing')
    return {
      status: _('One moment…'),
      tap: _('Your words are being written down'),
      action: 'none',
      motion: 'wait',
      tone: 'calm',
      icon: WORK,
    };
  const end = { tap: _('End the conversation'), action: 'end' } as const;
  switch (conversation.kind) {
    case 'starting':
      return {
        status: conversation.reopening ? _('No sound. Opening again…') : _('Starting… just speak.'),
        ...end,
        motion: 'wait',
        tone: 'calm',
        icon: WORK,
      };
    case 'installing':
      return {
        status: downloadingLine(conversation.percent),
        tap: _('Stop'),
        action: 'end',
        motion: 'wait',
        tone: 'calm',
        icon: DOWNLOAD,
      };
    case 'speaking':
      return {
        status: _('I am speaking'),
        tap: _('Interrupt'),
        action: 'interrupt',
        motion: 'speak',
        tone: conversation.listening === true ? 'open' : 'calm',
        icon: conversation.listening === true ? OPEN : VOICE,
      };
    case 'listening': {
      const open = { tone: 'open', icon: OPEN } as const;
      if (conversation.endsIn !== undefined)
        return { status: _('Stops listening soon…'), ...end, motion: 'hear', ...open };
      if (conversation.partial !== '')
        return {
          status: conversation.waiting ? _('Go on, or I send it') : listening,
          tap: _('Send now'),
          action: 'send',
          motion: 'hear',
          ...open,
        };
      if (asks) return { status: fmt(question, { count: facts.questions }), ...end, motion: 'hear', ...open };
      if (facts.busy) return { status: _('Thinking… keep talking.'), ...end, motion: 'wait', ...open };
      return {
        status: facts.textOnly ? _('Listening… I answer in writing.') : listening,
        ...end,
        motion: 'hear',
        ...open,
      };
    }
    default:
  }
  return atRest(facts, asks ? fmt(question, { count: facts.questions }) : null);
}

/** No conversation is on: what the tap would start, or what is missing for it. */
function atRest(facts: TalkFacts, question: string | null): TalkControl {
  const { availability, conversation } = facts;
  const rest = facts.busy ? 'wait' : 'still';
  if (availability.kind === 'unavailable')
    return {
      status: question ?? (facts.busy ? _('Working…') : _('I cannot listen here')),
      tap: _('Write a message'),
      action: 'write',
      motion: facts.busy ? 'wait' : 'grey',
      tone: 'warn',
      icon: CLOSED,
    };
  if (conversation.kind === 'error')
    return {
      status: question ?? _('That did not work'),
      tap: _('Try again'),
      action: 'talk',
      motion: 'grey',
      tone: 'warn',
      icon: CLOSED,
    };
  if (availability.kind === 'needs-model') {
    const size = formatBytes(availability.bytes);
    return {
      status: question ?? (facts.busy ? _('Working…') : _('Set up speaking')),
      tap: size ? fmt(_('Load the model, {size}'), { size }) : _('Load the model'),
      action: 'setup',
      motion: facts.busy ? 'wait' : 'grey',
      tone: 'calm',
      icon: DOWNLOAD,
    };
  }
  return {
    status: question ?? (facts.busy ? _('Working…') : _('Ready')),
    tap: _('Tap and speak'),
    action: 'talk',
    motion: rest,
    tone: 'calm',
    icon: question ? QUESTION : facts.busy ? WORK : '',
  };
}

/** What stands over the control: at most one thing the person said and one Lotsman said. */
export interface TalkWords {
  /** The person's own words. */
  readonly heard: string;
  /** Lotsman's. */
  readonly said: string;
  /** Which of the two is the news, and stands large. */
  readonly news: 'heard' | 'said';
  /** How large it can stand. */
  readonly size: 'large' | 'middle' | 'small';
  /** The last turn failed, and its message can go out again. */
  readonly failed: boolean;
}

export interface TalkWordsInput {
  readonly items: readonly TranscriptItem[];
  /** What the recogniser has heard so far, or a message that waits for its turn. */
  readonly pending: string;
  /** What is said before anything was. */
  readonly greeting: string;
  /** A turn runs, so a failure before it is no news. */
  readonly busy: boolean;
  /** `false` for a message the host wrote, such as a notice: it is not shown as the person's words. */
  readonly person?: (text: string) => boolean;
}

/** More than this is for the text of the chat; laying it out large would cost a phone more than it tells. */
export const TALK_WORDS_MAX = 1200;
const LARGE_MAX = 140;
const MIDDLE_MAX = 380;

function sizeOf(text: string): TalkWords['size'] {
  if (text.length <= LARGE_MAX) return 'large';
  return text.length <= MIDDLE_MAX ? 'middle' : 'small';
}

function cut(text: string): string {
  if (text.length <= TALK_WORDS_MAX) return text;
  const short = text.slice(0, TALK_WORDS_MAX);
  return `${short.slice(0, Math.max(short.lastIndexOf(' '), TALK_WORDS_MAX - 40))} …`;
}

/** As it is read aloud, without code, tables and paths; what is only those is in the text of the chat. */
function plain(markdown: string): string {
  // A bounded piece: a long answer is worked through again with each redraw while it arrives.
  const text = speakableText(markdown.slice(0, TALK_WORDS_MAX * 4), { dropPaths: true }).trim();
  return text === '' ? _('The answer is in the text.') : cut(text);
}

/**
 * The last exchange. An answer with work in between is several messages: the last one is the news. A failed turn
 * says so in the answer's place, since the person would otherwise wait for one.
 */
export function talkWords({ items, pending, greeting, busy, person }: TalkWordsInput): TalkWords {
  const words = (heard: string, said: string, news: TalkWords['news'], failed = false): TalkWords => ({
    heard,
    said,
    news,
    size: sizeOf(news === 'heard' ? heard : said),
    failed,
  });
  if (pending.trim() !== '') return words(cut(pending.trim()), '', 'heard');
  let said = '';
  let failed = false;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === 'system' && item.failure && said === '' && !busy) {
      const { title, detail } = failureText(item.failure);
      said = [title, detail].filter(Boolean).join('\n');
      failed = true;
    }
    if (item.kind === 'agent' && said === '')
      said = plain(item.fragment ? spokenFragment(item.fragment.data) : item.text);
    if (item.kind !== 'user') continue;
    if (item.from !== undefined || person?.(item.text) === false) {
      if (said === '') continue;
      return words('', said, 'said', failed);
    }
    const heard = cut(item.text.trim() || _('A picture'));
    return said === '' ? words(heard, '', 'heard') : words(heard, said, 'said', failed);
  }
  return words('', said === '' ? greeting : said, 'said', failed);
}

/** What waits in the queue behind the running turn, in one line; `''` for nothing. */
export function talkQueueLine(count: number): string {
  if (count === 0) return '';
  return fmt(_n('{count} message is sent after this.', '{count} messages are sent after this.', count), {
    count,
  });
}
