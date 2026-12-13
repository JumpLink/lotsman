/**
 * What a model download says while it runs (ADR 0010, "The microphone button", point 14).
 *
 * The first dictation after a fresh install fetches 670 MB; on a phone's mobile link that took
 * 21 minutes, behind one unchanging line. The line carries how far the download is, so a slow one
 * reads as slow and not as stuck.
 */

import { _, fmt } from './i18n.ts';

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
