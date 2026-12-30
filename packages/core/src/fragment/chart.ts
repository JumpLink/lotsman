/**
 * The arithmetic of a chart (ADR 0065): where a scale begins and ends, which labels fit, how a number is
 * written, and the colours. The widget only draws what this says, so it can be tested without a window.
 */

import { _p } from '../i18n.ts';

export type ChartType = 'bar' | 'line';

/**
 * The colours of several series, in this order: next to each other they stay apart for every kind of colour
 * vision, and each has 3:1 against the card (`CHART_SURFACE`), held by a test. One series alone has the accent.
 */
export const CHART_COLORS = {
  light: ['#257de0', '#c64600', '#008a68', '#9141ac'],
  dark: ['#338ced', '#e76624', '#00a888', '#9887ef'],
} as const;
/** What the card of a fragment is filled with, libadwaita's `view_bg_color`. */
export const CHART_SURFACE = { light: '#ffffff', dark: '#1d1d20' } as const;

export interface ChartScale {
  readonly min: number;
  readonly max: number;
  /** From `min` to `max`, both included. */
  readonly ticks: readonly number[];
}

/** The range of bars. They always start at zero, or their lengths would lie. */
export function barRange(values: readonly number[]): { readonly min: number; readonly max: number } {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  return min === max ? { min: 0, max: 1 } : { min, max };
}

/** Without the noise of adding floating numbers. */
const clean = (value: number): number => Number(value.toPrecision(12));

/** Round numbers around `values` for the lines of a grid, with at most `most` steps between them. */
export function lineScale(values: readonly number[], most: number): ChartScale {
  let min = Math.min(...values);
  let max = Math.max(...values);
  // Zero is on the scale when it is not far away: a line that starts in the air looks steeper than it is.
  if (min > 0 && min <= max / 2) min = 0;
  if (max < 0 && max >= min / 2) max = 0;
  const size = Math.max(Math.abs(min), Math.abs(max));
  // One value, or none that differ. Numbers next to nothing have no steps between them either.
  if (max - min <= size * 1e-9 || size < 1e-300) {
    const room = size < 1e-300 ? 1 : size * 0.1;
    min -= room;
    max += room;
  }
  const rough = (max - min) / Math.max(1, most);
  const power = 10 ** Math.floor(Math.log10(rough));
  for (const factor of [1, 2, 5, 10, 20]) {
    const step = factor * power;
    const [first, last] = [Math.floor(min / step + 1e-9), Math.ceil(max / step - 1e-9)];
    if (last - first > most) continue;
    const ticks = Array.from({ length: last - first + 1 }, (_each, index) => clean((first + index) * step));
    return { min: ticks[0]!, max: ticks[ticks.length - 1]!, ticks };
  }
  return { min, max, ticks: [min, max] };
}

/** Where `value` lies on the scale, from 0 to 1. */
export const chartPortion = (value: number, { min, max }: Pick<ChartScale, 'min' | 'max'>): number =>
  (value - min) / (max - min);

/** Between the whole part of a number and the rest, in the language of the interface and not of the system. */
export const decimalSign = (): string =>
  // TRANSLATORS: The decimal sign of numbers in your language, as in 18.5
  _p('decimal sign', '.');

/** What an agent gave, for a screen: a number has the decimal sign of the language, words stay as they are. */
export const shownValue = (value: string | number): string =>
  typeof value === 'number' ? String(value).replace('.', decimalSign()) : value;

/** A number at a bar or on a scale: six digits that count, and long ones in groups of three. */
export function chartNumber(value: number): string {
  return groupedNumber(Number(value.toPrecision(6)));
}

/** `value` as the language writes it, a long one in groups of three. */
export function groupedNumber(value: number): string {
  const [whole = '', rest] = String(value).split('.');
  // Tiny ones are written as 1e-9, and there is nothing to group.
  const grouped = /^-?\d{5,}$/.test(whole) ? whole.replace(/\B(?=(\d{3})+$)/g, '\u202f') : whole;
  return rest === undefined ? grouped : `${grouped}${decimalSign()}${rest}`;
}

export interface PlacedLabel {
  readonly index: number;
  /** Its left edge. */
  readonly x: number;
}

/**
 * The labels under a line that fit side by side: all, or every second, third … from the first. `widths` are
 * theirs, `at` is where the middle of each belongs; at the ends they are moved in, to stay within `width`.
 */
export function placedLabels(
  widths: readonly number[],
  at: (index: number) => number,
  width: number,
  gap: number,
): PlacedLabel[] {
  for (let step = 1; step < widths.length; step++) {
    const placed: PlacedLabel[] = [];
    let end = -Infinity;
    let fits = true;
    for (let index = 0; index < widths.length && fits; index += step) {
      const own = widths[index]!;
      const x = Math.max(0, Math.min(width - own, at(index) - own / 2));
      fits = x >= end + gap;
      end = x + own;
      placed.push({ index, x });
    }
    if (fits) return placed;
  }
  return widths.length > 0 ? [{ index: 0, x: 0 }] : [];
}
