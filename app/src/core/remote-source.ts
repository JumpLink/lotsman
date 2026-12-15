/**
 * Where the window reads other devices' sessions from (ADR 0034 §8): its own device node while it runs
 * one, else `listen`'s through the session host's link. Never both, never a second node.
 *
 * No `gi://`.
 */

import type { LinkedDevices, SessionFetcher, WireSession, WireTranscript } from '@lotsman/core';

import type { RemotePeer } from './remote-peers.ts';

export interface OwnNode {
  /** The window's node state: `'listen'` while `lotsman listen` holds the node. */
  readonly state: () => string;
  peers(): RemotePeer[];
  readonly fetcher: SessionFetcher;
}

export interface RemoteSource {
  peers(): Promise<RemotePeer[]>;
  readonly fetcher: SessionFetcher;
  /** `listen` holds the node and the window has no link to it: nothing to show, the sidebar says so. */
  listenHoldsNode(): boolean;
}

export function remoteSource(own: OwnNode, linked: () => LinkedDevices | null): RemoteSource {
  const via = (): LinkedDevices | null => (own.state() === 'listen' ? linked() : null);
  return {
    peers: async () => {
      const link = via();
      return link ? link.peers() : own.peers();
    },
    fetcher: {
      listSessions: (device: string): Promise<WireSession[]> =>
        (via()?.fetcher ?? own.fetcher).listSessions(device),
      readSession: (device: string, id: string, after?: number): Promise<WireTranscript> =>
        (via()?.fetcher ?? own.fetcher).readSession(device, id, after),
    },
    listenHoldsNode: () => own.state() === 'listen' && linked() === null,
  };
}
