/**
 * What the microphone button and the line under the entry say, as data — the `composerView` of push to talk.
 *
 * A renderer reads this and nothing else, so the states can be tested without a display. Sentences are
 * translated here (the library domain), with the model and size as named placeholders.
 */

import { _, fmt } from './i18n.ts';
import { heardBy } from './mic-view.ts';
import { downloadingLine } from './model-download.ts';
import type { PushToTalkMiss, PushToTalkState } from './push-to-talk.ts';
import { formatBytes, type RecognitionAvailability } from './transcribe.ts';

export interface DictationView {
  /** The button works: it can start a recording, or install the model. */
  readonly buttonEnabled: boolean;
  /** Pressed while recording; the button shows it. */
  readonly recording: boolean;
  /**
   * The button cannot record, and a press says why (`missSentence`) and asks the engine again. So it
   * stays pressable: greyed out, its reason was a tooltip, which a phone never shows, and a stale
   * "unavailable" stood until the app was restarted.
   */
  readonly explains: boolean;
  /** The next press installs a model instead of recording. */
  readonly installs: boolean;
  readonly tooltip: string;
  /** The line under the entry; `''` when there is nothing to say. */
  readonly status: string;
}

/** `m:ss` of a recording, for the line under the entry. */
export function recordingClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * `recordedSeconds`: how long the recording has run, from the surface's own clock; with it the
 * status line carries the running time, the visible proof that the microphone is on.
 * `service`: who writes it down, when it is not this device; both lines say so (ADR 0069).
 */
export function dictationView(
  state: PushToTalkState,
  availability: RecognitionAvailability,
  recordedSeconds?: number,
  service: string | null = null,
): DictationView {
  const hold = _('Hold to speak. The text is added to the message, not sent.');
  switch (state.kind) {
    case 'recording':
      // Not yet a hold: the press may be a tap, and a tap shows nothing of a recording.
      if (!state.held) break;
      return {
        buttonEnabled: true,
        recording: true,
        installs: false,
        explains: false,
        tooltip: hold,
        status: heardBy(
          service,
          recordedSeconds === undefined
            ? _('Listening… release to transcribe, Esc cancels.')
            : fmt(_('Recording {time} · release'), { time: recordingClock(recordedSeconds) }),
        ),
      };
    case 'transcribing':
      return {
        buttonEnabled: false,
        recording: false,
        installs: false,
        explains: false,
        tooltip: hold,
        status: service === null ? _('Transcribing…') : fmt(_('{service} writes it down…'), { service }),
      };
    case 'installing':
      return {
        buttonEnabled: false,
        recording: false,
        installs: false,
        // Pressable though it cannot record: the press says that the download still runs.
        explains: true,
        tooltip: hold,
        status: downloadingLine(state.percent),
      };
    case 'error':
      return {
        buttonEnabled: availability.kind === 'ready' || availability.kind === 'needs-model',
        recording: false,
        installs: availability.kind === 'needs-model',
        explains: false,
        tooltip: hold,
        status: fmt(_('Dictation failed: {message}'), { message: state.message }),
      };
    default:
      break;
  }
  switch (availability.kind) {
    case 'unavailable':
      return {
        buttonEnabled: false,
        recording: false,
        installs: false,
        explains: true,
        tooltip: availability.reason,
        status: '',
      };
    case 'needs-model': {
      const size = formatBytes(availability.bytes);
      const tooltip = size
        ? fmt(_('Needs {model}, {size}, downloaded once. Click to download.'), {
            model: availability.model,
            size,
          })
        : fmt(_('Needs {model}, downloaded once. Click to download.'), { model: availability.model });
      return { buttonEnabled: true, recording: false, installs: true, explains: false, tooltip, status: '' };
    }
    case 'ready':
      return {
        buttonEnabled: true,
        recording: false,
        installs: false,
        explains: false,
        tooltip: hold,
        status: '',
      };
  }
}

/**
 * The one sentence for a hold that brought no text (`PushToTalkMiss`), for the line under the bar.
 * Short enough for a phone's width; the engine's own reason is appended where there is one.
 */
export function missSentence(miss: PushToTalkMiss): string {
  switch (miss.kind) {
    case 'no-audio':
      return _('The microphone delivered no sound.');
    case 'no-words':
      return _('Nothing heard.');
    case 'busy':
      return _('Still transcribing the last recording.');
    case 'unavailable':
      return fmt(_('Dictation is not available: {reason}'), { reason: miss.reason });
    case 'installing':
      return _('Nothing recorded: the one-time model download is still running.');
    case 'interrupted':
      return _('Recording interrupted, nothing was sent.');
  }
}
