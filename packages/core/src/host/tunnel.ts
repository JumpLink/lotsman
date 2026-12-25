/**
 * A link inside another link (plan 4.8): the session host's frames (`host-server.ts`) carried over the
 * device channel, so a paired device follows and drives a session with the same calls a window uses over
 * the local link. The device node multiplexes any number of them on one channel (`DeviceTunnels`, topic
 * `s.link`); this file is only the end a server or a `LinkCaller` holds.
 *
 * What the frames may do is the server's check, per call, against the device's rights (`mayCall`). A
 * tunnel carries no right of its own: guardrail 1, a link is a scope.
 *
 * No `gi://`.
 */

import { LinkCaller, type Frame, type FrameLink } from './local-link.ts';

/** The topic of tunnel frames on the device channel. */
export const TUNNEL_TOPIC = 's.link';

/** One frame on the device channel: tunnel `t`, which end it goes to, and one of `f`, `ack`, `from`, `end`. */
export interface TunnelFrame {
  readonly t: string;
  readonly to: 'origin' | 'viewer';
  readonly f?: Frame;
  /** The number of `f`, from 1. An older Lotsman sends none. */
  readonly n?: number;
  /** All frames up to this number arrived. */
  readonly ack?: number;
  /** Send the frames from this number on (again). */
  readonly from?: number;
  readonly end?: true;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

export function parseTunnelFrame(value: unknown): TunnelFrame | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v['t'] !== 'string' || v['t'] === '' || v['t'].length > 64) return null;
  if (v['to'] !== 'origin' && v['to'] !== 'viewer') return null;
  const f = v['f'];
  const t = v['t'];
  const to = v['to'] as TunnelFrame['to'];
  if (v['end'] === true) return { t, to, end: true };
  if (isCount(v['ack'])) return { t, to, ack: v['ack'] };
  if (isCount(v['from'])) return { t, to, from: v['from'] };
  if (typeof f !== 'object' || f === null || Array.isArray(f)) return null;
  return { t, to, f: f as Frame, ...(isCount(v['n']) ? { n: v['n'] } : {}) };
}

/** One end of a tunnel: frames handed in by the node, frames out through `send`. */
export class TunnelLink implements FrameLink {
  readonly #out: (frame: Frame) => void;
  readonly #end: () => void;
  readonly #onClose = new Set<() => void>();
  #onFrame: (frame: Frame) => void = () => undefined;
  #closed = false;

  /** `out` sends a frame to the other end; `end` tells it this end closed. */
  constructor(out: (frame: Frame) => void, end: () => void) {
    this.#out = out;
    this.#end = end;
  }

  get closed(): boolean {
    return this.#closed;
  }

  onFrame(handler: (frame: Frame) => void): void {
    this.#onFrame = handler;
  }

  onClose(handler: () => void): () => void {
    if (this.#closed) {
      handler();
      return () => undefined;
    }
    this.#onClose.add(handler);
    return () => this.#onClose.delete(handler);
  }

  send(frame: Frame): void {
    if (!this.#closed) this.#out(frame);
  }

  /** This end closes and tells the other. */
  close(): void {
    if (this.#closed) return;
    this.#end();
    this.ended();
  }

  /** A frame from the other end. */
  deliver(frame: Frame): void {
    if (!this.#closed) this.#onFrame(frame);
  }

  /** The other end went away. */
  ended(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const handler of [...this.#onClose]) handler();
    this.#onClose.clear();
  }
}

/** Two links joined: what one receives the other sends, and either closing closes both. */
export function pipeLinks(a: FrameLink, b: FrameLink): void {
  a.onFrame((frame) => b.send(frame));
  b.onFrame((frame) => a.send(frame));
  a.onClose(() => b.close());
  b.onClose(() => a.close());
}

/**
 * Serve a device's tunnel with a host in another process (the node runs here, the sessions there): a
 * fresh local link says `as-device` first, so that host checks the device's own rights on every call,
 * then the two are joined. Frames that arrive meanwhile wait. A host that cannot be reached ends the
 * tunnel; the device's chat says the host went away.
 */
export function relayTunnel(tunnel: FrameLink, deviceId: string, connect: () => Promise<LinkCaller>): void {
  const waiting: Frame[] = [];
  tunnel.onFrame((frame) => waiting.push(frame));
  void (async () => {
    const caller = await connect();
    await caller.call('as-device', { device: deviceId });
    if (tunnel.closed) return caller.link.close();
    pipeLinks(tunnel, caller.link);
    for (const frame of waiting.splice(0)) caller.link.send(frame);
  })().catch(() => tunnel.close());
}

/**
 * A caller to a device's session host through the process that runs the node (`devices.pipe` on its
 * local link, ADR 0034 §9): a fresh link becomes the tunnel once that process said yes.
 */
export async function pipedTunnel(connect: () => Promise<LinkCaller>, deviceId: string): Promise<LinkCaller> {
  const caller = await connect();
  await caller.call('devices.pipe', { device: deviceId });
  return new LinkCaller(caller.link);
}
