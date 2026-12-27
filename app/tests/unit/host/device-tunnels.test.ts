/**
 * What carries a tunnel over a change of the channel (ADR 0059 §13), on wires the test holds: which frame
 * arrives, on which channel, and which one is lost.
 */

import { describe, expect, it } from '@gjsify/unit';

import { DeviceTunnels, type Frame, type FrameLink, type TunnelChannel } from '@lotsman/core';

const PHONE = 'phone';
const DESKTOP = 'desktop';

interface End {
  readonly tunnels: DeviceTunnels;
  readonly served: FrameLink[];
  current: Wire | undefined;
}

/** One direction of a channel: what is sent waits here until the test lets it arrive. */
class Wire implements TunnelChannel {
  isOpen = true;
  readonly waiting: unknown[] = [];
  publish(_topic: string, data: unknown): void {
    this.waiting.push(structuredClone(data));
  }
}

class Channel {
  readonly toDesktop = new Wire();
  readonly toPhone = new Wire();
}

/** `older`: that end is a Lotsman that neither numbers its frames nor asks for any. */
function setup({ older = false, graceMs = 10_000 } = {}) {
  const end = (): End => {
    const self: End = {
      served: [],
      current: undefined,
      tunnels: new DeviceTunnels({
        channelFor: () => self.current,
        serve: () => (link) => void self.served.push(link),
        graceMs,
      }),
    };
    return self;
  };
  const phone = end();
  const desktop = end();
  const toDesktop = (data: unknown) => desktop.tunnels.receive(PHONE, data);
  const toPhone = (data: unknown) => {
    const { n: _number, ...rest } = data as Record<string, unknown>;
    if (!older) phone.tunnels.receive(DESKTOP, data);
    else if ('f' in rest || 'end' in rest) phone.tunnels.receive(DESKTOP, rest);
  };
  return {
    phone,
    desktop,
    /** Both ends take `channel` as the one to send on. */
    attach(channel: Channel): void {
      phone.current = channel.toDesktop;
      desktop.current = channel.toPhone;
      phone.tunnels.attached(DESKTOP);
      desktop.tunnels.attached(PHONE);
    },
    /** `channel` closes; what is still on it is lost. */
    close(channel: Channel): void {
      channel.toDesktop.isOpen = channel.toPhone.isOpen = false;
      channel.toDesktop.waiting.length = channel.toPhone.waiting.length = 0;
      phone.tunnels.detached(DESKTOP, false);
      desktop.tunnels.detached(PHONE, false);
    },
    /** Let everything arrive, answers to it too. */
    settle(...channels: Channel[]): void {
      const isWaiting = () => channels.some((c) => c.toDesktop.waiting.length + c.toPhone.waiting.length > 0);
      while (isWaiting())
        for (const { toDesktop: out, toPhone: back } of channels) {
          for (const data of out.waiting.splice(0)) toDesktop(data);
          for (const data of back.waiting.splice(0)) toPhone(data);
        }
    },
  };
}

/** A tunnel that both ends know, with what each end got. */
function open(s: ReturnType<typeof setup>, first: Channel) {
  s.attach(first);
  const viewer = s.phone.tunnels.open(DESKTOP);
  const atPhone: unknown[] = [];
  const atDesktop: unknown[] = [];
  viewer.onFrame((frame) => atPhone.push(frame['i']));
  viewer.send({ i: 'open' });
  s.settle(first);
  const origin = s.desktop.served[0]!;
  origin.onFrame((frame: Frame) => atDesktop.push(frame['i']));
  origin.send({ i: 'opened' });
  s.settle(first);
  return { viewer, origin, atPhone, atDesktop };
}

export default async () => {
  await describe('device tunnels — a change of the channel', async () => {
    await it('puts frames in order that overtake others on the new channel', async () => {
      const s = setup();
      const [relayed, direct] = [new Channel(), new Channel()];
      const t = open(s, relayed);
      t.origin.send({ i: 1 });
      t.origin.send({ i: 2 });
      s.attach(direct);
      t.origin.send({ i: 3 });
      s.settle(direct);
      s.settle(relayed, direct);
      s.close(relayed);
      s.settle(direct);
      expect(t.atPhone).toStrictEqual(['opened', 1, 2, 3]);
      expect(t.viewer.closed || t.origin.closed).toBe(false);
    });

    await it('sends again what was lost with the old channel', async () => {
      const s = setup();
      const [direct, relayed] = [new Channel(), new Channel()];
      const t = open(s, direct);
      t.origin.send({ i: 1 });
      t.viewer.send({ i: 'a' });
      s.close(direct);
      // Said while there is no channel at all.
      t.origin.send({ i: 2 });
      t.viewer.send({ i: 'b' });
      s.attach(relayed);
      s.settle(relayed);
      expect(t.atPhone).toStrictEqual(['opened', 1, 2]);
      expect(t.atDesktop).toStrictEqual(['a', 'b']);
    });

    await it('does so after many frames, of which it keeps only the unconfirmed ones', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      const t = open(s, first);
      for (let i = 0; i < 3000; i++) {
        t.origin.send({ i });
        s.settle(first);
      }
      t.origin.send({ i: 3000 });
      s.close(first);
      s.attach(second);
      // Not the whole conversation again: at most what one confirmation covers.
      s.desktop.tunnels.receive(PHONE, second.toDesktop.waiting.shift());
      expect(second.toPhone.waiting.length <= 18).toBe(true);
      s.settle(second);
      expect(t.atPhone.length).toBe(3002);
      expect(t.atPhone.at(-1)).toBe(3000);
    });

    await it('ends rather than goes on with a gap', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      const t = open(s, first);
      // Nothing of this arrives, and it is more than an end keeps.
      for (let i = 0; i < 13; i++) t.origin.send({ i, text: 'x'.repeat(1_000_000) });
      s.close(first);
      s.attach(second);
      s.settle(second);
      expect(t.atPhone).toStrictEqual(['opened']);
      expect(t.viewer.closed).toBe(true);
      expect(t.origin.closed).toBe(true);
    });

    await it('goes on after 30 s of a busy chat without a channel', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      const t = open(s, first);
      s.close(first);
      // Measured: 50 updates a second are 3300 frames and 3.3 MB in 30 s.
      for (let i = 0; i < 3300; i++) t.origin.send({ i, text: 'x'.repeat(1000) });
      s.attach(second);
      s.settle(second);
      expect(t.atPhone.length).toBe(3301);
      expect(t.atPhone.at(-1)).toBe(3299);
      expect(t.viewer.closed || t.origin.closed).toBe(false);
    });

    await it('keeps for all chats of a device together what a channel takes twice, and ends the largest', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      const small = open(s, first);
      const others = [1, 2].map(() => {
        const viewer = s.phone.tunnels.open(DESKTOP);
        viewer.send({ i: 'open' });
        s.settle(first);
        const origin = s.desktop.served.at(-1)!;
        origin.send({ i: 'opened' });
        s.settle(first);
        return { viewer, origin };
      });
      s.close(first);
      small.origin.send({ i: 'small' });
      const [large, largest] = others.map(({ origin }) => origin) as [FrameLink, FrameLink];
      for (let i = 0; i < 7; i++) {
        largest.send({ i, text: 'x'.repeat(1_000_000) });
        if (i > 0) large.send({ i, text: 'x'.repeat(1_000_000) });
      }
      s.attach(second);
      // The phone asks for what it misses, and once more when the old channel is gone.
      s.phone.tunnels.detached(DESKTOP, false);
      for (const data of second.toDesktop.waiting.splice(0)) s.desktop.tunnels.receive(PHONE, data);
      const bytes = second.toPhone.waiting.reduce<number>(
        (sum, data) => sum + JSON.stringify(data).length,
        0,
      );
      expect(bytes > 11 * 1024 * 1024).toBe(true);
      expect(bytes < 24 * 1024 * 1024).toBe(true);
      s.settle(second);
      expect(small.atPhone).toStrictEqual(['opened', 'small']);
      expect(others.map(({ viewer }) => viewer.closed)).toStrictEqual([false, true]);
    });

    await it('ends at both sides when only one side still has it', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      const t = open(s, first);
      // The end said here never arrives.
      s.close(first);
      t.origin.close();
      s.attach(second);
      s.settle(second);
      expect(t.viewer.closed).toBe(true);
    });

    await it('ends when no channel comes in time, and not before', async () => {
      const s = setup({ graceMs: 60 });
      const t = open(s, new Channel());
      s.close(new Channel());
      expect(t.viewer.closed).toBe(false);
      s.phone.current = s.desktop.current = undefined;
      s.phone.tunnels.detached(DESKTOP, false);
      expect(t.viewer.closed).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(t.viewer.closed).toBe(true);
    });

    await it('opens a tunnel whose second frame arrives before its first', async () => {
      const s = setup();
      const [first, second] = [new Channel(), new Channel()];
      s.attach(first);
      const viewer = s.phone.tunnels.open(DESKTOP);
      viewer.send({ i: 1 });
      s.attach(second);
      viewer.send({ i: 2 });
      s.settle(second);
      expect(s.desktop.served.length).toBe(1);
      const got: unknown[] = [];
      s.desktop.served[0]!.onFrame((frame) => got.push(frame['i']));
      viewer.send({ i: 3 });
      s.settle(first, second);
      expect(got).toStrictEqual([3]);
      expect(viewer.closed).toBe(false);
    });

    await it('ends with its channel when the other end is an older Lotsman, which does the same', async () => {
      const s = setup({ older: true });
      const [first, second] = [new Channel(), new Channel()];
      const t = open(s, first);
      expect(t.atPhone).toStrictEqual(['opened']);
      s.attach(second);
      s.close(first);
      expect(t.viewer.closed).toBe(true);
    });
  });
};
