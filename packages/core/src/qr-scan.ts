/**
 * What a scanned QR code may do on the Devices page (ADR 0033): a `gjsify-peer:` pairing code fills the
 * field and is offered for pairing, which the person still confirms; anything else is shown as rejected
 * and never paired with. Pure, so the decision is tested without a camera.
 */

import { parsePairingUri } from '@gjsify/peer';

import { _, fmt } from './i18n.ts';

export type ScannedCode =
  | { readonly kind: 'pairing'; readonly uri: string; readonly name: string; readonly id: string }
  | { readonly kind: 'rejected'; readonly preview: string; readonly reason: string };

/** How much of a rejected payload is shown: enough to recognise it, not a wall of text. */
const PREVIEW_CHARS = 80;

/** One line, control characters dropped, cut at `PREVIEW_CHARS`. */
function preview(text: string): string {
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line;
}

/** Sort a scanned text: a valid pairing code, or a rejected payload with why. */
export function classifyScannedCode(text: string): ScannedCode {
  const trimmed = text.trim();
  try {
    const payload = parsePairingUri(trimmed);
    return { kind: 'pairing', uri: trimmed, name: payload.name, id: payload.id };
  } catch (error) {
    const reason = trimmed.startsWith('gjsify-peer:')
      ? fmt(_('a damaged pairing code ({reason})'), {
          reason: error instanceof Error ? error.message : String(error),
        })
      : _('not a pairing code');
    return { kind: 'rejected', preview: preview(trimmed), reason };
  }
}
