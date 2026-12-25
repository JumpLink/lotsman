/**
 * What a window does when the `lotsman listen` that runs its sessions ends while the window is open (ADR 0045):
 * it says so at once, looks for the next one, and takes over what the old one left cut off. Without this the
 * window went on showing every session as working, and none of them did.
 *
 * Pure over the link; no `gi://`.
 */

import { parseLeftTurns, type FrameLink, type LeftTurn, type LinkCaller } from '@lotsman/core';

/** How often the window looks for the next `listen`. systemd starts it 30 s after a death. */
export const RELINK_LOOK_MS = 2000;

/** What `lotsman listen` handed to a window. */
export interface HandedOver {
  readonly turns: readonly LeftTurn[];
  /** Tell it that they are on this window's record now. */
  readonly taken: () => void;
}

/** What `listen` found cut off, for this window. An older `listen` does not know the call and keeps them. */
export async function askForTurns(caller: LinkCaller): Promise<HandedOver> {
  return {
    turns: parseLeftTurns(await caller.call('turns').catch(() => [])),
    taken: () => void caller.call('turns.taken').catch(() => undefined),
  };
}

export interface HostWatcher {
  /** The host is gone, and every session it ran with it. */
  lost(): void;
  /** The next one answers. */
  back(handed: HandedOver): void;
}

/** Keep `caller` on a living host. Returns the way to stop, for a window that ends the link itself. */
export function followHost(
  caller: LinkCaller,
  connect: () => Promise<FrameLink | null>,
  watcher: HostWatcher,
  later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
): () => void {
  let stopped = false;
  const look = async (): Promise<void> => {
    if (stopped) return;
    const link = await connect().catch(() => null);
    if (stopped) return link?.close();
    if (!link || link.closed) return later(() => void look(), RELINK_LOOK_MS);
    caller.relink(link);
    const handed = await askForTurns(caller);
    // Gone again meanwhile: `onLost` has started the next look.
    if (!stopped && caller.link === link && !link.closed) watcher.back(handed);
  };
  const unwatch = caller.onLost(() => {
    if (stopped) return;
    watcher.lost();
    later(() => void look(), RELINK_LOOK_MS);
  });
  return () => {
    stopped = true;
    unwatch();
  };
}
