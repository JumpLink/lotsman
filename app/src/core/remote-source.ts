/**
 * Where the window reads other devices' sessions from (ADR 0034 §8): its own device node while it runs
 * one, else `listen`'s through the session host's link. Never both, never a second node.
 *
 * No `gi://`.
 */

import {
  LinkCaller,
  pipedTunnel,
  type CopyCall,
  type FrameLink,
  type LinkedDevices,
  type OfferSource,
  type SessionFetcher,
  type TakeOverRequest,
  type TakeOverResult,
  type TakeOverTarget,
  type WireSession,
  type WireTranscript,
} from '@lotsman/core';

import type { RemotePeer } from './remote-peers.ts';

type TakeOver = (
  device: string,
  request: Omit<TakeOverRequest, 'toDevice'>,
  target: TakeOverTarget,
) => Promise<TakeOverResult>;

export interface OwnNode {
  /** The window's node state: `'listen'` while `lotsman listen` holds the node. */
  readonly state: () => string;
  peers(): RemotePeer[];
  readonly fetcher: SessionFetcher;
  /** A tunnel to a device's session host through the window's node; throws while it runs none. */
  openTunnel?(device: string): FrameLink;
  readonly takeOver?: TakeOver;
  readonly offers?: OfferSource;
  readonly copyCall?: CopyCall;
  sendFile?(
    device: string,
    bytes: Uint8Array,
    offer: { readonly name?: string; readonly mime?: string; readonly meta?: unknown },
  ): Promise<string>;
}

export interface RemoteSource {
  peers(): Promise<RemotePeer[]>;
  readonly fetcher: SessionFetcher;
  /** `listen` holds the node and the window has no link to it: nothing to show, the sidebar says so. */
  listenHoldsNode(): boolean;
  /**
   * A caller to a device's session host (plan 4.8): through the window's node, or through `listen`'s
   * (a fresh local link piped into the tunnel, `devices.pipe`). Rejects when neither reaches it.
   */
  tunnel(device: string): Promise<LinkCaller>;
  /** Take a session over from a device (ADR 0040), through whichever node reaches it. */
  readonly takeOver: TakeOver;
  /** Move a session of this device to another one (ADR 0040), through whichever node reaches it. */
  readonly offers: OfferSource;
  /** A request about copied settings to a device (ADR 0070), through whichever node reaches it. */
  readonly copyCall: CopyCall;
  /**
   * Bytes to a device as a file (ADR 0036 §4): through the window's own node, or through `listen`'s
   * while it holds the node (`devices.send-file`, at most `LINK_FILE_MAX_BYTES`).
   */
  upload(
    device: string,
    bytes: Uint8Array,
    offer: { readonly name?: string; readonly mime?: string; readonly meta?: unknown },
  ): Promise<string>;
}

export function remoteSource(
  own: OwnNode,
  linked: () => LinkedDevices | null,
  /** A fresh link to `listen`'s session host, for a pipe; absent: no pipe through `listen`. */
  connectListen?: () => Promise<LinkCaller | null>,
): RemoteSource {
  const via = (): LinkedDevices | null => (own.state() === 'listen' ? linked() : null);
  /** Take-overs running now, by device and session: a second click must not start a second round. */
  const taking = new Set<string>();
  const offers = (): OfferSource => {
    const source = via()?.offers ?? own.offers;
    if (!source) throw new Error('no node in this window');
    return source;
  };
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
      readPagePiece: async (device, id, page, at) => {
        const fetcher = via()?.fetcher ?? own.fetcher;
        if (!fetcher.readPagePiece) throw new Error('no page comes this way');
        return fetcher.readPagePiece(device, id, page, at);
      },
    },
    upload: (device, bytes, offer) => {
      const link = via();
      if (link) return link.sendFile(device, bytes, offer);
      if (!own.sendFile) return Promise.reject(new Error('no node in this window'));
      return own.sendFile(device, bytes, offer);
    },
    listenHoldsNode: () => own.state() === 'listen' && linked() === null,
    takeOver: async (device, request, target) => {
      const take = via()?.takeOver ?? own.takeOver;
      if (!take) throw new Error('no node in this window');
      const key = JSON.stringify([device, request.sessionId]);
      if (taking.has(key)) return { state: 'busy' };
      taking.add(key);
      try {
        return await take(device, request, target);
      } finally {
        taking.delete(key);
      }
    },
    offers: {
      prepare: async (device, id, round) => offers().prepare(device, id, round),
      offer: async (device, id, report) => offers().offer(device, id, report),
      outcome: async (id) => offers().outcome(id),
    },
    copyCall: async (device, method, params) => {
      const call = via()?.copyCall ?? own.copyCall;
      if (!call) throw new Error('no node in this window');
      return call(device, method, params);
    },
    tunnel: async (device) => {
      if (via() && connectListen)
        return pipedTunnel(async () => {
          const caller = await connectListen();
          if (!caller) throw new Error('lotsman listen is not reachable');
          return caller;
        }, device);
      if (!own.openTunnel) throw new Error('no node in this window');
      return new LinkCaller(own.openTunnel(device));
    },
  };
}
