/**
 * `core/context-limit.ts` and the view's limit math (ADR 0020): where the agent compacts, how the
 * launcher carries it, and how much context is free until then. Synthetic values only.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  CLAUDE_AUTO_COMPACT_ENV,
  CLAUDE_COMMAND,
  contextLimitChoices,
  contextLimitOf,
  contextLimitProblem,
  effectiveContextSize,
  foldUsage,
  NO_USAGE,
  OPENCODE_COMMAND,
  parseContextLimit,
  parseTokenCount,
  usageView,
  withContextLimit,
} from '@lotsman/core';

import {
  contextLimitSetting,
  parseSettings,
  withContextLimitSetting,
  DEFAULT_SETTINGS,
} from '../../../src/core/settings.ts';

const NOW = new Date(2026, 11, 7, 3, 0);

function context(used: number, size: number) {
  return { ...NO_USAGE, ...foldUsage(NO_USAGE, { sessionUpdate: 'usage_update', used, size }) };
}

export default async function contextLimit(): Promise<void> {
  await describe('context-limit — validation', async () => {
    await it('refuses less than 100k, a fraction, and more than the reported window', async () => {
      expect(contextLimitProblem(100_000)).toBe(null);
      expect(contextLimitProblem(99_999)).not.toBe(null);
      expect(contextLimitProblem(150_000.5)).not.toBe(null);
      expect(contextLimitProblem(300_000, 200_000)).not.toBe(null);
      expect(contextLimitProblem(200_000, 200_000)).toBe(null);
      expect(contextLimitProblem(300_000, null)).toBe(null);
    });

    await it('reads a typed count with k and M', async () => {
      expect(parseTokenCount('300k')).toBe(300_000);
      expect(parseTokenCount(' 1.5M ')).toBe(1_500_000);
      expect(parseTokenCount('2,5k')).toBe(2_500);
      expect(parseTokenCount('150000')).toBe(150_000);
      expect(parseTokenCount('lots')).toBe(undefined);
    });

    await it('parses a settings value: a limit, none, or malformed', async () => {
      expect(parseContextLimit(200_000)).toBe(200_000);
      expect(parseContextLimit(undefined)).toBe(null);
      expect(parseContextLimit('200000')).toBe(undefined);
      expect(parseContextLimit(50_000)).toBe(undefined);
    });
  });

  await describe('context-limit — the launcher', async () => {
    await it('puts the limit into Claude Code’s environment and reads it back', async () => {
      const limited = withContextLimit(CLAUDE_COMMAND, 300_000);
      expect(limited.env?.[CLAUDE_AUTO_COMPACT_ENV]).toBe('300000');
      expect(contextLimitOf(limited)).toBe(300_000);
      expect(CLAUDE_COMMAND.env).toBe(undefined);
    });

    await it('takes the variable out again for the agent default', async () => {
      const limited = withContextLimit(CLAUDE_COMMAND, 300_000);
      const back = withContextLimit(limited, null);
      expect(back.env?.[CLAUDE_AUTO_COMPACT_ENV]).toBe(undefined);
      expect(contextLimitOf(back)).toBe(null);
      // Nothing to take out: the same command, so `sameCommand` sees no change.
      expect(withContextLimit(CLAUDE_COMMAND, null)).toBe(CLAUDE_COMMAND);
    });

    await it('leaves an agent without the knob alone', async () => {
      expect(withContextLimit(OPENCODE_COMMAND, 300_000)).toBe(OPENCODE_COMMAND);
      expect(contextLimitOf(OPENCODE_COMMAND, { [CLAUDE_AUTO_COMPACT_ENV]: '300000' })).toBe(null);
    });

    await it('counts an inherited variable, and the launcher’s own wins over it', async () => {
      const inherited = { [CLAUDE_AUTO_COMPACT_ENV]: '150000' };
      expect(contextLimitOf(CLAUDE_COMMAND, inherited)).toBe(150_000);
      expect(contextLimitOf(withContextLimit(CLAUDE_COMMAND, 300_000), inherited)).toBe(300_000);
      expect(contextLimitOf(CLAUDE_COMMAND, { [CLAUDE_AUTO_COMPACT_ENV]: '5000' })).toBe(null);
      expect(contextLimitOf(null, inherited)).toBe(null);
    });
  });

  await describe('context-limit — the indicator', async () => {
    await it('measures against the window when no limit is set', async () => {
      const view = usageView(context(50_000, 200_000), NOW);
      expect(view.context).toBe('75 % free');
      expect(view.compactAt).toBe(null);
      expect(view.contextSize).toBe(200_000);
      expect(view.rows.map((row) => row.kind)).toStrictEqual(['context']);
    });

    await it('measures free context until auto-compact under a smaller limit', async () => {
      const view = usageView(context(250_000, 1_000_000), NOW, 400_000);
      // 150k of 400k free = 37.5 %, rounded down.
      expect(view.context).toBe('37 % free until auto-compact');
      expect(view.contextFree).toBe(0.375);
      expect(view.compactAt).toBe(400_000);
      expect(view.rows[0]?.label).toBe('Until auto-compact');
      expect(view.rows[0]?.value).toBe('150k of 400k free');
      expect(view.rows[1]?.kind).toBe('window');
      expect(view.rows[1]?.value).toBe('1M tokens');
      expect(view.rows[1]?.detail).toBe('Auto-compact at 400k, set in Preferences');
    });

    await it('warns from the limit, not from the window', async () => {
      const view = usageView(context(350_000, 1_000_000), NOW, 400_000);
      expect(view.contextSeverity).toBe('warning');
      expect(view.contextFree).toBe(0.125);
    });

    await it('says nothing is free past the limit', async () => {
      const view = usageView(context(450_000, 1_000_000), NOW, 400_000);
      expect(view.contextFree).toBe(0);
      expect(view.context).toBe('0 % free until auto-compact');
    });

    await it('ignores a limit at or above the window', async () => {
      expect(effectiveContextSize(200_000, 400_000)).toBe(200_000);
      expect(effectiveContextSize(200_000, 200_000)).toBe(200_000);
      expect(effectiveContextSize(1_000_000, 400_000)).toBe(400_000);
      const view = usageView(context(50_000, 200_000), NOW, 400_000);
      expect(view.context).toBe('75 % free');
      expect(view.compactAt).toBe(null);
    });
  });

  await describe('context-limit — the settings', async () => {
    await it('offers the default, the presets and Other, the current one selected', async () => {
      const none = contextLimitChoices(null);
      expect(none.map((choice) => choice.tokens)).toStrictEqual([null, 200_000, 400_000, null]);
      expect(none.map((choice) => choice.selected)).toStrictEqual([true, false, false, false]);
      const preset = contextLimitChoices(400_000);
      expect(preset.map((choice) => choice.selected)).toStrictEqual([false, false, true, false]);
      const custom = contextLimitChoices(300_000);
      expect(custom[3]?.selected).toBe(true);
      expect(custom[3]?.tokens).toBe(300_000);
      expect(custom[3]?.subtitle).toBe('300k tokens');
    });

    await it('keeps a limit per agent and drops the key for the default', async () => {
      const set = withContextLimitSetting(DEFAULT_SETTINGS, 'claude', 300_000);
      expect(contextLimitSetting(set, 'claude')).toBe(300_000);
      expect(contextLimitSetting(set, 'opencode')).toBe(null);
      const cleared = withContextLimitSetting(set, 'claude', null);
      expect('contextLimits' in cleared).toBe(false);
    });

    await it('reads contextLimits from the file and refuses a malformed one', async () => {
      const read = parseSettings(
        JSON.stringify({ version: 1, agent: null, contextLimits: { claude: 300_000 } }),
      );
      expect('settings' in read && read.settings.contextLimits?.['claude']).toBe(300_000);
      const small = parseSettings(JSON.stringify({ version: 1, agent: null, contextLimits: { claude: 5 } }));
      expect('problem' in small).toBe(true);
      const shape = parseSettings(JSON.stringify({ version: 1, agent: null, contextLimits: [300_000] }));
      expect('problem' in shape).toBe(true);
    });
  });
}
