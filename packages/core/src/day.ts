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
