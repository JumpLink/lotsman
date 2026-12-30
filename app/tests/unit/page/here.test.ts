/** What can be said without starting a page, and how often one may ask about a link (ADR 0066). */

import { describe, expect, it } from '@gjsify/unit';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { LINK_NOES, LINK_REST_MS, LinkTurns, missingHere } from '@lotsman/page';

export default async () => {
  await describe('what is missing for a page', async () => {
    await it('is named without starting anything', () => {
      const viewer = join(tmpdir(), 'no-such-viewer.mjs');
      expect(missingHere(viewer, {})).toBe('display');
      expect(missingHere(viewer, { XDG_RUNTIME_DIR: tmpdir(), WAYLAND_DISPLAY: 'nobody-here' })).toBe(
        'display',
      );
      // Any file stands for the display's socket: only whether it is there is looked at.
      const env = { XDG_RUNTIME_DIR: tmpdir(), WAYLAND_DISPLAY: process.execPath };
      expect(missingHere(viewer, { ...env, PATH: '/nonexistent' })).toBe('bubblewrap');
    });
  });

  await describe('a page that asks about links', async () => {
    await it('has one question at a time', () => {
      const turns = new LinkTurns();
      expect(turns.ask(0)).toBe(true);
      expect(turns.ask(1)).toBe(false);
      turns.answered(true, 2);
      expect(turns.ask(3)).toBe(true);
    });

    await it('rests after some noes in a row, and a yes begins anew', () => {
      const turns = new LinkTurns();
      const answer = (isYes: boolean, now: number): void => {
        expect(turns.ask(now)).toBe(true);
        turns.answered(isYes, now);
      };
      for (let i = 1; i < LINK_NOES; i++) answer(false, i);
      answer(true, 10);
      for (let i = 0; i < LINK_NOES; i++) answer(false, 20);
      expect(turns.ask(20 + LINK_REST_MS - 1)).toBe(false);
      answer(false, 20 + LINK_REST_MS);
      answer(false, 20 + LINK_REST_MS);
    });
  });
};
