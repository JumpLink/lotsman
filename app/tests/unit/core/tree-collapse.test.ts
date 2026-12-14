import { describe, expect, it } from '@gjsify/unit';

import { newSession, type SessionRecord } from '@lotsman/session';

import { nestTree } from '../../../src/core/session-groups.ts';
import { ancestorsOf, CollapseState, descendantsOf, visibleRows } from '../../../src/core/tree-collapse.ts';

const at = (id: string, parent?: string): SessionRecord => ({
  ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at: '2026-09-30T10:00:00.000Z' }),
  ...(parent ? { parent } : {}),
});

export default async () => {
  await describe('tree collapse', async () => {
    const tree = nestTree([at('a'), at('b', 'a'), at('c', 'b'), at('d')]);

    await it('starts collapsed: only roots show', async () => {
      expect(visibleRows(tree, new CollapseState())).toStrictEqual([true, false, false, true]);
    });

    await it('expanding a parent shows its children, not its grandchildren', async () => {
      const state = new CollapseState();
      state.set('a', true);
      expect(visibleRows(tree, state)).toStrictEqual([true, true, false, true]);
      state.set('b', true);
      expect(visibleRows(tree, state)).toStrictEqual([true, true, true, true]);
    });

    await it('a collapsed ancestor hides a row whose own parent is expanded', async () => {
      const state = new CollapseState();
      state.set('b', true);
      expect(visibleRows(tree, state)).toStrictEqual([true, false, false, true]);
    });

    await it('toggles and reports changes', async () => {
      const state = new CollapseState();
      expect(state.toggle('a')).toBe(true);
      expect(state.set('a', true)).toBe(false);
      expect(state.toggle('a')).toBe(false);
    });

    await it('names ancestors and descendants', async () => {
      expect(ancestorsOf(tree, 'c')).toStrictEqual(['b', 'a']);
      expect(ancestorsOf(tree, 'd')).toStrictEqual([]);
      expect(descendantsOf(tree).get('a')).toStrictEqual(['b', 'c']);
    });
  });
};
