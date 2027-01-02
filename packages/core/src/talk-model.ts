/**
 * The fast model for talking (ADR 0069 point 9, ADR 0061 point 1.2): which one Lotsman proposes when a conversation
 * starts in a chat whose model thinks for a while before its first word, and the words of the question.
 *
 * **Only from what the agent offers, and only from the maker the chat is with already.** What is said goes to
 * whoever runs the model, so another provider, or another maker behind the same one, is never proposed. An agent that
 * offers nothing of the kind gets no question. A free model is none either (`free-models.ts`: it may keep what it is
 * sent), and a chat on a free one is left alone, because the other model would cost money.
 *
 * **No list of models.** Makers call their quick models by a few words, and some agents say "fastest" in the
 * description; a model that has such a word and none that makes it something else is one. Of several the newest.
 * A wrong guess costs a question that is answered with no.
 *
 * Nothing here changes a model: `chat.ts` does, after the person's yes. Pure.
 */
import { EFFORT_CATEGORY } from './composer-menu.ts';
import { isAgentDefault, MODEL_CATEGORY, shownName, type ConfigValue } from './config.ts';
import type { ConfigRowControl, ConfigRowView } from './config-row.ts';
import { isFreeModel } from './free-models.ts';
import { _, fmt } from './i18n.ts';
import { modelList } from './model-list.ts';

/** What makers call their quick models. */
const QUICK: ReadonlySet<string> = new Set(['haiku', 'flash', 'mini', 'small', 'luna', 'instant']);
/** Quicker still, and too weak to lead a conversation with tools: nobody on one is asked, and none is proposed. */
const SMALLEST: ReadonlySet<string> = new Set(['nano', 'lite', 'tiny']);
/** Not the plain model: dearer, slower to begin, or made for something else. */
const SPECIAL: ReadonlySet<string> = new Set(
  'fast pro max codex coder vision omni image audio tts live realtime transcribe search exp'.split(' '),
);

/**
 * A chat with more in it than this keeps its model. Another model has read none of it: the first word waits for all
 * of it, it counts against the allowance again, and a smaller window may be full soon and make the agent compact. The
 * number is a choice, not a measurement: room for a long talk beside an agent's instructions and tools, and
 * less than a third of a window of 200,000, so that talking can go on for a while.
 */
export const TALK_CONTEXT_MAX = 60_000;

/** How much a model takes, where its name or description says so ("200K context"); else nobody knows. */
function windowOf({ name, description }: ConfigValue): number {
  const [, size, unit] =
    /\b(\d{1,4}(?:\.\d)?) ?([km])(?: tokens?)?(?: of)? context\b/i.exec(`${name} ${description ?? ''}`) ?? [];
  return size === undefined ? Infinity : Number(size) * (unit!.toLowerCase() === 'm' ? 1_000_000 : 1_000);
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/);

function isQuick(value: ConfigValue, control: ConfigRowControl): boolean {
  const words = wordsOf(`${value.value} ${shownName(control.values, value)}`);
  return (
    words.some((word) => QUICK.has(word) || SMALLEST.has(word)) ||
    /\bfastest\b/i.test(value.description ?? '')
  );
}

/**
 * Who makes a model and who runs it, as far as the id says: "openrouter/openai/gpt". An agent whose ids have no
 * provider in front has one maker.
 */
function makerOf({ value }: ConfigValue): string {
  const slash = value.lastIndexOf('/');
  return slash < 0 ? '' : value.slice(0, slash + 1) + (/^[a-z]+/i.exec(value.slice(slash + 1))?.[0] ?? '');
}

/** "Haiku 5.5" is 5.5. A date is no version. */
function versionOf({ name }: ConfigValue): number {
  const found = /\d+(?:\.\d+)?/.exec(name)?.[0];
  return found === undefined || found.length > 5 ? 0 : Number(found);
}

/** One option of the agent and the value it gets. */
export interface TalkChoice {
  readonly controlId: string;
  readonly value: string;
  /** What the person knows it by. */
  readonly name: string;
}

/** A model with its effort; `effort` is `null` where the agent has none to choose, or nobody knows it. */
export interface TalkSetting {
  readonly model: TalkChoice;
  readonly effort: TalkChoice | null;
}

export interface TalkModelOffer {
  readonly now: TalkSetting;
  readonly fast: TalkSetting;
}

const find = (view: ConfigRowView, category: string): ConfigRowControl | null =>
  view.controls.find((control) => control.category === category) ?? null;

function choice(control: ConfigRowControl | null, value: ConfigValue | undefined): TalkChoice | null {
  if (!control || !value) return null;
  return { controlId: control.id, value: value.value, name: shownName(control.values, value) };
}

/** What the chat runs on now, or `null` when nobody knows. */
export function talkSetting(view: ConfigRowView): TalkSetting | null {
  const control = find(view, MODEL_CATEGORY);
  const model = control && choice(control, control.values[control.selected]);
  if (!model) return null;
  const name = modelList(control).top.find(({ current }) => current)?.name ?? model.name;
  const effort = find(view, EFFORT_CATEGORY);
  return {
    // The provider in front of a name says nothing here: it stays the same.
    model: { ...model, name: isAgentDefault(model.value) ? model.name : name },
    effort: choice(effort, effort?.values[effort.selected]),
  };
}

/**
 * What to propose for talking in a chat with this row, or `null`: it is quick already, there is nothing better, or
 * too much was said in it. `used` is its context in tokens, 0 for a new chat; `null`, not known, is too much.
 */
export function talkModelOffer(view: ConfigRowView, used: number | null): TalkModelOffer | null {
  if (used === null || used > TALK_CONTEXT_MAX) return null;
  const now = talkSetting(view);
  const control = find(view, MODEL_CATEGORY);
  const current = control?.values[control.selected];
  if (!now || !control || !current || isQuick(current, control) || isFreeModel(current.value)) return null;
  const maker = makerOf(current);
  const [best] = control.values
    .map((value, index) => ({ value, index }))
    .filter(({ value }) => {
      const words = wordsOf(`${value.value} ${value.name.slice(value.name.lastIndexOf('/') + 1)}`);
      return (
        makerOf(value) === maker &&
        !isAgentDefault(value.value) &&
        !isFreeModel(value.value) &&
        isQuick(value, control) &&
        used < windowOf(value) &&
        !words.some((word) => SMALLEST.has(word) || SPECIAL.has(word))
      );
    })
    .sort(
      (a, b) =>
        versionOf(b.value) - versionOf(a.value) ||
        // "haiku" before "haiku-20261001": the maker's own newest.
        a.value.value.length - b.value.value.length,
    );
  if (!best) return null;
  const rows = modelList(control).groups.flatMap((group) => group.rows);
  const name = rows.find(({ index }) => index === best.index)?.name ?? best.value.name;
  const effort = find(view, EFFORT_CATEGORY);
  const low = effort?.values.find(({ value }) => value.toLowerCase() === 'low');
  return {
    now,
    fast: { model: { controlId: control.id, value: best.value.value, name }, effort: choice(effort, low) },
  };
}

/** Whether a quick model answers now, whoever chose it: one that should hand on what needs more thought. */
export function onQuickModel(view: ConfigRowView): boolean {
  const control = find(view, MODEL_CATEGORY);
  const current = control?.values[control.selected];
  return control !== null && current !== undefined && isQuick(current, control);
}

/** Whether the chat talks with `setting` still: nobody has picked another model since. */
export const talksWith = (view: ConfigRowView, { model }: TalkSetting): boolean =>
  talkSetting(view)?.model.value === model.value;

/** "Opus 5.5 · High"; the agent's own default effort is not worth a word. */
export function settingName({ model, effort }: TalkSetting): string {
  return effort === null || isAgentDefault(effort.value) ? model.name : `${model.name} · ${effort.name}`;
}

/** The question, as data. Closing it is neither: this time the conversation starts as it is. */
export interface TalkModelQuestion {
  readonly heading: string;
  readonly body: string;
  readonly accept: string;
  /** Remembered: Lotsman does not ask again. */
  readonly refuse: string;
}

export function talkModelQuestion({ now, fast }: TalkModelOffer): TalkModelQuestion {
  const names = { now: now.model.name, fast: fast.model.name };
  return {
    heading: _('Talk with a Faster Model?'),
    body: fmt(
      _(
        '{now} thinks before it answers. {fast} answers sooner but is less thorough. This changes only this chat, and you can change back. If you keep {now}, you are not asked again.',
      ),
      names,
    ),
    accept: fmt(_('Use {fast}'), names),
    refuse: fmt(_('Keep {now}'), names),
  };
}

/** The line in the chat after a yes: what it was before is not forgotten with the window. */
export function talkModelLine({ now, fast }: TalkModelOffer): string {
  return fmt(_('For talking, this chat now uses {fast}. Before: {now}.'), {
    fast: settingName(fast),
    now: settingName(now),
  });
}

/** After the conversation, while the chat is still on the fast one. */
export const talkModelStays = ({ fast }: TalkModelOffer): string =>
  fmt(_('{fast} still answers in this chat.'), { fast: fast.model.name });

export const talkModelBack = ({ now }: TalkModelOffer): string =>
  fmt(_('Back to {now}'), { now: now.model.name });
