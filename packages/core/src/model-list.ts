/**
 * The model list of an agent that offers many, in groups (issue #597). opencode offers about 450 models once
 * OpenRouter is connected, and in one column the few a person uses are lost among them.
 *
 * On top stand the model in use and the ones used recently, then one group per provider. Large groups are
 * folded, and a search looks into all of them. **Every model the agent offers is in exactly one provider
 * group**: a fold is one press away and nothing is left out (`free-models.ts`: a model we stopped showing is
 * one a person cannot go back to). Free models keep their place at the front of their group, are marked,
 * and are never chosen here.
 *
 * The group is the one the agent sent, else the part of the id before the first `/`. Whether the agent can
 * log in to a provider is not known here, so nothing is said about it.
 *
 * Pure: the widget only draws it (`packages/widget/src/model-list.ts`).
 */
import { isAgentChild, type SessionHead } from '@lotsman/session';

import type { ConfigValue } from './config.ts';
import type { ConfigRowControl } from './config-row.ts';
import { isFreeModel } from './free-models.ts';
import { _, _n, fmt } from './i18n.ts';

/** A group with more models than this starts folded, unless it is the only one. */
export const MODEL_GROUP_FOLDED_ABOVE = 6;
/** How many recently used models stand on top, besides the one in use. */
export const RECENT_MODELS_SHOWN = 4;

/** How many models an opened group or a search shows at first; one press on the row under them shows the rest. */
export const MODELS_SHOWN_FIRST = 50;

export interface ModelRow {
  /** The index in `ConfigRowControl.values`, which is what a pick is made of. */
  readonly index: number;
  /** The model's name without its provider, which is `provider`. */
  readonly name: string;
  readonly provider: string;
  readonly description: string | null;
  readonly current: boolean;
  readonly free: boolean;
  /** What a search compares with, in lower case: name, id and provider. */
  readonly haystack: string;
}

export interface ModelGroup {
  readonly title: string;
  /** Whether it starts folded. */
  readonly folded: boolean;
  readonly rows: readonly ModelRow[];
}

export interface ModelList {
  /** The model in use, then the recently used ones, newest first. They stand in their group as well. */
  readonly top: readonly ModelRow[];
  /** The providers, in the order the agent's list names them. */
  readonly groups: readonly ModelGroup[];
}

/** The models the sessions of `agent` ran on, newest first. `heads` come newest first, as the store lists them. */
export function recentModels(heads: readonly SessionHead[], agent: string): string[] {
  const used = heads
    .filter((head) => head.agent === agent && !isAgentChild(head))
    .flatMap(({ reported, wanted }) => reported?.model ?? wanted?.model ?? []);
  return [...new Set(used)];
}

/** The key of the group `value` is in: the agent's own group, else the provider in its id, else none. */
function groupKey({ group, value }: ConfigValue): string | null {
  if (group !== null) return group;
  const slash = value.indexOf('/');
  return slash > 0 ? value.slice(0, slash) : null;
}

/** Between the provider and the model in the names opencode sends ("OpenRouter / GPT"). */
const NAME_SEPARATOR = ' / ';

/** A group's provider name, and how much of each of its names only repeats it. */
function providerName(key: string | null, values: readonly ConfigValue[], alone: boolean) {
  if (key === null) return { title: alone ? _('All models') : _('Other models'), repeated: 0 };
  // `config.ts` puts the agent's group in front of the name, for the places that show one value alone.
  if (values.every(({ group }) => group === key)) return { title: key, repeated: `${key}: `.length };
  const at = values[0]!.name.indexOf(NAME_SEPARATOR);
  const prefix = values[0]!.name.slice(0, at + NAME_SEPARATOR.length);
  const shared = at > 0 && values.every(({ name }) => name.startsWith(prefix) && name.length > prefix.length);
  return shared ? { title: prefix.slice(0, at), repeated: prefix.length } : { title: key, repeated: 0 };
}

/** `control` in groups. `recent` are model ids, newest first; one the agent no longer offers is left out. */
export function modelList(
  control: Pick<ConfigRowControl, 'values' | 'selected'>,
  recent: readonly string[] = [],
): ModelList {
  const byKey = new Map<string | null, number[]>();
  control.values.forEach((value, index) => {
    const key = groupKey(value);
    const indexes = byKey.get(key);
    if (indexes) indexes.push(index);
    else byKey.set(key, [index]);
  });
  // Models without a provider come last: the others have a name to look for.
  const keys = [...byKey.keys()].sort((a, b) => Number(a === null) - Number(b === null));
  const byId = new Map<string, ModelRow>();
  const groups = keys.map((key): ModelGroup => {
    const indexes = byKey.get(key)!;
    const alone = keys.length === 1;
    const values = indexes.map((index) => control.values[index]!);
    const { title, repeated } = providerName(key, values, alone);
    const rows = values.map((value, at): ModelRow => {
      const index = indexes[at]!;
      const row = {
        index,
        name: value.name.slice(repeated),
        provider: key === null ? '' : title,
        description: value.description,
        current: index === control.selected,
        free: isFreeModel(value.value),
        haystack: `${title} ${value.name} ${value.value}`.toLowerCase(),
      };
      byId.set(value.value, row);
      return row;
    });
    return { title, folded: !alone && rows.length > MODEL_GROUP_FOLDED_ABOVE, rows };
  });
  const current = control.values[control.selected]?.value;
  const last = [...new Set(recent)].filter((id) => id !== current && byId.has(id));
  const top = [...(current === undefined ? [] : [current]), ...last.slice(0, RECENT_MODELS_SHOWN)];
  return { top: top.map((id) => byId.get(id)!), groups };
}

/** The heading over `ModelList.top`. */
export const modelListTopTitle = ({ top }: ModelList): string =>
  top.some(({ current }) => !current) ? _('In use and recent') : _('In use');

/** Every model that has all words of `query`, folded groups included; `null` when nothing is searched. */
export function searchModels(list: ModelList, query: string): readonly ModelRow[] | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return list.groups
    .flatMap(({ rows }) => rows)
    .filter(({ haystack }) => words.every((word) => haystack.includes(word)));
}

/** The line under a group's title. */
export const modelCount = (count: number): string => fmt(_n('{n} model', '{n} models', count), { n: count });

/** The row under the models that are shown, when there are `left` more. */
export const moreModels = (left: number): string =>
  fmt(_n('Show {n} more', 'Show {n} more', left), { n: left });

/** The line under a model: its provider where the group above does not say it, and the agent's words. */
export function modelSubtitle(row: ModelRow, withProvider: boolean): string | null {
  const parts = [withProvider ? row.provider : '', row.description ?? ''].filter(Boolean);
  return parts.length === 0 ? null : parts.join(' · ');
}

/** The mark of a free model, or `null`; a name that says it already gets no second one. */
export const freeMark = (row: ModelRow): string | null =>
  row.free && !/\bfree\b/i.test(row.name) ? _('Free') : null;

/** What a screen reader says after the name: the provider, that it is free, that it is the one in use. */
export function modelSpoken(row: ModelRow): string {
  return [row.provider, row.free ? _('Free') : '', row.current ? _('In use') : '', row.description ?? '']
    .filter(Boolean)
    .join(', ');
}
