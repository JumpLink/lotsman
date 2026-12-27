/**
 * The tunnels of a device node (plan 4.8), and how they survive a change of the channel under them
 * (ADR 0059 §13): a direct path replaces a relayed one, or a phone leaves the house and comes back over
 * the relay. `@gjsify/peer` finishes requests and files on the old channel; a tunnel is a stream of
 * events, so the frames are carried over here.
 *
 * Every frame has a number and is kept until the other end confirmed it. On a new channel each end says
 * from which number on it needs the frames. What cannot be sent again ends the tunnel: a chat never goes
 * on with a gap. Without a channel a tunnel waits `graceMs`.
 *
 * An end that does not number its frames is an older Lotsman, which drops its tunnels with the channel.
 * So does this end then.
 *
 * No `gi://`.
 */

import { randomBytes } from 'node:crypto';

import type { Frame, FrameLink } from './local-link.ts';
import { TUNNEL_TOPIC, TunnelLink, parseTunnelFrame, type TunnelFrame } from './tunnel.ts';

/** What a tunnel needs of a device channel. */
export interface TunnelChannel {
  readonly isOpen: boolean;
  publish(topic: string, data: unknown): void;
}

export interface DeviceTunnelsOptions {
  /** The channel to send on now. */
  readonly channelFor: (deviceId: string) => TunnelChannel | undefined;
  /** Take a tunnel a device opened; `null` when it is not served. */
  readonly serve: (deviceId: string) => ((link: FrameLink) => void) | null;
  /** How long a tunnel waits for a new channel. Default 45 s. */
  readonly graceMs?: number;
}

type Side = 'origin' | 'viewer';

/**
 * `PeerLink` tries again 31 to 39 s after a channel broke, and before that after 15 to 19 s. With less than this a
 * break of 20 s could end every chat, although the device was back.
 */
const GRACE_MS = 45_000;
/** A confirmation goes out every this many frames. */
const ACK_EVERY = 16;
/**
 * What the unconfirmed frames of all tunnels of a device may take together. Beyond it the largest tunnel lets go
 * of its own, all of them since one gap is enough, and ends at the next change of the channel. After a change
 * everything may be asked for twice, and `@gjsify/peer` ends a channel that holds more than 32 MiB. A busy chat
 * sends 11 MiB in 45 s, counted like this.
 */
const KEEP_MAX_BYTES = 12 * 1024 * 1024;
/** What the channel counts for a message beside its text. */
const FRAME_OVERHEAD_BYTES = 1024;

interface KeptFrame {
  readonly f: Frame;
  readonly bytes: number;
}

interface Tunnel {
  readonly device: string;
  readonly side: Side;
  readonly t: string;
  readonly link: TunnelLink;
  /** Frames the other end did not confirm yet; the last one has the number `sent`. */
  kept: KeptFrame[];
  keptBytes: number;
  sent: number;
  received: number;
  /** Whether the other end numbers its frames; `null` until its first one. */
  numbered: boolean | null;
  /** The number last asked for because of a gap, so that a burst behind it asks once. */
  asked: number;
}

export class DeviceTunnels {
  readonly #options: DeviceTunnelsOptions;
  readonly #tunnels = new Map<string, Tunnel>();
  readonly #waiting = new Map<string, ReturnType<typeof setTimeout>>();
  /** Not `1`, `2`, …: after a restart the other end may still hold a tunnel of the last run. */
  readonly #run = randomBytes(6).toString('hex');
  #next = 1;

  constructor(options: DeviceTunnelsOptions) {
    this.#options = options;
  }

  open(deviceId: string): FrameLink {
    return this.#add(deviceId, 'viewer', `${this.#run}-${this.#next++}`).link;
  }

  /** A device has a new channel, and it is the one to send on. */
  attached(deviceId: string): void {
    clearTimeout(this.#waiting.get(deviceId));
    this.#waiting.delete(deviceId);
    this.#resume(deviceId);
  }

  /** A channel of the device closed; there may be another one. `isGone`: the device may not come back. */
  detached(deviceId: string, isGone: boolean): void {
    for (const tunnel of this.#of(deviceId)) if (isGone || !tunnel.numbered) this.#drop(tunnel);
    if (this.#options.channelFor(deviceId)?.isOpen) return this.#resume(deviceId);
    if (this.#waiting.has(deviceId) || this.#of(deviceId).length === 0) return;
    const timer = setTimeout(() => {
      this.#waiting.delete(deviceId);
      for (const tunnel of this.#of(deviceId)) this.#drop(tunnel);
    }, this.#options.graceMs ?? GRACE_MS);
    timer.unref?.();
    this.#waiting.set(deviceId, timer);
  }

  stop(): void {
    for (const timer of this.#waiting.values()) clearTimeout(timer);
    this.#waiting.clear();
    for (const tunnel of [...this.#tunnels.values()]) this.#drop(tunnel);
  }

  /** A `s.link` event of a device. */
  receive(deviceId: string, data: unknown): void {
    const frame = parseTunnelFrame(data);
    if (!frame) return;
    // `to: origin` is for an end this node serves, `to: viewer` for one it opened.
    let tunnel = this.#tunnels.get(keyOf(deviceId, frame.to, frame.t));
    if (frame.end) {
      if (tunnel) this.#drop(tunnel);
      return;
    }
    if (!tunnel) {
      const back = { t: frame.t, to: other(frame.to) };
      if (frame.from !== undefined) return this.#publish(deviceId, { ...back, end: true });
      if (frame.to !== 'origin' || !frame.f) return;
      // It overtook the first frame on another channel, or the tunnel has ended: the other end knows which.
      if ((frame.n ?? 1) > 1) return this.#publish(deviceId, { ...back, from: 1 });
      const serve = this.#options.serve(deviceId);
      if (!serve) return this.#publish(deviceId, { ...back, end: true });
      tunnel = this.#add(deviceId, 'origin', frame.t);
      serve(tunnel.link);
    }
    if (frame.ack !== undefined) this.#confirmed(tunnel, frame.ack);
    else if (frame.from !== undefined) this.#sendAgain(tunnel, frame.from);
    else if (frame.f) this.#take(tunnel, frame.f, frame.n);
  }

  #take(tunnel: Tunnel, f: Frame, n: number | undefined): void {
    tunnel.numbered ??= n !== undefined;
    if (n !== undefined) {
      if (n <= tunnel.received) return;
      if (n > tunnel.received + 1) {
        if (tunnel.asked !== tunnel.received + 1) this.#ask(tunnel);
        return;
      }
      tunnel.received = n;
      if (n % ACK_EVERY === 0) this.#tell(tunnel, { ack: n });
    }
    tunnel.link.deliver(f);
  }

  #send(tunnel: Tunnel, f: Frame): void {
    if (tunnel.numbered === false) return this.#tell(tunnel, { f });
    // First sent, then counted: a frame the channel refuses as too large was never part of the tunnel.
    this.#tell(tunnel, { f, n: tunnel.sent + 1 });
    tunnel.sent += 1;
    const bytes = Buffer.byteLength(JSON.stringify(f)) + FRAME_OVERHEAD_BYTES;
    tunnel.kept.push({ f, bytes });
    tunnel.keptBytes += bytes;
    this.#limit(tunnel.device);
  }

  #limit(deviceId: string): void {
    const tunnels = this.#of(deviceId);
    let over = tunnels.reduce((sum, { keptBytes }) => sum + keptBytes, 0) - KEEP_MAX_BYTES;
    while (over > 0) {
      const largest = tunnels.reduce((a, b) => (b.keptBytes > a.keptBytes ? b : a));
      over -= letGo(largest, largest.kept.length);
    }
  }

  #confirmed(tunnel: Tunnel, n: number): void {
    const first = tunnel.sent - tunnel.kept.length + 1;
    if (n >= first && n <= tunnel.sent) letGo(tunnel, n - first + 1);
  }

  #sendAgain(tunnel: Tunnel, from: number): void {
    this.#confirmed(tunnel, from - 1);
    const first = tunnel.sent - tunnel.kept.length + 1;
    if (from !== first) return tunnel.link.close();
    try {
      tunnel.kept.forEach(({ f }, i) => this.#tell(tunnel, { f, n: first + i }));
    } catch {
      // Kept while there was no channel, and too large for one.
      tunnel.link.close();
    }
  }

  #ask(tunnel: Tunnel): void {
    tunnel.asked = tunnel.received + 1;
    this.#tell(tunnel, { from: tunnel.asked });
  }

  #resume(deviceId: string): void {
    for (const tunnel of this.#of(deviceId)) if (tunnel.numbered) this.#ask(tunnel);
  }

  #add(device: string, side: Side, t: string): Tunnel {
    const key = keyOf(device, side, t);
    const link: TunnelLink = new TunnelLink(
      (f) => this.#send(tunnel, f),
      () => this.#tell(tunnel, { end: true }),
    );
    const tunnel: Tunnel = {
      device,
      side,
      t,
      link,
      kept: [],
      keptBytes: 0,
      sent: 0,
      received: 0,
      numbered: null,
      asked: 0,
    };
    this.#tunnels.set(key, tunnel);
    link.onClose(() => this.#tunnels.delete(key));
    return tunnel;
  }

  #drop(tunnel: Tunnel): void {
    tunnel.link.ended();
  }

  #of(deviceId: string): Tunnel[] {
    return [...this.#tunnels.values()].filter(({ device }) => device === deviceId);
  }

  #tell(tunnel: Tunnel, what: Omit<TunnelFrame, 't' | 'to'>): void {
    this.#publish(tunnel.device, { t: tunnel.t, to: other(tunnel.side), ...what });
  }

  #publish(deviceId: string, frame: TunnelFrame): void {
    const channel = this.#options.channelFor(deviceId);
    if (channel?.isOpen) channel.publish(TUNNEL_TOPIC, frame);
  }
}

/** Drop the `count` oldest frames `tunnel` keeps; returns their bytes. */
function letGo(tunnel: Tunnel, count: number): number {
  const bytes = tunnel.kept.splice(0, count).reduce((sum, frame) => sum + frame.bytes, 0);
  tunnel.keptBytes -= bytes;
  return bytes;
}

const other = (side: Side): Side => (side === 'origin' ? 'viewer' : 'origin');

const keyOf = (device: string, side: Side, t: string): string => `${side}:${device}:${t}`;
