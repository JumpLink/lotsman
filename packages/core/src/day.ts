/** A calendar day as a person reads it, from the catalogue rather than `Intl`: GJS and Node differ there. */
import { _p } from './i18n.ts';

const months = (): readonly string[] => [
  _p('month', 'Jan'),
  _p('month', 'Feb'),
  _p('month', 'Mar'),
  _p('month', 'Apr'),
  _p('month', 'May'),
  _p('month', 'Jun'),
  _p('month', 'Jul'),
  _p('month', 'Aug'),
  _p('month', 'Sep'),
  _p('month', 'Oct'),
  _p('month', 'Nov'),
  _p('month', 'Dec'),
];

/** "6 Jan" in local time. */
export function dayAndMonth(at: Date): string {
  return _p('date', '{day} {month}')
    .replace('{day}', `${at.getDate()}`)
    .replace('{month}', months()[at.getMonth()] ?? '');
}

/** Whether `text` is a day there is, as `2026-08-01`. */
export function isDay(text: string): boolean {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  return at !== null && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text);
}

/** "1 Aug 2026" for `2026-08-01`. */
export const fullDay = (day: string): string =>
  _p('date', '{day} {year}')
    .replace('{day}', dayAndMonth(new Date(`${day}T00:00:00`)))
    .replace('{year}', `${Number(day.slice(0, 4))}`);
