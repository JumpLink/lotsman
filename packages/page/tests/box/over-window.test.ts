/** A page over a window of its host (`@lotsman/page/window`): our question about a link, and what stays closed. */

import { describe, expect, it } from '@gjsify/unit';

import { lines, OVER_WINDOW, screenEnv, VIEWER } from '../support/run.ts';

const ADDRESS = `https://example.org/a?b=c&long=${'word'.repeat(20)}`;

interface Told {
  readonly seen: readonly ({
    wasAwake: boolean;
    words: string[];
    width: number;
    lines: number;
    hyphens: boolean;
    focus: boolean;
  } | null)[];
  readonly said: readonly string[];
  readonly opened: readonly string[];
  readonly isAsked: boolean;
  readonly isLeft: boolean;
  readonly end: unknown;
}

async function host(how: string): Promise<Told> {
  const program = lines(['gjs', '-m', OVER_WINDOW, VIEWER, how], {
    ...screenEnv(),
    WAYLAND_DISPLAY: process.env['WAYLAND_DISPLAY']!,
  });
  await program.until(() => program.said().length > 0, 35_000);
  program.child.kill('SIGKILL');
  const told = program.said()[0];
  if (!told || 'error' in told) throw new Error(`${JSON.stringify(told)} ${program.errors().slice(-800)}`);
  return told as unknown as Told;
}

export default async () => {
  await describe('a page over a window', async () => {
    await it('opens a link only after a yes, with the whole address in sight', async () => {
      const { seen, said, opened, end } = await host('yes');
      expect(seen[0]?.words.includes(ADDRESS)).toBe(true);
      expect((seen[0]?.lines ?? 0) > 1).toBe(true);
      expect(seen[0]?.hyphens).toBe(false);
      // A click meant for the page does not land on it.
      expect(seen[0]?.wasAwake).toBe(false);
      expect(seen[0]?.focus).toBe(true);
      const width = seen[0]?.width ?? 0;
      expect(width > 0 && width <= 360).toBe(true);
      expect(opened).toStrictEqual([ADDRESS]);
      expect(said).toStrictEqual(['Go on']);
      expect(end).toStrictEqual({ why: 'stopped' });
    });

    await it('opens nothing after a no, and rests after three', async () => {
      const { seen, opened } = await host('again');
      expect(seen.slice(0, 3).every((one) => one !== null)).toBe(true);
      expect(seen[3]).toBe(null);
      expect(opened).toStrictEqual([]);
    });

    await it('asks nothing while the chat is out of sight', async () => {
      const { seen, opened } = await host('unseen');
      expect(seen).toStrictEqual([null]);
      expect(opened).toStrictEqual([]);
    });

    await it('takes its question away when it is closed', async () => {
      const { isAsked, isLeft, opened } = await host('closed');
      expect(isAsked).toBe(true);
      expect(isLeft).toBe(false);
      expect(opened).toStrictEqual([]);
    });
  });
};
