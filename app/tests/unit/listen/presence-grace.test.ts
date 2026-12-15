/**
 * A brief channel swap (`@gjsify/peer` upgrading to the winning path) must not show a device
 * offline, and only a real change of state counts as a reconnect. Synthetic clock, no channels.
 */

import { describe, expect, it } from '@gjsify/unit';

import { PresenceGrace } from '@lotsman/core';

function clock() {
  let t = 1_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

export default async () => {
  await describe('PresenceGrace', async () => {
    await it('a device never seen is offline', async () => {
      const c = clock();
      expect(new PresenceGrace(5000, c.now).online('d')).toBe(false);
    });

    await it('a swap inside the grace stays online and is not a reconnect', async () => {
      const c = clock();
      const p = new PresenceGrace(5000, c.now);
      expect(p.opened('d')).toBe(true);
      p.closed('d');
      c.advance(300);
      expect(p.online('d')).toBe(true);
      expect(p.opened('d')).toBe(false);
      expect(p.online('d')).toBe(true);
    });

    await it('a loss longer than the grace goes offline, and coming back is a reconnect', async () => {
      const c = clock();
      const p = new PresenceGrace(5000, c.now);
      p.opened('d');
      p.closed('d');
      c.advance(5000);
      expect(p.online('d')).toBe(false);
      expect(p.opened('d')).toBe(true);
    });

    await it('a second open while open is not a reconnect', async () => {
      const c = clock();
      const p = new PresenceGrace(5000, c.now);
      p.opened('d');
      expect(p.opened('d')).toBe(false);
    });
  });
};
