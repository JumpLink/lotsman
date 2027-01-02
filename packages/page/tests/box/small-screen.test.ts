/** A page on a phone: it fills the screen, and a field stays in sight over the on-screen keyboard. */

import { describe, expect, it } from '@gjsify/unit';

import { lines, open, screenEnv, SHRINK_VIEW } from '../support/run.ts';

const SIZE = `<!doctype html><p>Its size<script>
  setTimeout(() => parent.postMessage({ method: 'page/size', params: { width: innerWidth, height: innerHeight } }, '*'), 500);
</script>`;

interface Where {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly y: number;
}
interface Case {
  readonly name: string;
  readonly before: Where;
  readonly after: Where;
  readonly back: Where;
}

async function sizeOf(back?: string): Promise<{ width: number; height: number }> {
  const opened = open('', {
    page: {
      html: SIZE,
      title: 'A test page',
      madeBy: 'Made by a test',
      theme: 'light',
      ...(back && { back }),
    },
  });
  const said = await opened.said('page/size');
  opened.page.close();
  await opened.page.ended;
  if (!said) throw new Error(`the page did not say its size: ${JSON.stringify(opened.reports)}`);
  return said.params as { width: number; height: number };
}

async function shrink(which: number): Promise<Case> {
  const program = lines(['gjs', '-m', SHRINK_VIEW, String(which)], screenEnv());
  await program.until(() => program.said().length > 0);
  program.child.kill('SIGKILL');
  const one = program.said()[0] as unknown as Case | undefined;
  if (!one?.before || !one.after || !one.back)
    throw new Error(`case ${which}: ${JSON.stringify(one)} ${program.errors().slice(-800)}`);
  return one;
}

export default async () => {
  await describe('a page on a small screen', async () => {
    await it('fills the screen, and is a window beside others elsewhere', async () => {
      const [window, screen] = [await sizeOf(), await sizeOf('Back')];
      expect(screen.width).toBeGreaterThan(window.width);
      expect(screen.height).toBeGreaterThan(window.height);
    });

    await it('keeps the field the person writes in above the keyboard, and scrolls nothing else', async () => {
      const wrong: string[] = [];
      for (let i = 0; i < 7; i++) {
        const { name, before, after, back } = await shrink(i);
        // The window did get shorter: otherwise nothing was tested.
        const isShorter = after.height < before.height - 200 && back.height === before.height;
        const isInSight = after.top >= 0 && after.bottom <= after.height;
        const isLeftAlone = after.y === before.y;
        const stays = /scrolled away|nothing with|at the top/.test(name);
        if (!isShorter || (stays ? !isLeftAlone : !isInSight))
          wrong.push(`${name}: ${JSON.stringify({ before, after, back })}`);
      }
      expect(wrong).toStrictEqual([]);
    });
  });
};
