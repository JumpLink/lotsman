/**
 * The Claude branch of `lotsman provider` and `lotsman login`: both answer before any process starts, so
 * the handlers run here with an explicit `--agent claude` and stderr captured.
 */

import { describe, expect, it } from '@gjsify/unit';

import { LoginApiError, lotsmanPathsUnder } from '@lotsman/core';
import { loginCommand, providerListProblem } from '../../../src/frontends/cli/login.ts';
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

  await describe('the pi launcher at the same two commands', async () => {
    await it('lotsman provider says custom providers are opencode-only and exits 1', async () => {
      const handler = providerCommand(paths).handler as Handler;
      const { text, exit } = await capture(handler, { action: 'list', agent: 'pi' });
      expect(text.includes('only with opencode')).toBe(true);
      expect(text.includes('Pi (pi-acp)')).toBe(true);
      expect(exit).toBe(1);
    });

    await it('lotsman login prints the pi sign-in hint, exits 1 and starts nothing', async () => {
      const handler = loginCommand(paths).handler as Handler;
      const { text, exit } = await capture(handler, { agent: 'pi' });
      expect(text.includes('`pi`')).toBe(true);
      expect(text.includes('/login')).toBe(true);
      expect(exit).toBe(1);
    });
  });

  await describe('lotsman login provider-list problems', async () => {
    await it('names a 401 by status and points at an update', async () => {
      const text = providerListProblem(new LoginApiError(401, 'Authentication required'));
      expect(text.includes('401')).toBe(true);
      expect(text.includes('update')).toBe(true);
    });

    await it('keeps the no-login-API hint for a 404 and a plain line for the rest', async () => {
      expect(providerListProblem(new LoginApiError(404, 'x')).includes('lotsman auth')).toBe(true);
      expect(providerListProblem(new Error('boom')).includes('boom')).toBe(true);
    });
  });
};
