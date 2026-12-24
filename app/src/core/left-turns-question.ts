/**
 * The one question about the turns a restart of `lotsman listen` cut off (ADR 0058), for the person's paired
 * devices. A server has no window that could take the turns, so without it nobody would hear of them.
 */

import { _, _n, fmt } from '../i18n.ts';

/** Titles named in the question. The number in front is always that of all of them. */
const NAMED = 8;

export interface AskedTurn {
  readonly title: string;
  /** Another session started it: counted, and named only when there is room. */
  readonly child: boolean;
  /** A yes puts it back into Auto, because the person chose that for every restart. */
  readonly auto: boolean;
}

/** What it asks. The first sentence holds all a yes does, because a notification shows little more. */
export function leftTurnsText(turns: readonly AskedTurn[], device: string): string {
  const count = turns.length;
  const auto = turns.filter((turn) => turn.auto).length;
  const ask =
    auto === 0
      ? _n(
          '{count} session on {device} was cut off by a restart. Go on with it, in Manual?',
          '{count} sessions on {device} were cut off by a restart. Go on with them, in Manual?',
          count,
        )
      : auto === count
        ? _n(
            '{count} session on {device} was cut off by a restart. Go on with it, in Auto as before?',
            '{count} sessions on {device} were cut off by a restart. Go on with them, in Auto as before?',
            count,
          )
        : _n(
            '{count} session on {device} was cut off by a restart. Go on with it, {auto} in Auto as before?',
            '{count} sessions on {device} were cut off by a restart. Go on with them, {auto} in Auto as before?',
            count,
          );
  const named = [...turns.filter((turn) => !turn.child), ...turns.filter((turn) => turn.child)];
  const lines = named.slice(0, NAMED).map(({ title }) => `• ${title}`);
  const more = count - lines.length;
  if (more > 0) lines.push(`• ${fmt(_n('{n} more', '{n} more', more), { n: String(more) })}`);
  return [fmt(ask, { count: String(count), device, auto: String(auto) }), ...lines].join('\n');
}
