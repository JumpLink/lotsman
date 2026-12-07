/**
 * The agent's slash commands, decided: what the list keeps, when the strip above the entry shows,
 * what order a query ranks, and what a tap does. The widget draws this and decides nothing.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  CommandMemory,
  NO_COMMANDS,
  SUGGESTION_LIMIT,
  commandSuggestions,
  completionFor,
  placeCommand,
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

  await describe('placeCommand — a pick and the draft in the entry', async () => {
    const init = cmd('init');
    const compact = cmd('compact', '', 'instructions');

    await it('replaces the /query from the strip and sends a command without a hint', async () => {
      expect(placeCommand(init, '/in', 'strip', true)).toStrictEqual({ text: '/init', sends: true });
    });

    await it('replaces an empty entry or a /query from the menu too', async () => {
      expect(placeCommand(init, '', 'menu', true)).toStrictEqual({ text: '/init', sends: true });
      expect(placeCommand(compact, '/x', 'menu', true)).toStrictEqual({ text: '/compact ', sends: false });
    });

    await it('keeps a draft from the menu: the command goes in front and nothing is sent', async () => {
      expect(placeCommand(init, 'half a thought', 'menu', true)).toStrictEqual({
        text: '/init half a thought',
        sends: false,
      });
    });

    await it('never sends when it cannot', async () => {
      expect(placeCommand(init, '', 'menu', false)).toStrictEqual({ text: '/init', sends: false });
      expect(placeCommand(init, '/i', 'strip', false)).toStrictEqual({ text: '/init', sends: false });
    });
  });

  await describe('completionFor — what Enter or Tab takes', async () => {
    const list = [cmd('compact'), cmd('compact-x'), cmd('context')];

    await it('takes the first suggestion for a partial name', async () => {
      expect(completionFor(list, '/con')?.name).toBe('context');
    });

    await it('takes nothing when the typed name is a command itself, or nothing is typed as one', async () => {
      expect(completionFor(list, '/compact')).toBe(null);
      expect(completionFor(list, 'hello')).toBe(null);
      expect(completionFor(list, '/zzz')).toBe(null);
    });
  });

  await describe('CommandMemory — the last list per agent and folder', async () => {
    await it('recalls what an agent announced in that folder only', async () => {
      const memory = new CommandMemory();
      memory.remember('claude', '/project-a', [cmd('compact'), cmd('a-skill')]);
      expect(memory.recall('claude', '/project-a')).toStrictEqual([cmd('compact'), cmd('a-skill')]);
      expect(memory.recall('claude', '/project-b')).toBe(NO_COMMANDS);
      expect(memory.recall('opencode', '/project-a')).toBe(NO_COMMANDS);
    });
  });
};
