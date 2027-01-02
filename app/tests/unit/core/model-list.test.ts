/**
 * The groups of a long model list (issue #597): where a model stands, what is folded, what a search reaches.
 * The rule every case comes back to: a model the agent offers is always there.
 */
import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  configRowInput,
  freeMark,
  MODEL_GROUP_FOLDED_ABOVE,
  modelControl,
  modelList,
  modelListTopTitle,
  modelSpoken,
  modelSubtitle,
  RECENT_MODELS_SHOWN,
  recentModels,
  searchModels,
  type ConfigRowControl,
  type ModelList,
} from '@lotsman/core';
import { newSession, withReported, withWanted } from '@lotsman/session';

type Entry = { value: string; name: string; description?: string };

/** The control as the row makes it of an agent's answer, so the sort of free models is in it. */
function control(options: readonly unknown[], current: string): ConfigRowControl {
  const option = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current,
    options,
  };
  return modelControl(configRowInput({ options: [option as unknown as SessionConfigOption] }))!;
}

const entry = (value: string, name = value): Entry => ({ value, name });
const many = (provider: string, count: number): Entry[] =>
  Array.from({ length: count }, (_, n) =>
    entry(`${provider}/vendor/m${n}`, `${provider.toUpperCase()} / M ${n}`),
  );
const names = (list: ModelList): string[] => list.top.map(({ name }) => name);
const every = (list: ModelList): number[] =>
  list.groups.flatMap(({ rows }) => rows.map(({ index }) => index)).sort((a, b) => a - b);

export default async function modelListTests(): Promise<void> {
  await describe('modelList — the groups', async () => {
    await it('groups by the part of the id before the first slash', async () => {
      const list = modelList(control([entry('one/a/x'), entry('two/b'), entry('one/c')], 'two/b'));
      expect(list.groups.map(({ title }) => title)).toStrictEqual(['one', 'two']);
      expect(list.groups[0]!.rows.map(({ name }) => name)).toStrictEqual(['one/a/x', 'one/c']);
    });

    await it('takes the group the agent sends before the id, and does not repeat it in the names', async () => {
      const grouped = [
        { group: 'g1', name: 'Provider One', options: [entry('x/a', 'A'), entry('y/b', 'B')] },
        { group: 'g2', name: 'Provider Two', options: [entry('x/c', 'C')] },
      ];
      const list = modelList(control(grouped, 'x/a'));
      expect(list.groups.map(({ title }) => title)).toStrictEqual(['Provider One', 'Provider Two']);
      expect(list.groups[0]!.rows.map(({ name }) => name)).toStrictEqual(['A', 'B']);
    });

    await it('calls a provider what all its names begin with, and only then', async () => {
      const list = modelList(
        control(
          [entry('p/a', 'Provider / A'), entry('p/b', 'Provider / B'), entry('q/a', 'Q / A'), entry('q/b')],
          'p/a',
        ),
      );
      expect(list.groups.map(({ title }) => title)).toStrictEqual(['Provider', 'q']);
      expect(list.groups[0]!.rows.map(({ name }) => name)).toStrictEqual(['A', 'B']);
      expect(list.groups[1]!.rows.map(({ name }) => name)).toStrictEqual(['Q / A', 'q/b']);
    });

    await it('puts models without a provider last, under a name of their own', async () => {
      const list = modelList(control([entry('plain'), entry('/odd'), entry('p/a')], 'plain'));
      expect(list.groups.map(({ title }) => title)).toStrictEqual(['p', 'Other models']);
      expect(modelList(control([entry('plain')], 'plain')).groups[0]!.title).toBe('All models');
    });

    await it('folds the large groups, and never the only one', async () => {
      const small = many('small', MODEL_GROUP_FOLDED_ABOVE);
      const large = many('large', MODEL_GROUP_FOLDED_ABOVE + 1);
      const both = modelList(control([...small, ...large], small[0]!.value));
      expect(both.groups.map(({ folded }) => folded)).toStrictEqual([false, true]);
      expect(modelList(control(many('only', 400), 'only/vendor/m0')).groups[0]!.folded).toBe(false);
    });

    await it('has every model in exactly one group, whatever stands on top', async () => {
      const options = [...many('a', 300), ...many('b', 149), entry('plain')];
      const list = modelList(control(options, 'a/vendor/m7'), ['b/vendor/m3', 'plain']);
      expect(every(list)).toStrictEqual(options.map((_, index) => index));
    });
  });

  await describe('modelList — the top', async () => {
    await it('has the model in use first, then the recent ones, each once', async () => {
      const list = modelList(control(many('p', 20), 'p/vendor/m5'), [
        'p/vendor/m2',
        'p/vendor/m5',
        'p/vendor/m9',
        'p/vendor/m2',
      ]);
      expect(names(list)).toStrictEqual(['M 5', 'M 2', 'M 9']);
      expect(list.top.map(({ current }) => current)).toStrictEqual([true, false, false]);
      expect(modelListTopTitle(list)).toBe('In use and recent');
    });

    await it('leaves out what the agent no longer offers, and stops at a few', async () => {
      const recent = ['gone/x', ...many('p', 20).map(({ value }) => value)];
      const list = modelList(control(many('p', 20), 'p/vendor/m0'), recent);
      expect(names(list)).toStrictEqual(['M 0', 'M 1', 'M 2', 'M 3', 'M 4']);
      expect(list.top.length).toBe(RECENT_MODELS_SHOWN + 1);
    });

    await it('claims no model in use when none is known', async () => {
      const list = modelList({ ...control(many('p', 20), 'p/vendor/m0'), selected: -1 }, ['p/vendor/m1']);
      expect(names(list)).toStrictEqual(['M 1']);
      expect(modelList({ ...control(many('p', 20), 'p/vendor/m0'), selected: -1 }).top).toStrictEqual([]);
    });

    await it('is empty of free models nobody used: they are marked where they stand, never put forward', async () => {
      const options = [...many('p', 8), entry('p/new-free', 'P / New'), entry('p/old-free', 'P / Old Free')];
      const list = modelList(control(options, 'p/vendor/m0'));
      expect(names(list)).toStrictEqual(['M 0']);
      expect(list.groups[0]!.rows.slice(0, 3).map(({ name }) => name)).toStrictEqual([
        'New',
        'Old Free',
        'M 0',
      ]);
      expect(list.groups[0]!.rows.slice(0, 3).map(freeMark)).toStrictEqual(['Free', null, null]);
      expect(list.groups[0]!.rows.map(({ free }) => free).filter(Boolean).length).toBe(2);
    });
  });

  await describe('modelList — a pick and a search', async () => {
    await it('keeps the index of the value in the control', async () => {
      const made = control([...many('a', 9), entry('b/x-free')], 'a/vendor/m0');
      for (const { rows } of modelList(made).groups)
        for (const row of rows) expect(made.values[row.index]!.name.endsWith(row.name)).toBe(true);
    });

    await it('finds a model in a folded group, by every word, in any order and case', async () => {
      const list = modelList(control([...many('a', 200), ...many('b', 200)], 'a/vendor/m0'));
      expect(list.groups.every(({ folded }) => folded)).toBe(true);
      expect(
        searchModels(list, ' M42  b ')!.map(({ provider, name }) => `${provider} ${name}`),
      ).toStrictEqual(['B M 42']);
      expect(searchModels(list, 'nothing like it')).toStrictEqual([]);
      expect(searchModels(list, '  ')).toBe(null);
    });

    await it('names the provider where no group does, and to a screen reader always', async () => {
      const made = control(
        [{ ...entry('p/a', 'P / A'), description: 'Quick' }, entry('p/b-free', 'P / B')],
        'p/a',
      );
      const [b, a] = modelList(made).groups[0]!.rows;
      expect(modelSubtitle(a!, true)).toBe('P · Quick');
      expect(modelSubtitle(a!, false)).toBe('Quick');
      expect(modelSubtitle(b!, false)).toBe(null);
      expect(modelSpoken(a!)).toBe('P, In use, Quick');
      expect(modelSpoken(b!)).toBe('P, Free');
    });
  });

  await describe('recentModels — what the sessions of an agent ran on', async () => {
    const head = (id: string, agent = 'agent') =>
      newSession({ id, agent, cwd: '/work', at: '2026-01-01T00:00:00.000Z' });
    await it('goes by what the agent reported, else by what was picked, once each and in the order given', async () => {
      const heads = [
        withWanted(withReported(head('s1'), { model: 'p/a' }), { model: 'p/z' }),
        withWanted(head('s2'), { model: 'p/b' }),
        withReported(head('s3'), { model: 'p/a' }),
        withReported(head('s4', 'other'), { model: 'p/c' }),
        withReported({ ...head('s5'), parent: 's1', agentChild: true }, { model: 'p/d' }),
        head('s6'),
      ];
      expect(recentModels(heads, 'agent')).toStrictEqual(['p/a', 'p/b']);
    });
  });
}
