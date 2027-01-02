import { describe, expect, it } from '@gjsify/unit';

import {
  configRowInput,
  onQuickModel,
  TALK_CONTEXT_MAX,
  talkModelLine,
  talkModelOffer,
  talkModelQuestion,
  talksWith,
  type ConfigRowView,
} from '@lotsman/core';

type Offered = readonly (readonly [value: string, name: string, description?: string])[];

const LEVELS: Offered = [
  ['default', 'Default'],
  ['low', 'Low'],
  ['high', 'High'],
];

function row(models: Offered, model: string, effort = 'high', levels: Offered = LEVELS): ConfigRowView {
  const select = (id: string, category: string, currentValue: string, values: Offered) => ({
    type: 'select' as const,
    id,
    name: id,
    category,
    currentValue,
    options: values.map(([value, name, description]) => ({
      value,
      name,
      ...(description ? { description } : {}),
    })),
  });
  return configRowInput({
    options: [
      select('model', 'model', model, models),
      ...(levels.length > 0 ? [select('effort', 'thought_level', effort, levels)] : []),
    ],
  });
}

const CLAUDE: Offered = [
  ['default', 'Default (recommended)', 'Opus 5.5'],
  ['opus', 'Opus 5.5', 'Most capable for complex work'],
  ['sonnet', 'Sonnet 5', 'Best for everyday tasks'],
  ['haiku', 'Haiku 5.5', 'Fastest for quick answers'],
  ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
];
const MANY: Offered = [
  ['openrouter/openai/gpt-6-sol', 'OpenRouter / GPT-6 Sol'],
  ['openrouter/openai/gpt-5-mini', 'OpenRouter / GPT-5 Mini'],
  ['openrouter/openai/gpt-6-mini', 'OpenRouter / GPT-6 Mini'],
  ['openrouter/openai/gpt-6-mini-fast', 'OpenRouter / GPT-6 Mini Fast'],
  ['openrouter/openai/gpt-6-nano', 'OpenRouter / GPT-6 Nano'],
  ['openrouter/anthropic/claude-haiku-5-5', 'OpenRouter / Claude Haiku 5.5'],
  ['openrouter/acme/big-1', 'OpenRouter / Big 1'],
  ['openrouter/acme/flash-2:free', 'OpenRouter / Flash 2 (free)'],
  ['acme/flash-9', 'Acme / Flash 9'],
];
const proposed = (models: Offered, now: string): string | null =>
  talkModelOffer(row(models, now), 0)?.fast.model.value ?? null;

export default async () => {
  await describe('The offer of a faster model for talking (ADR 0069)', async () => {
    await it('proposes the newest quick model of the agent, with low effort', async () => {
      const offer = talkModelOffer(row(CLAUDE, 'opus'), 0);
      expect(offer?.fast.model).toStrictEqual({ controlId: 'model', value: 'haiku', name: 'Haiku 5.5' });
      expect(offer?.fast.effort?.value).toBe('low');
      expect(offer?.now.model.value).toBe('opus');
      expect(offer?.now.effort?.value).toBe('high');
    });

    await it('calls a default by what it stands for', async () => {
      const offer = talkModelOffer(row(CLAUDE, 'default', 'default'), 0)!;
      const { heading, body, accept, refuse } = talkModelQuestion(offer);
      expect(offer.now.model.value).toBe('default');
      expect([heading, accept, refuse].join(' | ')).toBe(
        'Talk with a Faster Model? | Use Haiku 5.5 | Keep Opus 5.5',
      );
      expect(body.startsWith('Opus 5.5 thinks before it answers')).toBe(true);
      expect(talkModelLine(offer)).toBe('For talking, this chat now uses Haiku 5.5 · Low. Before: Opus 5.5.');
    });

    await it('stays with the provider and the maker the chat is with', async () => {
      expect(proposed(MANY, 'openrouter/openai/gpt-6-sol')).toBe('openrouter/openai/gpt-6-mini');
      expect(talkModelOffer(row(MANY, 'openrouter/openai/gpt-6-sol'), 0)?.fast.model.name).toBe('GPT-6 Mini');
      // Its maker has only a free one there, and the same word at another provider is somebody else.
      expect(proposed(MANY, 'openrouter/acme/big-1')).toBe(null);
    });

    await it('asks nobody who is on a quick model, a free one or an unknown one', async () => {
      for (const now of ['haiku', 'claude-haiku-4-5-20251001']) expect(proposed(CLAUDE, now)).toBe(null);
      for (const now of ['openrouter/openai/gpt-6-nano', 'openrouter/acme/flash-2:free'])
        expect(proposed(MANY, now)).toBe(null);
      expect(proposed(CLAUDE.slice(0, 3), 'opus')).toBe(null);
      expect(talkModelOffer(configRowInput({ options: null }), 0)).toBe(null);
      const resting = row(CLAUDE, 'opus');
      const unknown = { ...resting, controls: resting.controls.map((one) => ({ ...one, selected: -1 })) };
      expect(talkModelOffer(unknown, 0)).toBe(null);
      expect(onQuickModel(unknown)).toBe(false);
    });

    await it('asks nobody with a long history, nor where its length is not known', async () => {
      const asked = (used: number | null, models: Offered = CLAUDE) =>
        talkModelOffer(row(models, 'opus'), used) !== null;
      expect([asked(0), asked(TALK_CONTEXT_MAX), asked(TALK_CONTEXT_MAX + 1)]).toStrictEqual([
        true,
        true,
        false,
      ]);
      expect(asked(400_000)).toBe(false);
      expect(asked(null)).toBe(false);
      // A model that says how little it takes.
      const little: Offered = [
        ['opus', 'Opus 5.5', 'Most capable, 1M context'],
        ['haiku', 'Haiku 5.5', 'Fastest, 32K context'],
      ];
      expect([asked(20_000, little), asked(40_000, little)]).toStrictEqual([true, false]);
    });

    await it('leaves the effort alone where there is none to choose', async () => {
      const offer = talkModelOffer(row(CLAUDE, 'opus', '', []), 0);
      expect(offer?.fast.effort).toBe(null);
      expect(offer?.now.effort).toBe(null);
    });

    await it('knows whether the chat still has it', async () => {
      const { fast } = talkModelOffer(row(CLAUDE, 'opus'), 0)!;
      expect(talksWith(row(CLAUDE, 'haiku', 'low'), fast)).toBe(true);
      expect(talksWith(row(CLAUDE, 'sonnet'), fast)).toBe(false);
      expect(onQuickModel(row(CLAUDE, 'haiku'))).toBe(true);
      expect(onQuickModel(row(CLAUDE, 'default'))).toBe(false);
    });
  });
};
