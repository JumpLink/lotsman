/**
 * The composer's menu, decided: which option is the button, which is a row under it, what is "more".
 * The widget draws this and decides nothing, so the cases where the split could lie are here.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  NO_COMPOSER_MENU,
  NO_MCP_TOGGLES,
  agentModeBadge,
  composerMenu,
  composerSettings,
  configRowInput,
  distinctDetail,
  modeButton,
  type McpTogglesView,
} from '@lotsman/core';
import type { SessionConfigOption } from '@lotsman/acp/types';

const select = (id: string, category: string | undefined, current: string, values: string[]) =>
  ({
    id,
    name: id,
    ...(category === undefined ? {} : { category }),
    type: 'select',
    currentValue: current,
    options: values.map((value) => ({ value, name: value.toUpperCase() })),
  }) as SessionConfigOption;

const flag = (id: string) =>
  ({ id, name: id, type: 'boolean', currentValue: false }) as unknown as SessionConfigOption;

const lotsman: McpTogglesView = {
  visible: true,
  selectable: true,
  toggles: [{ name: 'lotsman', on: true, tooltip: 'tip', label: 'MCP: lotsman', detail: '' }],
};

export default async () => {
  await describe('composerMenu — what the row under the entry says', async () => {
    await it('is nothing at all for an agent with no options and no tool server', async () => {
      expect(composerMenu(configRowInput({ options: [] }), NO_MCP_TOGGLES)).toStrictEqual(NO_COMPOSER_MENU);
    });

    await it('names the agent mode on the mode button only when it is not the default', async () => {
      const menu = (current: string) =>
        composerMenu(
          configRowInput({
            options: [select('m', 'model', 'a', ['a']), select('mode', 'mode', current, ['default', 'plan'])],
          }),
          lotsman,
        );
      expect(agentModeBadge(menu('default').agentMode)).toBe(null);
      expect(agentModeBadge(menu('plan').agentMode)).toBe('PLAN');
      expect(agentModeBadge(null)).toBe(null);
    });

    await it('puts the model on the button, its effort beside it, and the rest under more', async () => {
      const menu = composerMenu(
        configRowInput({
          options: [
            select('m', 'model', 'a', ['a', 'b']),
            select('e', 'thought_level', 'high', ['low', 'high']),
            select('mode', 'mode', 'x', ['x', 'y']),
            flag('fast'),
          ],
        }),
        lotsman,
      );
      expect(menu.label).toBe('A');
      expect(menu.detail).toBe('HIGH');
      expect(menu.effort?.id).toBe('e');
      // The agent's own mode is not one more option: it lives in the mode sheet, under lotsman's.
      expect(menu.more.selects).toStrictEqual([]);
      expect(menu.agentMode?.id).toBe('mode');
      expect(menu.more.switches.map((entry) => entry.id)).toStrictEqual(['fast']);
      expect(menu.more.tools[0]?.title).toBe('Lotsman tools');
      expect(menu.hasMore).toBe(true);
    });

    await it('gives an agent without categories one generic button and guesses no model', async () => {
      const menu = composerMenu(
        configRowInput({ options: [select('a', undefined, 'x', ['x']), select('b', undefined, 'y', ['y'])] }),
        NO_MCP_TOGGLES,
      );
      expect(menu.model).toBeNull();
      expect(menu.effort).toBeNull();
      expect(menu.label).toBe('Options');
      expect(menu.more.selects.length).toBe(2);
    });

    await it('keeps an effort with no model among the other options', async () => {
      const menu = composerMenu(
        configRowInput({ options: [select('e', 'thought_level', 'low', ['low'])] }),
        NO_MCP_TOGGLES,
      );
      expect(menu.effort).toBeNull();
      expect(menu.more.selects.map((control) => control.id)).toStrictEqual(['e']);
    });

    await it('shows a tool server alone, and says "more" has nothing when there is none', async () => {
      const alone = composerMenu(configRowInput({ options: [] }), lotsman);
      expect(alone.visible).toBe(true);
      expect(alone.hasMore).toBe(true);
      const plain = composerMenu(
        configRowInput({ options: [select('m', 'model', 'a', ['a'])] }),
        NO_MCP_TOGGLES,
      );
      expect(plain.hasMore).toBe(false);
      expect(plain.detail).toBeNull();
    });
  });

  await describe('the row never says the same word twice', async () => {
    // Claude's real shape: a model named "Default (recommended)", an effort named "Default", and an
    // own mode `auto` named "Auto" — which is also lotsman's permission mode.
    const claude = (effort: string, mode: string) =>
      composerMenu(
        configRowInput({
          options: [
            select('model', 'model', 'default', ['default', 'opus']),
            select('effort', 'thought_level', effort, ['default', 'high']),
            {
              id: 'mode',
              name: 'Mode',
              category: 'mode',
              type: 'select',
              currentValue: mode,
              options: [
                { value: 'default', name: 'Manual' },
                { value: 'auto', name: 'Auto' },
                { value: 'plan', name: 'Plan' },
              ],
            } as SessionConfigOption,
          ],
        }),
        NO_MCP_TOGGLES,
      );

    await it('drops the effort while it is the agent default', async () => {
      expect(claude('default', 'default').detail).toBeNull();
      expect(claude('high', 'default').detail).toBe('HIGH');
    });

    await it("drops the agent mode when it is lotsman's word too", async () => {
      expect(modeButton('auto', claude('default', 'auto').agentMode).detail).toBeNull();
      expect(modeButton('manual', claude('default', 'auto').agentMode).detail).toBe('Auto');
      expect(modeButton('auto', claude('default', 'plan').agentMode).detail).toBe('Plan');
      expect(modeButton('manual', null)).toStrictEqual({
        label: 'Manual',
        detail: null,
        tooltip: 'Permissions: Manual',
      });
    });

    await it('compares without case or edge spaces, and treats empty as nothing', async () => {
      expect(distinctDetail('Auto', ' auto ')).toBeNull();
      expect(distinctDetail('Auto', '')).toBeNull();
      expect(distinctDetail('Auto', null)).toBeNull();
      expect(distinctDetail('Opus', 'High')).toBe('High');
    });
  });

  await describe("composerSettings — the narrow window's one button", async () => {
    await it('lists model, effort, permissions and more, each with its current value', async () => {
      const menu = composerMenu(
        configRowInput({
          options: [
            select('m', 'model', 'a', ['a', 'b']),
            select('e', 'thought_level', 'high', ['low', 'high']),
            select('mode', 'mode', 'plan', ['default', 'plan']),
          ],
        }),
        lotsman,
      );
      const settings = composerSettings(menu, 'auto');
      expect(settings.visible).toBe(true);
      expect(settings.label).toBe('Session settings');
      expect(settings.rows).toStrictEqual([
        { page: 'model', title: 'Model', value: 'A' },
        { page: 'effort', title: 'Effort', value: 'HIGH' },
        { page: 'mode', title: 'Permissions', value: 'Auto · PLAN' },
        { page: 'more', title: 'More options', value: null },
      ]);
    });

    await it('shows the effort even at its default, where the row has room to name it', async () => {
      const menu = composerMenu(
        configRowInput({
          options: [select('m', 'model', 'a', ['a']), select('e', 'thought_level', 'default', ['default'])],
        }),
        NO_MCP_TOGGLES,
      );
      expect(composerSettings(menu, null).rows).toStrictEqual([
        { page: 'model', title: 'Model', value: 'A' },
        { page: 'effort', title: 'Effort', value: 'DEFAULT' },
      ]);
    });

    await it('says a value is not known yet instead of naming one', async () => {
      const menu = composerMenu(
        configRowInput({
          options: [select('Model', 'model', 'a', ['a', 'b']), select('e', 'thought_level', 'low', ['low'])],
          unknown: new Set(['Model', 'e']),
        }),
        NO_MCP_TOGGLES,
      );
      // The button names the setting: "Not known yet" alone would not say what.
      expect([menu.label, menu.detail]).toStrictEqual(['Model', null]);
      expect(menu.tooltip).toBe('Model: Not known yet');
      expect(menu.model?.values.map((value) => value.value)).toStrictEqual(['a', 'b']);
      expect(composerSettings(menu, null).rows).toStrictEqual([
        { page: 'model', title: 'Model', value: 'Not known yet' },
        { page: 'effort', title: 'Effort', value: 'Not known yet' },
      ]);
    });

    await it('names the model a "default" entry stands for, when its description is one on the list', async () => {
      const named = (description: string, current = 'default') =>
        composerMenu(
          configRowInput({
            options: [
              {
                id: 'm',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: current,
                options: [
                  { value: 'default', name: 'Default (recommended)', description },
                  { value: 'large', name: 'Large 2', description: 'Small 1' },
                  { value: 'small', name: 'Small 1' },
                ],
              } as SessionConfigOption,
            ],
          }),
          NO_MCP_TOGGLES,
        );
      expect(named('Large 2').label).toBe('Large 2');
      expect(composerSettings(named('Large 2'), null).rows[0]?.value).toBe('Large 2');
      // The list still shows both entries as the agent named them.
      expect(named('Large 2').model?.values[0]?.name).toBe('Default (recommended)');
      // A sentence is no model's name, and only the default entry stands for another.
      expect(named('Good for most work').label).toBe('Default (recommended)');
      expect(named('Large 2', 'large').label).toBe('Large 2');
    });

    await it('names "more" plainly for an agent without a model', async () => {
      const menu = composerMenu(
        configRowInput({ options: [select('a', undefined, 'x', ['x'])] }),
        NO_MCP_TOGGLES,
      );
      expect(composerSettings(menu, 'manual').rows).toStrictEqual([
        { page: 'mode', title: 'Permissions', value: 'Manual' },
        { page: 'more', title: 'Options', value: null },
      ]);
    });

    await it('is hidden when there is nothing to set', async () => {
      const settings = composerSettings(NO_COMPOSER_MENU, null);
      expect(settings.visible).toBe(false);
      expect(settings.rows).toStrictEqual([]);
      expect(composerSettings(NO_COMPOSER_MENU, 'manual').visible).toBe(true);
    });
  });
};
