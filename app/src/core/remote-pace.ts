/**
 * How often a window asks paired devices for their sessions (`s.list`, `s.read`, ADR 0034). Every request
 * costs both devices something, a phone most of all, so it is asked often only for what somebody can see.
 *
 * **Nothing a person waits for depends on it**: a question of another device comes by itself (`q.open`), and a
 * session open on its page is heard live.
 */

export interface RemoteView {
  /** The window can be seen: it is there, and the desktop did not say it is out of sight. */
  readonly window: boolean;
  /** The session list is on screen (a narrow window shows it or the conversation). */
  readonly list: boolean;
  /** A session of another device is on screen. */
  readonly page: boolean;
}

export const REMOTE_SEEN_MS = 2_000;
export const REMOTE_ASIDE_MS = 10_000;
export const REMOTE_HIDDEN_MS = 30_000;

export function remotePaceMs({ window, list, page }: RemoteView): number {
  if (!window) return REMOTE_HIDDEN_MS;
  return list || page ? REMOTE_SEEN_MS : REMOTE_ASIDE_MS;
}

/** Whether to ask now, on a timer that fires every `REMOTE_SEEN_MS`. It never fires to the millisecond. */
export function remoteDue(sinceMs: number, view: RemoteView): boolean {
  return sinceMs < 0 || sinceMs >= remotePaceMs(view) - REMOTE_SEEN_MS / 2;
}
