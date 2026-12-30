/**
 * A form in a fragment (ADR 0065): its fields, what the person may fill in, and how it reads as text.
 *
 * **A value is a text, and the very one that stands in the message**: `18.5`, `2026-08-01`, `✓`. It is the same in
 * every language, so a phone in German and a computer in English agree on what was answered. What a field shows, a
 * comma or the name of a month, is made from it (`shownFieldValue`).
 *
 * **Nothing is corrected in silence.** A number beyond the limit is a problem the person reads, not another number.
 */

import { fullDay, isDay } from '../day.ts';
import { _, _n, fmt } from '../i18n.ts';
import { decimalSign, shownValue } from './chart.ts';
import { oneLine, type Checker } from './checker.ts';

const FIELDS_MAX = 12;
const OPTIONS_MAX = 12;
const LABEL_MAX = 80;
const NOTE_MAX = 120;
const OPTION_MAX = 80;
/** What the person may type into a field of text. */
export const FORM_TEXT_MAX = 500;
const NUMBER_MAX = 1e9;
const DECIMALS_MAX = 4;

/** What a switch says in the message. Signs, since the words would be those of one device's language. */
export const SWITCH_ON = '✓';
export const SWITCH_OFF = '✗';
/** An empty field in the message, so that the agent sees it was left out. */
const EMPTY = '–';

interface FieldBase {
  /** Each one once in a form. */
  readonly label: string;
  readonly note?: string;
  /** It may stay empty. */
  readonly optional?: boolean;
  /** What stands in it at first. */
  readonly value?: string;
}
export interface TextField extends FieldBase {
  readonly type: 'text';
}
export interface ChoiceField extends FieldBase {
  readonly type: 'choice';
  readonly options: readonly string[];
}
export interface SwitchField extends Omit<FieldBase, 'optional' | 'value'> {
  readonly type: 'switch';
  readonly value: boolean;
}
export interface NumberField extends Omit<FieldBase, 'value'> {
  readonly type: 'number';
  readonly value?: number;
  readonly min?: number;
  readonly max?: number;
  readonly step: number;
}
/** Days as `2026-08-01`. */
export interface DateField extends FieldBase {
  readonly type: 'date';
  readonly min?: string;
  readonly max?: string;
}
export type FormField = TextField | ChoiceField | SwitchField | NumberField | DateField;

export interface FormBlock {
  readonly kind: 'form';
  readonly fields: readonly FormField[];
}

const FIELD_KEYS: Readonly<Record<FormField['type'], readonly string[]>> = {
  text: ['value', 'optional'],
  choice: ['options', 'value', 'optional'],
  switch: ['value'],
  number: ['min', 'max', 'step', 'value', 'optional'],
  date: ['min', 'max', 'value', 'optional'],
};
const TYPES = Object.keys(FIELD_KEYS) as readonly FormField['type'][];

export const FORM_FORMAT =
  '{"kind":"form","fields":[{"type":"text","label":"Name"},' +
  '{"type":"choice","label":"Room","options":["Attic","Harbour view"],"value":"Attic"},' +
  '{"type":"switch","label":"With breakfast","value":true},' +
  '{"type":"number","label":"Nights","min":1,"max":14,"value":3},' +
  '{"type":"date","label":"From","min":"2026-07-01","optional":true}]} ' +
  `(1 to ${FIELDS_MAX} fields, once in a fragment; every field can have a "note" under its label; "value" is what ` +
  `stands in it at first; a field must be filled in unless "optional" is true; choice: 1 to ${OPTIONS_MAX} options, ` +
  'one can be chosen; number: min, max and step are optional, step 1 takes whole numbers only and 0.5 one decimal; ' +
  'the person sends the title and each label with its value as their next message, in a turn of its own; it is no ' +
  'permission; never ask for a password or another secret)';

/** How many decimals a number of this field may have: as many as its step or its start. */
const decimalsOf = ({ step, min, value }: Pick<NumberField, 'step' | 'min' | 'value'>): number =>
  Math.max(...[step, min ?? 0, value ?? 0].map(decimals));

function decimals(value: number): number {
  const [, fraction = '', power = '0'] = /^-?\d+(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value)) ?? [];
  return Math.max(0, fraction.length - Number(power));
}

export function readForm(
  checker: Checker,
  value: Readonly<Record<string, unknown>>,
  path: string,
): Omit<FormBlock, 'kind'> {
  const fields = checker.list(value['fields'], `${path}.fields`, FIELDS_MAX, (item, at) =>
    readField(checker, item, at),
  );
  once(
    checker,
    fields.map((field) => field?.label ?? ''),
    (index) => `${path}.fields[${index}].label`,
  );
  return { fields: fields.filter((field) => field !== null) };
}

function once(checker: Checker, words: readonly string[], path: (index: number) => string): void {
  words.forEach((each, index) => {
    if (each !== '' && words.indexOf(each) < index) checker.problem(path(index), 'is there twice');
  });
}

function readField(checker: Checker, item: unknown, path: string): FormField | null {
  const type = (item as { readonly type?: unknown } | null | undefined)?.type as FormField['type'];
  if (!TYPES.includes(type)) {
    checker.problem(`${path}.type`, `must be one of ${TYPES.join(', ')}`);
    return null;
  }
  const found = checker.fields(item, path, ['type', 'label', 'note', ...FIELD_KEYS[type]]) ?? {};
  const flag = (key: string): boolean => {
    const given = found[key] ?? false;
    if (typeof given !== 'boolean') checker.problem(`${path}.${key}`, 'must be true or false');
    return given === true;
  };
  const maybe = <T>(key: string, read: (value: unknown, path: string) => T): { [key: string]: T } =>
    found[key] === undefined ? {} : { [key]: read(found[key], `${path}.${key}`) };
  const base = {
    label: checker.line(found['label'], `${path}.label`, LABEL_MAX),
    ...maybe('note', (value, at) => checker.line(value, at, NOTE_MAX)),
  };
  if (type === 'switch') return { type, ...base, value: flag('value') };

  const shared = { ...base, ...(flag('optional') ? { optional: true } : {}) };
  let field: Exclude<FormField, SwitchField>;
  const before = checker.problems.length;
  switch (type) {
    case 'text':
      field = {
        type,
        ...shared,
        ...maybe('value', (value, at) => checker.line(value, at, FORM_TEXT_MAX)),
      };
      break;
    case 'choice': {
      const options = checker.list(found['options'], `${path}.options`, OPTIONS_MAX, (option, at) =>
        checker.line(option, at, OPTION_MAX),
      );
      once(checker, options, (index) => `${path}.options[${index}]`);
      const start = maybe('value', (value, at) => checker.line(value, at, OPTION_MAX));
      field = { type, ...shared, options, ...start };
      break;
    }
    case 'number': {
      const number = (value: unknown, at: string): number => {
        const read = checker.number(value, at);
        if (Math.abs(read) > NUMBER_MAX) checker.problem(at, `must be from -${NUMBER_MAX} to ${NUMBER_MAX}`);
        if (decimals(read) > DECIMALS_MAX) checker.problem(at, `has more than ${DECIMALS_MAX} decimals`);
        return read;
      };
      const limits = { ...maybe('min', number), ...maybe('max', number) };
      field = { type, ...shared, step: 1, ...maybe('step', number), ...limits, ...maybe('value', number) };
      if (field.step <= 0) checker.problem(`${path}.step`, 'must be more than 0');
      break;
    }
    case 'date': {
      const day = (value: unknown, at: string): string => {
        if (typeof value === 'string' && isDay(value)) return value;
        checker.problem(at, 'must be a day like "2026-08-01"');
        return '';
      };
      field = { type, ...shared, ...maybe('min', day), ...maybe('max', day), ...maybe('value', day) };
      break;
    }
  }
  if (checker.problems.length > before) return field;
  if ('min' in field && field.min !== undefined && field.max !== undefined && field.min > field.max)
    checker.problem(`${path}.max`, 'must not be less than min');
  else if (field.value !== undefined && !takes(field, String(field.value)))
    checker.problem(`${path}.value`, 'is not something this field takes');
  return field;
}

/** What stands in the field at first; empty when there is nothing. */
export const startValue = (field: FormField): string =>
  field.type === 'switch' ? (field.value ? SWITCH_ON : SWITCH_OFF) : String(field.value ?? '');

/** Whether the person can have answered `field` with `value`. Also for what comes from another device. */
export function takes(field: FormField, value: string): boolean {
  if (field.type === 'switch') return value === SWITCH_ON || value === SWITCH_OFF;
  if (value === '') return field.optional === true;
  switch (field.type) {
    case 'text':
      return value.length <= FORM_TEXT_MAX && value === oneLine(value);
    case 'choice':
      return field.options.includes(value);
    case 'date':
      return isDay(value) && inRange(field, value);
    case 'number':
      return (
        String(Number(value)) === value &&
        inRange(field, value) &&
        decimals(Number(value)) <= decimalsOf(field)
      );
  }
}

function inRange(field: NumberField | DateField, value: string): boolean {
  if (field.type === 'date') return value >= (field.min ?? value) && value <= (field.max ?? value);
  const number = Number(value);
  return number >= (field.min ?? -NUMBER_MAX) && number <= (field.max ?? NUMBER_MAX);
}

/** What the person typed, as the value of the field, or what is wrong with it, in their language. */
export function typedValue(
  field: FormField,
  typed: string,
): { readonly value: string } | { readonly problem: string } {
  let value = oneLine(typed);
  if (field.type === 'number' && value !== '') {
    // Only the sign of the language: "1.500" is one and a half to one person and a lot more to another.
    const [whole = '', rest, ...more] = value.split(decimalSign());
    if (!/^-?\d+$/.test(whole) || more.length > 0 || (rest !== undefined && !/^\d+$/.test(rest)))
      return {
        problem: fmt(_('Write a number like {example}'), {
          example: decimalsOf(field) ? shownValue(12.5) : 12,
        }),
      };
    value = String(Number(`${whole}.${rest ?? 0}`));
    if (value === '-0') value = '0';
  }
  if (takes(field, value)) return { value };
  if (value === '') {
    if (field.type === 'choice') return { problem: _('Choose one') };
    return { problem: field.type === 'date' ? _('Choose a day') : _('Fill this in') };
  }
  if ((field.type === 'number' || field.type === 'date') && !inRange(field, value))
    return { problem: fieldLimits(field) || _('This does not fit here') };
  if (field.type === 'number') {
    const count = decimalsOf(field);
    return {
      problem:
        count === 0
          ? _('Only whole numbers')
          : fmt(_n('At most {count} decimal', 'At most {count} decimals', count), { count }),
    };
  }
  return { problem: _('This does not fit here') };
}

/** The day a calendar begins with when none is chosen: today, or the nearest one the field takes. */
export function firstDay({ min, max }: Pick<DateField, 'min' | 'max'>, today: string): string {
  if (min !== undefined && today < min) return min;
  return max !== undefined && today > max ? max : today;
}

/** `value` one step up or down, as a value. From an empty field to where it begins. */
export function steppedValue(field: NumberField, value: string, direction: 1 | -1): string {
  const least = field.min ?? -NUMBER_MAX;
  const most = field.max ?? NUMBER_MAX;
  const now = value === '' ? Math.max(least, Math.min(most, 0)) : Number(value) + direction * field.step;
  return String(Number(Math.max(least, Math.min(most, now)).toFixed(decimalsOf(field))));
}

/** The limits of a number or a date in words, empty when there are none. */
export function fieldLimits(field: NumberField | DateField): string {
  const show = (value: string | number): string =>
    typeof value === 'number' ? shownValue(value) : fullDay(value);
  const { min, max } = field;
  if (min !== undefined && max !== undefined)
    return fmt(_('From {least} to {most}'), { least: show(min), most: show(max) });
  if (field.type === 'date') {
    if (min !== undefined) return fmt(_('Not before {day}'), { day: show(min) });
    return max === undefined ? '' : fmt(_('Not after {day}'), { day: show(max) });
  }
  if (min !== undefined) return fmt(_('At least {least}'), { least: show(min) });
  return max === undefined ? '' : fmt(_('At most {most}'), { most: show(max) });
}

/** `value` in the field itself: a number and a day as the language writes them. */
export function shownFieldValue(field: FormField, value: string): string {
  if (value === '') return '';
  if (field.type === 'number') return shownValue(Number(value));
  return field.type === 'date' ? fullDay(value) : value;
}

/** Whether `values` is what the person can send: one for each field, and each one its field takes. */
export const fillsForm = ({ fields }: FormBlock, values: readonly string[]): boolean =>
  values.length === fields.length && fields.every((field, index) => takes(field, values[index]!));

/** The filled in form as lines of the message. */
export const formAnswer = ({ fields }: FormBlock, values: readonly string[]): string =>
  fields.map(({ label }, index) => `- ${label}: ${values[index] || EMPTY}`).join('\n');

/** The form for who cannot fill it in here: each field with what it takes, and can be answered in words. */
export function formText({ fields }: FormBlock, inline: (words: string) => string): string {
  return fields
    .map((field) => {
      const range = 'min' in field || 'max' in field ? `${field.min ?? '…'} – ${field.max ?? '…'}` : '';
      const start = startValue(field);
      const takesWhat =
        field.type === 'choice'
          ? field.options.map((each) => (each === start ? `**${inline(each)}**` : inline(each))).join(' · ')
          : [inline(start), range && `(${range})`].filter(Boolean).join(' ');
      const note = field.note === undefined ? '' : ` (${inline(field.note)})`;
      return `- ▸ ${inline(field.label)}${note}${takesWhat === '' ? '' : `: ${takesWhat}`}`;
    })
    .join('\n');
}
