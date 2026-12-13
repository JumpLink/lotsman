/**
 * What a model download says while it runs (ADR 0010, "The microphone button", point 14).
 *
 * The first dictation after a fresh install fetches 670 MB; on a phone's mobile link that took
 * 21 minutes, behind one unchanging line. The line carries how far the download is, so a slow one
 * reads as slow and not as stuck.
 */

import { _, fmt } from './i18n.ts';
import { formatBytes } from './transcribe.ts';

/** A download's fraction as a whole percent; 100 only when everything has arrived. */
export function downloadPercent(fraction: number): number {
  if (!Number.isFinite(fraction) || fraction <= 0) return 0;
  if (fraction >= 1) return 100;
  return Math.min(99, Math.floor(fraction * 100));
}

/** The line of a running model download. Fits the entry of a 360 px phone in both catalogues. */
export function downloadingLine(percent: number | undefined): string {
  return percent === undefined
    ? _('Downloading the speech model…')
    : fmt(_('Downloading speech model {percent} %'), { percent: String(percent) });
}

/** The question before a download on a metered connection, as data; the widget only draws it. */
export interface DownloadNotice {
  readonly heading: string;
  readonly body: string;
  readonly accept: string;
  readonly cancel: string;
}

/**
 * Who is asked before a model download. A tap on the microphone is consent on Wi-Fi; on a connection
 * the system calls metered (a phone's mobile data) hundreds of MB are asked for first.
 */
export interface DownloadConsent {
  /** Whether the connection in use is metered. What it throws counts as "not metered". */
  metered(): boolean;
  /** Resolves `true` only for an explicit yes. */
  confirm(notice: DownloadNotice): Promise<boolean>;
  /**
   * Take the open question away: what asked it has ended meanwhile, and an answer would do
   * nothing. `confirm` then resolves as a no. Absent: the question stays until answered.
   */
  dismiss?(): void;
}

export function meteredDownloadNotice(bytes: number | null): DownloadNotice {
  const size = formatBytes(bytes);
  return {
    heading: _('Download on a metered connection?'),
    body: size
      ? fmt(
          _(
            'This connection is metered. The speech model is downloaded once ({size}); after that, recognition runs on this device.',
          ),
          { size },
        )
      : _(
          'This connection is metered. The speech model is downloaded once; after that, recognition runs on this device.',
        ),
    accept: _('Download'),
    cancel: _('Not now'),
  };
}

/** Whether a download of `bytes` may start now: always off a metered connection, else only after a yes. */
export async function downloadAllowed(
  bytes: number | null,
  consent: DownloadConsent | undefined,
): Promise<boolean> {
  if (!consent) return true;
  let metered = false;
  try {
    metered = consent.metered();
  } catch {
    // No answer from the system is not a reason to block dictation.
  }
  if (!metered) return true;
  try {
    return (await consent.confirm(meteredDownloadNotice(bytes))) === true;
  } catch {
    return false;
  }
}
