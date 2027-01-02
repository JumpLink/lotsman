/**
 * Sliders that calculate (ADR 0065): the person moves a value and sees what it does to the results, without a turn of
 * the agent. With `send` the values are an answer, otherwise they are only there to try out.
 *
 * As in a form, a value is the text that stands in the message, the same in every language. The results stand in the
 * message too, worked out on each side from the same formulas, so nobody can send a result that is not one.
 */

import { groupedNumber, shownValue } from './chart.ts';
import type { Checker } from './checker.ts';
import { calculate, isFormulaName, readFormula, type Expression } from './expression.ts';

const SLIDERS_MAX = 6;
const RESULTS_MAX = 6;
const LABEL_MAX = 80;
const UNIT_MAX = 12;
const NUMBER_MAX = 1e9;
const DECIMALS_MAX = 4;
/** More steps than a finger can tell apart on a phone. */
const STEPS_MAX = 1_000;
/** A result that is no number, such as one divided by zero. */
const NO_RESULT = '–';

export interface Slider {
  /** What formulas call it. */
  readonly name: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly unit?: string;
}

export interface SliderResult {
  readonly name?: string;
  readonly label: string;
  readonly formula: string;
  readonly unit?: string;
}

export interface SlidersBlock {
  readonly kind: 'sliders';
  readonly items: readonly Slider[];
  readonly results: readonly SliderResult[];
  /** The person can send the values. */
  readonly send?: boolean;
}

export const SLIDERS_FORMAT =
  '{"kind":"sliders","items":[{"name":"nights","label":"Nights","min":1,"max":14,"value":3},' +
  '{"name":"room","label":"Room per night","min":60,"max":150,"step":5,"value":80,"unit":"€"}],' +
  '"results":[{"name":"total","label":"Total","formula":"nights * room + 98","unit":"€"},' +
  '{"label":"For each of two","formula":"total / 2","unit":"€"}],"send":true} ' +
  `(1 to ${SLIDERS_MAX} sliders and 1 to ${RESULTS_MAX} results that change with them; step is 1 when left out, at most ` +
  `${STEPS_MAX} steps, and value is min plus a number of steps; a formula has numbers, names of sliders and of ` +
  'results above it, + - * / ( ), min, max and round; a result is shown with at most two decimals; with "send" the ' +
  'person can send the values and results as their next message, in a turn of its own; without it they only try out)';

const decimalsOf = (value: number): number => {
  const text = String(value);
  return text.includes('e') ? Number.POSITIVE_INFINITY : (text.split('.')[1]?.length ?? 0);
};

export function readSliders(
  checker: Checker,
  value: Readonly<Record<string, unknown>>,
  path: string,
): Omit<SlidersBlock, 'kind'> {
  const names = new Set<string>();
  const labels = new Set<string>();
  const label = (given: unknown, at: string): string => {
    const read = checker.line(given, at, LABEL_MAX);
    if (read !== '' && labels.has(read)) checker.problem(at, 'is there twice');
    labels.add(read);
    return read;
  };
  const name = (given: unknown, at: string): string => {
    if (typeof given !== 'string' || !isFormulaName(given))
      checker.problem(at, 'must be a name like "nights": letters, digits and _, and not min, max or round');
    else if (names.has(given)) checker.problem(at, 'is there twice');
    else return given;
    return '';
  };
  const unit = (given: unknown, at: string): { readonly unit?: string } =>
    given === undefined ? {} : { unit: checker.line(given, at, UNIT_MAX) };

  const items = checker.list(value['items'], `${path}.items`, SLIDERS_MAX, (item, at): Slider => {
    const found = checker.fields(item, at, ['name', 'label', 'min', 'max', 'step', 'value', 'unit']) ?? {};
    const before = checker.problems.length;
    const number = (key: string, otherwise?: number): number => {
      const read = checker.number(found[key] ?? otherwise, `${at}.${key}`);
      if (Math.abs(read) > NUMBER_MAX)
        checker.problem(`${at}.${key}`, `must be from -${NUMBER_MAX} to ${NUMBER_MAX}`);
      if (decimalsOf(read) > DECIMALS_MAX)
        checker.problem(`${at}.${key}`, `has more than ${DECIMALS_MAX} decimals`);
      return read;
    };
    const slider: Slider = {
      name: name(found['name'], `${at}.name`),
      label: label(found['label'], `${at}.label`),
      min: number('min'),
      max: number('max'),
      step: number('step', 1),
      value: number('value', typeof found['min'] === 'number' ? found['min'] : 0),
      ...unit(found['unit'], `${at}.unit`),
    };
    names.add(slider.name);
    if (checker.problems.length > before) return slider;
    if (slider.step <= 0) checker.problem(`${at}.step`, 'must be more than 0');
    else if (slider.min >= slider.max) checker.problem(`${at}.max`, 'must be more than min');
    else if ((slider.max - slider.min) / slider.step > STEPS_MAX)
      checker.problem(`${at}.step`, `makes more than ${STEPS_MAX} steps`);
    else if (nearestStep(slider, slider.value) !== slider.value)
      checker.problem(`${at}.value`, 'must be min plus a number of steps, and at most max');
    return slider;
  });

  const results = checker.list(value['results'], `${path}.results`, RESULTS_MAX, (item, at): SliderResult => {
    const found = checker.fields(item, at, ['name', 'label', 'formula', 'unit']) ?? {};
    const formula = found['formula'];
    if (typeof formula !== 'string') checker.problem(`${at}.formula`, 'must be text');
    else {
      const read = readFormula(formula, new Set([...names].filter((each) => each !== '')));
      if ('problem' in read) checker.problem(`${at}.formula`, read.problem);
    }
    const own = found['name'] === undefined ? undefined : name(found['name'], `${at}.name`);
    // Only now: a formula cannot use its own result.
    if (own !== undefined) names.add(own);
    return {
      ...(own === undefined ? {} : { name: own }),
      label: label(found['label'], `${at}.label`),
      formula: String(formula),
      ...unit(found['unit'], `${at}.unit`),
    };
  });

  const send = value['send'] ?? false;
  if (typeof send !== 'boolean') checker.problem(`${path}.send`, 'must be true or false');
  return { items, results, ...(send === true ? { send } : {}) };
}

/** The value of `slider` nearest to `value`, without the noise of floating numbers. */
export function nearestStep({ min, max, step }: Slider, value: number): number {
  const most = Math.floor((max - min) / step + 1e-9);
  const steps = Math.max(0, Math.min(most, Math.round((value - min) / step)));
  return Number((min + steps * step).toFixed(Math.max(decimalsOf(min), decimalsOf(step))));
}

export const startOf = ({ items }: SlidersBlock): string[] => items.map(({ value }) => String(value));

/** Whether `values` is what the person can send: one for each slider, on one of its steps. */
export const fitsSliders = ({ items, send }: SlidersBlock, values: readonly string[]): boolean =>
  send === true &&
  values.length === items.length &&
  items.every((slider, index) => {
    const value = Number(values[index]);
    return Number.isFinite(value) && String(nearestStep(slider, value)) === values[index];
  });

/** Works out the results of `block`. The formulas are read once, since a finger on a slider asks for them often. */
export function sliderResults(block: SlidersBlock): (values: readonly string[]) => readonly number[] {
  const known = new Set(block.items.map(({ name }) => name));
  const formulas = block.results.map(({ formula, name }): Expression => {
    const read = readFormula(formula, known);
    if (name !== undefined) known.add(name);
    // Checked when the fragment was read (`readSliders`).
    return 'expression' in read ? read.expression : { kind: 'number', value: Number.NaN };
  });
  return (values) => {
    const now = new Map(block.items.map(({ name }, index) => [name, Number(values[index])]));
    return formulas.map((formula, index) => {
      const result = calculate(formula, now);
      const name = block.results[index]!.name;
      if (name !== undefined) now.set(name, result);
      return result;
    });
  };
}

/** At most two decimals, or two digits that count when it is less than one. */
function resultText(value: number): string {
  if (!Number.isFinite(value)) return NO_RESULT;
  const text = String(Number(Math.abs(value) < 1 ? value.toPrecision(2) : value.toFixed(2)));
  return text === '-0' ? '0' : text;
}

const withUnit = (value: string, unit: string | undefined): string =>
  unit === undefined || value === NO_RESULT ? value : `${value} ${unit}`;

/** `value` with its unit on a screen: the decimal sign of the language, long numbers in groups of three. */
export function shownAmount(value: number, unit?: string): string {
  const text = resultText(value);
  return withUnit(text === NO_RESULT ? text : groupedNumber(Number(text)), unit);
}

/** A slider's own value is never rounded: it is what was chosen. */
export const shownSlider = ({ unit }: Slider, value: string): string =>
  withUnit(shownValue(Number(value)), unit);

/** The lines of the message: what was chosen, and what came out. */
export function slidersAnswer(block: SlidersBlock, values: readonly string[]): string {
  const results = sliderResults(block)(values);
  return [
    ...block.items.map(({ label, unit }, index) => `- ${label}: ${withUnit(values[index] ?? '', unit)}`),
    ...block.results.map(
      ({ label, unit }, index) => `- ${label}: ${withUnit(resultText(results[index]!), unit)}`,
    ),
  ].join('\n');
}

/** The sliders where nobody can move them: how they stand at first, and what comes out then. */
export function slidersText(block: SlidersBlock, inline: (words: string) => string): string {
  const results = sliderResults(block)(startOf(block));
  return [
    ...block.items.map(
      ({ label, value, min, max, unit }) =>
        `- ▸ ${inline(label)}: ${inline(withUnit(String(value), unit))} (${min} – ${max})`,
    ),
    ...block.results.map(
      ({ label, unit }, index) =>
        `- ${inline(label)}: **${inline(withUnit(resultText(results[index]!), unit))}**`,
    ),
  ].join('\n');
}

/** How far a finger goes before it is clear where. */
const TOUCH_SLOP_PX = 8;

/** What a finger that began on a slider wants, `dx` and `dy` from there: along it, or to scroll the chat. */
export function touchIntent(dx: number, dy: number): 'wait' | 'slide' | 'scroll' {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < TOUCH_SLOP_PX) return 'wait';
  return Math.abs(dx) > Math.abs(dy) ? 'slide' : 'scroll';
}
