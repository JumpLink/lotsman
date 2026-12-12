/** A picture still being read belongs to the message it was pasted into (ADR 0028). */

import { describe, expect, it } from '@gjsify/unit';
import { PasteGate } from '@lotsman/core';

export default async function run(): Promise<void> {
  await describe('paste gate', async () => {
    await it('sends at once while nothing is being read', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      expect(gate.send(() => log.push('send'))).toBe(false);
      expect(log).toStrictEqual(['send']);
      expect(gate.holding).toBe(false);
    });

    await it('holds a send until the picture is attached, then sends with it', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const ticket = gate.begin();
      expect(gate.reading).toBe(true);
      expect(gate.send(() => log.push('send'))).toBe(true);
      expect(log).toStrictEqual([]);
      expect(gate.end(ticket, () => log.push('attach'))).toBe(true);
      expect(log).toStrictEqual(['attach', 'send']);
      expect(gate.reading).toBe(false);
      expect(gate.holding).toBe(false);
    });

    await it('waits for every read, and a second Send is the same send', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const first = gate.begin();
      const second = gate.begin();
      expect(gate.pending).toBe(2);
      gate.send(() => log.push('send'));
      gate.send(() => log.push('again'));
      gate.end(first, () => log.push('a'));
      expect(log).toStrictEqual(['a']);
      gate.end(second, () => log.push('b'));
      expect(log).toStrictEqual(['a', 'b', 'send']);
    });

    await it('releases the send when the read fails', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const ticket = gate.begin();
      gate.send(() => log.push('send'));
      expect(gate.end(ticket)).toBe(true);
      expect(log).toStrictEqual(['send']);
    });

    await it('sends without the picture when the wait expires, and never attaches it later', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const ticket = gate.begin();
      gate.send(() => log.push('send'));
      expect(gate.expire()).toBe(true);
      expect(log).toStrictEqual(['send']);
      // The read ends while the next message is being written: it is not that message's picture.
      expect(gate.end(ticket, () => log.push('attach'))).toBe(false);
      expect(log).toStrictEqual(['send']);
      expect(gate.reading).toBe(false);
    });

    await it('drops a read whose draft was cleared, and the send held with it', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const ticket = gate.begin();
      gate.send(() => log.push('send'));
      gate.abandon();
      expect(gate.holding).toBe(false);
      expect(gate.end(ticket, () => log.push('attach'))).toBe(false);
      expect(log).toStrictEqual([]);
      // The next message's own paste is not confused with the old one.
      const next = gate.begin();
      expect(gate.end(next, () => log.push('next'))).toBe(true);
      expect(log).toStrictEqual(['next']);
    });

    await it('has nothing to expire when no send is held', async () => {
      const gate = new PasteGate();
      const ticket = gate.begin();
      expect(gate.expire()).toBe(false);
      expect(gate.end(ticket)).toBe(false);
    });

    await it('survives an attach that sends, which clears the draft', async () => {
      const gate = new PasteGate();
      const log: string[] = [];
      const ticket = gate.begin();
      gate.send(() => {
        log.push('send');
        gate.abandon();
      });
      expect(gate.end(ticket, () => log.push('attach'))).toBe(true);
      expect(log).toStrictEqual(['attach', 'send']);
      expect(gate.holding).toBe(false);
    });
  });
}
