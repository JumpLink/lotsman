/**
 * How often a window asks paired devices for their sessions (`s.list`, `s.read`, ADR 0034). Every request
 * costs both devices something, a phone most of all, so it is asked often only for what somebody can see.
 * **Out of sight nothing is asked at all**: the window then only looks who is connected, which its own node
 * knows, so that an agent that asks for the devices is told the truth. The lists come at once when it is back.
 *
 * **Nothing a person waits for depends on it**: a question of another device comes by itself (`q.open`), and a
 * session open on its page is heard live.
 */

/**
 * Whether anybody can see the window. A locked screen is asked for by itself: GNOME says `suspended` of a window
 * that is covered or minimized, but a window behind the lock screen counts as shown, for hours.
 */
export function inSight(window: {
  readonly mapped: boolean;
  readonly suspended: boolean;
  readonly locked: boolean;
}): boolean {
  return window.mapped && !window.suspended && !window.locked;
}

export interface RemoteView {
  /** The window can be seen (`inSight`). */
  readonly window: boolean;
  /** The session list is on screen (a narrow window shows it or the conversation). */
  readonly list: boolean;
  /** A session of another device is on screen. */
  readonly page: boolean;
}

export const REMOTE_SEEN_MS = 2_000;
export const REMOTE_ASIDE_MS = 10_000;
/** Out of sight: how often it looks who is connected. No list is asked for. */
export const REMOTE_HIDDEN_MS = 30_000;

export function remotePaceMs({ window, list, page }: RemoteView): number {
  if (!window) return REMOTE_HIDDEN_MS;
  return list || page ? REMOTE_SEEN_MS : REMOTE_ASIDE_MS;
}

/** Whether to ask now, on a timer that fires every `REMOTE_SEEN_MS`. It never fires to the millisecond. */
export function remoteDue(sinceMs: number, view: RemoteView): boolean {
  return sinceMs < 0 || sinceMs >= remotePaceMs(view) - REMOTE_SEEN_MS / 2;
}
