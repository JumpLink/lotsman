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
  configRowInput,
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
  toggles: [{ name: 'lotsman', on: true, tooltip: 'tip', label: 'MCP: lotsman' }],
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
};
