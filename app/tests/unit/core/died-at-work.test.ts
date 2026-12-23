/** An agent that dies at work before the window does, as on a reboot (ADR 0045). */

import { describe, expect, it } from '@gjsify/unit';

import { DiedAtWork } from '../../../src/core/died-at-work.ts';
import { AGENT_GONE_GRACE_MS } from '../../../src/core/interrupted.ts';

export default async () => {
  await describe('died at work', async () => {
    await it('holds a chat whose agent died in a turn, for the grace only', async () => {
      const died = new DiedAtWork<object>();
      const chat = {};
      expect(died.observe(chat, { working: true, gone: false }, 0)).toBe(false);
      expect(died.observe(chat, { working: false, gone: true }, 1000)).toBe(true);
      expect(died.observe(chat, { working: false, gone: true }, 2000)).toBe(false);
      expect(died.has(chat, 1000 + AGENT_GONE_GRACE_MS - 1)).toBe(true);
      expect(died.has(chat, 1000 + AGENT_GONE_GRACE_MS)).toBe(false);
    });

    await it('not one that had finished before, nor one that works again', async () => {
      const died = new DiedAtWork<object>();
      const done = {};
      died.observe(done, { working: true, gone: false }, 0);
      died.observe(done, { working: false, gone: false }, 1);
      expect(died.observe(done, { working: false, gone: true }, 2)).toBe(false);
      expect(died.has(done, 3)).toBe(false);
      const again = {};
      died.observe(again, { working: true, gone: false }, 0);
      died.observe(again, { working: false, gone: true }, 1);
      died.observe(again, { working: true, gone: false }, 2);
      expect(died.has(again, 3)).toBe(false);
    });
  });
};
