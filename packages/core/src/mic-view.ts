/**
 * What the microphone button and the conversation view show, as data (ADR 0010, "The microphone
 * button").
 *
 * **Colour is never the only signal.** Each mode has its own icon and its own accessible label; the
 * widget adds a colour on top (error red for a hold, accent for a conversation, neutral while the
 * machine works), and with animations off the states are simply static.
 *
 * Pure: the widget feeds in states and draws the answer, so the whole mapping runs in a test.
 */

import { _ } from './i18n.ts';
import type { HandsFreeState } from './hands-free.ts';
import type { PushToTalkState } from './push-to-talk.ts';

export type MicMode = 'idle' | 'pressed' | 'hold' | 'conversation' | 'speaking' | 'busy';

export interface MicView {
  readonly mode: MicMode;
  readonly icon: string;
  /** The accessible label: it changes with the mode, so a screen reader hears the state. */
  readonly label: string;
}

export interface MicInput {
  readonly dictation: PushToTalkState;
  readonly conversation: HandsFreeState | null;
  /** The button is down and the press is still undecided (hold or tap). */
  readonly pressed: boolean;
}

const MIC = 'audio-input-microphone-symbolic';

export function micView(input: MicInput): MicView {
  const conversation = input.conversation;
  if (conversation) {
    switch (conversation.kind) {
      case 'listening':
        return { mode: 'conversation', icon: MIC, label: _('Conversation: listening. Tap to stop.') };
      case 'speaking':
        return {
          mode: 'speaking',
          icon: 'audio-speakers-symbolic',
          label: _('Conversation: speaking. Tap to interrupt.'),
        };
      case 'installing':
        return { mode: 'busy', icon: MIC, label: _('Conversation: preparing. Tap to stop.') };
      default:
        break;
    }
  }
  switch (input.dictation.kind) {
    case 'recording':
      return { mode: 'hold', icon: 'media-record-symbolic', label: _('Dictating. Release to transcribe.') };
    case 'transcribing':
    case 'installing':
      return { mode: 'busy', icon: MIC, label: _('Transcribing…') };
    default:
      break;
  }
  if (input.pressed)
    return {
      mode: 'pressed',
      icon: MIC,
      label: _('Keep holding to dictate, let go to start a conversation.'),
    };
  return { mode: 'idle', icon: MIC, label: _('Speak') };
}

export type ConversationPhase = 'preparing' | 'listening' | 'thinking' | 'speaking';

export interface ConversationView {
  readonly phase: ConversationPhase;
  /** The mic-level bar is live: the microphone is open. */
  readonly showLevel: boolean;
  readonly status: string;
  /** Seconds until the silence timeout ends the conversation; set only in the final warning window. */
  readonly endsIn?: number;
}

/**
 * The view that replaces the entry row while a conversation is on, or `null` when it is not.
 * `busy` is the agent working: the microphone is still open then, and it says so.
 */
export function conversationView(state: HandsFreeState, busy: boolean): ConversationView | null {
  switch (state.kind) {
    case 'installing':
      return { phase: 'preparing', showLevel: false, status: _('Downloading the speech model…') };
    case 'speaking':
      return { phase: 'speaking', showLevel: false, status: _('Speaking…') };
    case 'listening':
      if (state.endsIn !== undefined)
        return {
          phase: 'listening',
          showLevel: true,
          status: _('About to stop listening'),
          endsIn: state.endsIn,
        };
      if (state.partial !== '') return { phase: 'listening', showLevel: true, status: state.partial };
      return busy
        ? { phase: 'thinking', showLevel: true, status: _('Thinking… you can keep talking.') }
        : { phase: 'listening', showLevel: true, status: _('Listening…') };
    default:
      return null;
  }
}
