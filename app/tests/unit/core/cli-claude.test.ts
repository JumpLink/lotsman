/**
 * The Claude branch of `lotsman provider` and `lotsman login`: both answer before any process starts, so
 * the handlers run here with an explicit `--agent claude` and stderr captured.
 */

import { describe, expect, it } from '@gjsify/unit';

import { lotsmanPathsUnder } from '@lotsman/core';
import { loginCommand } from '../../../src/frontends/cli/login.ts';
import { providerCommand } from '../../../src/frontends/cli/provider.ts';

type Handler = (argv: Record<string, unknown>) => Promise<void> | void;

/** Run a handler, return what it wrote to stderr and the exit code it set; both are restored after. */
async function capture(handler: Handler, argv: Record<string, unknown>) {
  const write = process.stderr.write.bind(process.stderr);
  const code = process.exitCode;
  let text = '';
  process.stderr.write = ((chunk: unknown) => {
    text += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.exitCode = 0;
  try {
    await handler(argv);
    return { text, exit: process.exitCode as number | undefined };
  } finally {
    process.stderr.write = write;
    process.exitCode = code;
  }
}

const paths = lotsmanPathsUnder('/synthetic/lotsman');

export default async () => {
  await describe('lotsman provider with the claude launcher', async () => {
    await it('says custom providers are opencode-only and exits 1', async () => {
      const handler = providerCommand(paths).handler as Handler;
      const { text, exit } = await capture(handler, { action: 'list', agent: 'claude' });
      expect(text.includes('only with opencode')).toBe(true);
      expect(text.includes('Claude Code')).toBe(true);
      expect(exit).toBe(1);
    });
  });

  await describe('lotsman login with the claude launcher', async () => {
    await it('prints the sign-in hint, exits 1 and starts nothing', async () => {
      const handler = loginCommand(paths).handler as Handler;
      const { text, exit } = await capture(handler, { agent: 'claude' });
      expect(text.includes('`claude`')).toBe(true);
      expect(text.includes('ANTHROPIC_API_KEY')).toBe(true);
      expect(exit).toBe(1);
    });
  });
};
