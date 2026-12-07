/**
 * The agent's slash commands, decided: what the list keeps, when the strip above the entry shows,
 * what order a query ranks, and what a tap does. The widget draws this and decides nothing.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  CommandMemory,
  SUGGESTION_LIMIT,
  commandSuggestions,
  matchCommands,
  pickCommand,
  slashCommandsOf,
  slashQuery,
  type SlashCommand,
} from '@lotsman/core';

const cmd = (name: string, description = '', hint: string | null = null): SlashCommand => ({
  name,
  description,
  hint,
});

export default async () => {
  await describe('slashCommandsOf — the announced list', async () => {
    await it('keeps name, description and the input hint', async () => {
      expect(
        slashCommandsOf([
          { name: 'compact', description: 'Compact the session', input: { hint: 'instructions' } },
          { name: 'init', description: 'guided setup', input: null },
        ]),
      ).toStrictEqual([cmd('compact', 'Compact the session', 'instructions'), cmd('init', 'guided setup')]);
    });

    await it('drops a name with whitespace, an empty name and a second entry of one name', async () => {
      const list = slashCommandsOf([
        { name: 'my command' },
        { name: '' },
        { name: 'review', description: 'first' },
        { name: 'review', description: 'second' },
        'not an entry',
      ]);
      expect(list).toStrictEqual([cmd('review', 'first')]);
    });

    await it('treats a blank hint as none and strips a leading slash from a name', async () => {
      expect(slashCommandsOf([{ name: '/goal', input: { hint: '  ' } }])).toStrictEqual([cmd('goal')]);
    });

    await it('is empty for anything that is not a list', async () => {
      expect(slashCommandsOf(undefined)).toStrictEqual([]);
      expect(slashCommandsOf({ name: 'compact' })).toStrictEqual([]);
    });
  });

  await describe('slashQuery — is a command being typed', async () => {
    await it('reads the name after a slash in the first column', async () => {
      expect(slashQuery('/')).toBe('');
      expect(slashQuery('/Comp')).toBe('comp');
    });

    await it('stops at the first space: the rest is the argument', async () => {
      expect(slashQuery('/compact keep the plan')).toBe(null);
      expect(slashQuery('/compact ')).toBe(null);
    });

    await it('is not a command anywhere but the start, nor a path', async () => {
      expect(slashQuery('see /compact')).toBe(null);
      expect(slashQuery(' /compact')).toBe(null);
      expect(slashQuery('/home/user')).toBe(null);
    });
  });

  await describe('matchCommands — what a query finds, best first', async () => {
    const list = [
      cmd('review', 'review changes'),
      cmd('anthropic-skills:docs', 'documents'),
      cmd('code-review', 'review a branch'),
      cmd('compact', 'Compact the session'),
      cmd('docx', 'Word files'),
    ];

    await it('returns everything in the agent order for an empty query', async () => {
      expect(matchCommands(list, '').map((c) => c.name)).toStrictEqual(list.map((c) => c.name));
    });

    await it('ranks prefix, then prefix after a colon, then contains, then description', async () => {
      expect(matchCommands(list, 'doc').map((c) => c.name)).toStrictEqual(['docx', 'anthropic-skills:docs']);
      expect(matchCommands(list, 'rev').map((c) => c.name)).toStrictEqual(['review', 'code-review']);
      expect(matchCommands(list, 'session').map((c) => c.name)).toStrictEqual(['compact']);
    });

    await it('ignores case and a typed slash', async () => {
      expect(matchCommands(list, '/COMP').map((c) => c.name)).toStrictEqual(['compact']);
    });
  });

  await describe('commandSuggestions — the strip above the entry', async () => {
    const list = [cmd('compact'), cmd('context'), cmd('init')];

    await it('shows matches while a name is typed', async () => {
      expect(commandSuggestions(list, '/co').map((c) => c.name)).toStrictEqual(['compact', 'context']);
    });

    await it('shows nothing for ordinary text, an argument, or no commands', async () => {
      expect(commandSuggestions(list, 'compact')).toStrictEqual([]);
      expect(commandSuggestions(list, '/compact now')).toStrictEqual([]);
      expect(commandSuggestions([], '/')).toStrictEqual([]);
    });

    await it('hides once the text is exactly the one command left', async () => {
      expect(commandSuggestions(list, '/compact')).toStrictEqual([]);
    });

    await it('shows at most SUGGESTION_LIMIT rows', async () => {
      const many = Array.from({ length: SUGGESTION_LIMIT + 4 }, (_, i) => cmd(`c${i}`));
      expect(commandSuggestions(many, '/').length).toBe(SUGGESTION_LIMIT);
    });
  });

  await describe('pickCommand — what a tap does', async () => {
    await it('sends a command that takes nothing', async () => {
      expect(pickCommand(cmd('init'))).toStrictEqual({ text: '/init', sends: true });
    });

    await it('puts a command with an input hint into the entry, with a space for the argument', async () => {
      expect(pickCommand(cmd('compact', '', 'instructions'))).toStrictEqual({
        text: '/compact ',
        sends: false,
      });
    });
  });

  await describe('CommandMemory — the last list per agent', async () => {
    await it('recalls what an agent announced and nothing for another', async () => {
      const memory = new CommandMemory();
      memory.remember('claude', [cmd('compact')]);
      expect(memory.recall('claude')).toStrictEqual([cmd('compact')]);
      expect(memory.recall('opencode')).toStrictEqual([]);
    });
  });
};
