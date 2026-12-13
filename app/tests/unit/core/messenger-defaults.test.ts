/**
 * The messenger assumes no server: no default command or tools, and an empty one is a configuration
 * problem, not a crash. Synthetic values only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { MESSENGER_DEFAULTS, messengerProblem } from '@lotsman/core';

import { messengerSettings, parseSettings } from '../../../src/core/settings.ts';

export default async () => {
  await describe('messenger without a default server', async () => {
    await it('has no command, args or tool names', async () => {
      expect(MESSENGER_DEFAULTS.command).toBe('');
      expect(MESSENGER_DEFAULTS.args).toStrictEqual([]);
      expect(MESSENGER_DEFAULTS.sendTool).toBe('');
      expect(MESSENGER_DEFAULTS.waitTool).toBe('');
    });

    await it('an active channel without a command is a problem naming the command', async () => {
      const parsed = parseSettings('{"version":1,"agent":null,"channel":{"active":["messenger"]}}');
      if (!('settings' in parsed)) throw new Error(parsed.problem);
      const problem = messengerProblem(messengerSettings(parsed.settings));
      expect(problem).not.toBeNull();
      expect(String(problem).includes('command')).toBe(true);
    });

    await it('a configured server is not a problem', async () => {
      const problem = messengerProblem({
        command: 'synthetic-mcp',
        args: [],
        account: 'a',
        peer: 'p',
        sendTool: 'send',
        waitTool: 'wait',
      });
      expect(problem).toBeNull();
    });
  });
};
