/**
 * What the microphone button and the line under the entry say while hands-free runs, as data.
 *
 * `null` means the mode is not showing anything (idle, ended): the push-to-talk view stands. The
 * indicator is `listening`: it is true exactly while the microphone is open, so what the person sees
 * is what the device does.
 */

import { _, fmt } from './i18n.ts';
import { downloadingLine } from './model-download.ts';
import type { HandsFreeState } from './hands-free.ts';

export interface HandsFreeView {
  /** The microphone is open now. */
  readonly listening: boolean;
  /** The mode is on, listening or not: the button is the way out. */
  readonly active: boolean;
  /**
   * Recognised speech waits to be sent (a partial text, or a fragment in its grace): the action
   * button is Send, and a tap sends it now instead of ending the conversation.
   */
  readonly pending: boolean;
  readonly tooltip: string;
  readonly status: string;
}

/** `textOnly`: answers are written, not spoken, and the line says so. */
export function handsFreeView(state: HandsFreeState, textOnly = false): HandsFreeView | null {
  const leave = _('Tap to stop the conversation.');
  switch (state.kind) {
    case 'starting':
      return {
        listening: false,
        active: true,
        pending: false,
        tooltip: leave,
        status: state.reopening ? _('No sound. Opening again…') : _('Starting… just speak.'),
      };
    case 'installing':
      return {
        listening: false,
        active: true,
        pending: false,
        tooltip: leave,
        status: downloadingLine(state.percent),
      };
    case 'listening':
      return {
        listening: true,
        active: true,
        pending: state.partial !== '',
        tooltip: state.partial !== '' ? _('Send what was heard now.') : leave,
        status:
          state.partial === ''
            ? textOnly
              ? _('Listening… I answer in writing.')
              : _('Listening… speak, I send when you stop.')
            : state.waiting
              ? waitingLine(state.partial)
              : state.partial,
      };
    case 'speaking':
      return {
        listening: state.listening === true,
        active: true,
        pending: false,
        tooltip: _('Tap to interrupt and speak.'),
        // An echo-cancelled microphone stays open: saying something is enough to interrupt.
        status: state.listening === true ? _('Speaking… talk to interrupt.') : _('Speaking…'),
      };
    case 'error':
      return {
        listening: false,
        active: false,
        pending: false,
        tooltip: leave,
        status: fmt(_('Conversation failed: {message}'), { message: state.message }),
      };
    case 'ended':
      return state.reason === 'silence'
        ? {
            listening: false,
            active: false,
            pending: false,
            tooltip: '',
            status: _('Conversation ended after silence.'),
          }
        : null;
    case 'idle':
      return null;
  }
}

/**
 * A held utterance that waits for the person to go on. The word comes first: the slot is one line
 * that ends in an ellipsis, and the wait must not look like a hang because its sign was cut off.
 */
export function waitingLine(text: string): string {
  return fmt(_('Waiting… {text}'), { text });
}
