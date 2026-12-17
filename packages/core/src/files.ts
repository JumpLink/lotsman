/**
 * Files across devices (ADR 0036): the caps and the expiry, and the name a received file is shown
 * by. The transfer itself is `@gjsify/peer`'s blob API; where a file lands is the host's (an inbox).
 * Pure: no `gi://`, no file access.
 */

/** The largest file a device takes from another (decided 2026-12-15). */
export const FILE_MAX_BYTES = 64 * 1024 * 1024;
/** What one sending device may hold in this device's inbox at once. */
export const INBOX_MAX_BYTES = 512 * 1024 * 1024;
/** A received file is deleted this long after it arrived. */
export const FILE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The session an offer's image is for (`meta.prompt`, ADR 0036 §4), or `null` for a plain file. */
export function promptOf(offer: { readonly meta?: unknown }): string | null {
  const meta = offer.meta;
  if (typeof meta !== 'object' || meta === null) return null;
  const prompt = (meta as { prompt?: unknown }).prompt;
  return typeof prompt === 'string' && prompt !== '' ? prompt : null;
}

/**
 * The name a sender gave, for display only: its last path segment, without control characters, at
 * most 200 characters. Never used as a path (the stored name is the transfer id).
 */
export function displayName(name: string): string {
  const last =
    name
      .split(/[\\/]/)
      .filter((part) => part !== '' && part !== '.' && part !== '..')
      .at(-1) ?? '';
  // oxlint-disable-next-line no-control-regex -- control characters are what is removed
  const clean = last.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200);
  return clean === '' ? 'file' : clean;
}
