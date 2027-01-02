/**
 * What the push-to-talk button shows, as data (ADR 0010, "The microphone button").
 *
 * **Push to talk only.** Hands-free is the other mode of the same action button and is rendered
 * straight from `handsFreeView` (`composer.ts`): which mode a press means is chosen by a tap
 * beforehand, so there is no undecided "tap or hold" state to blend in here, and no conversation
 * state borrows this icon. See `docs/adr/0010-conversation-mode.md`, "One action button".
 *
 * **Colour is never the only signal.** Each mode has its own icon and its own accessible label; the
 * widget adds a colour on top (error red for a hold, neutral while the machine works), and with
 * animations off the states are simply static.
 *
 * Pure: the widget feeds in a state and draws the answer, so the whole mapping runs in a test.
 */

import { _, fmt } from './i18n.ts';
import { downloadingLine } from './model-download.ts';
import type { HandsFreeState } from './hands-free.ts';
import { waitingLine } from './hands-free-view.ts';
import type { PushToTalkState } from './push-to-talk.ts';

export type MicMode = 'idle' | 'hold' | 'busy';

export interface MicView {
  readonly mode: MicMode;
  readonly icon: string;
  /** The accessible label: it changes with the mode, so a screen reader hears the state. */
  readonly label: string;
}

export interface MicInput {
  readonly dictation: PushToTalkState;
}

const MIC = 'audio-input-microphone-symbolic';

export function micView(input: MicInput): MicView {
  switch (input.dictation.kind) {
    case 'recording':
      // A press that may still be a tap looks like nothing yet (`PushToTalkState`, `held`).
      if (!input.dictation.held) return { mode: 'idle', icon: MIC, label: '' };
      return { mode: 'hold', icon: 'media-record-symbolic', label: _('Dictating. Release to transcribe.') };
    case 'transcribing':
    case 'installing':
      return { mode: 'busy', icon: MIC, label: _('Transcribing…') };
    default:
      // No label: an idle button is named by the composer, after the mode a hold would act in.
      return { mode: 'idle', icon: MIC, label: '' };
  }
}

export type ConversationPhase = 'preparing' | 'listening' | 'thinking' | 'speaking';

export interface ConversationView {
  readonly phase: ConversationPhase;
  /** The microphone is open. */
  readonly showLevel: boolean;
  readonly status: string;
  /** Seconds until the silence timeout ends the conversation; set only in the final warning window. */
  readonly endsIn?: number;
}

/**
 * What stands where the entry's placeholder stands while a conversation is on, or `null` when it
 * is not. `busy` is the agent working: the microphone is still open then, and it says so.
 *
 * **Every line fits the entry of a 360 px phone** between the options button and the action button
 * (about 26 characters at the default size), in English and in the German catalogue: the slot is one
 * line and a longer sentence ends in an ellipsis. A partial utterance is the exception, by nature.
 *
 * `service`: who hears, when it is not this device. Every line then says so, as long as it does (ADR 0069).
 */
export function conversationView(
  state: HandsFreeState,
  busy: boolean,
  service: string | null = null,
): ConversationView | null {
  const view = conversationLine(state, busy, service);
  return view && { ...view, status: heardBy(service, view.status) };
}

/** `line` with the mark of a service that hears, unless it names it already. */
export function heardBy(service: string | null, line: string): string {
  return service === null || line.startsWith(service) ? line : `☁ ${line}`;
}

function conversationLine(
  state: HandsFreeState,
  busy: boolean,
  service: string | null,
): ConversationView | null {
  switch (state.kind) {
    case 'starting':
      // A capture that delivered nothing is being opened again: "Listening…" would be a lie, and so
      // would "just speak" — nothing said into a deaf capture was kept.
      if (state.reopening)
        return { phase: 'preparing', showLevel: false, status: _('No sound. Opening again…') };
      // What is said meanwhile is kept and heard first (`EARLY_AUDIO_SECONDS`), so it may say so.
      return { phase: 'preparing', showLevel: false, status: _('Starting… just speak.') };
    case 'installing':
      return { phase: 'preparing', showLevel: false, status: downloadingLine(state.percent) };
    case 'speaking':
      return { phase: 'speaking', showLevel: false, status: _('Speaking…') };
    case 'listening':
      if (state.endsIn !== undefined)
        return {
          phase: 'listening',
          showLevel: true,
          status: _('Stops listening soon…'),
          endsIn: state.endsIn,
        };
      if (state.partial !== '')
        return {
          phase: 'listening',
          showLevel: true,
          status: state.waiting ? waitingLine(state.partial) : state.partial,
        };
      return busy
        ? { phase: 'thinking', showLevel: true, status: _('Thinking… keep talking.') }
        : {
            phase: 'listening',
            showLevel: true,
            status: service === null ? _('Listening…') : fmt(_('{service} listens…'), { service }),
          };
    default:
      return null;
  }
}
